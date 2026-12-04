import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempDirFor } from "./test-helpers.js";
import { enforcingContext } from "./test-cordis-context.js";
import * as plugin from "./index.js";
import { COMMAND_NAME } from "./index.js";

/** A dmp-shaped runtime: enough surface for the router, recording nothing. */
function fakeRuntime() {
  class Client { constructor(config) { this.config = config; } }
  return {
    client: new Client({ apiKey: "vk-default", baseUrl: "http://ov" }),
    states: new Map(),
    config: { apiKey: "vk-default", baseUrl: "http://ov" },
    async initialize() {},
    async profileMessage() { return null; },
    async recallMessage() { return null; },
    async capture() {},
    async maybeCommit() {},
    async flush() {},
    async dispose() {},
    async replayPendingQueue() {},
  };
}

/** A Cordis-shaped context with the services the plugin injects. */
function fakeContext(overrides = {}) {
  const registered = new Map();
  const gates = [];
  const cleanups = [];
  const tools = {
    restrict(filter) {
      let live = true;
      const entry = { filter, live: () => live };
      gates.push(entry);
      return () => { live = false; };
    },
    view() {
      return { restrictableNames: new Set(overrides.toolNames ?? []) };
    },
  };
  const agents = overrides.agents ?? { list: () => [] };
  // the live conversations by id: the router looks a conversation up to read
  // the account it chose from its log
  const sessions = overrides.sessions ?? { get: () => undefined };
  // only what a context really carries: its services, and Cordis's own logger.
  // The test's helpers stay off it (see below), so the proxy checks every
  // service read against the plugin's inject list and nothing else.
  const plain = {
    logger: { warn() {}, error() {}, info() {}, debug() {} },
    commands: { register: (definition) => { registered.set(definition.name, definition); return () => registered.delete(definition.name); } },
    tools,
    // the live conversations; regateAll walks them
    agents,
    sessions,
    // Cordis mounts child plugins through the context: a test records them here
    plugin: overrides.plugin,
    // Cordis runs an effect's body now and its returned disposer on unload.
    effect: (execute) => {
      const dispose = execute();
      if (typeof dispose === "function") cleanups.push(dispose);
      return dispose;
    },
  };
  // refuse reads of services the plugin did not inject, as Cordis's context does:
  // a plain object let regateAll read `ctx.agents` un-injected, and the host crashed on startup
  const ctx = enforcingContext(plain, plugin.inject);
  return {
    ctx,
    registered,
    gates,
    cleanups,
    agents,
    // a scoped context, as agent.ctx: its own members are defined on it the way
    // Cordis's extend() defines them, not assigned through the proxy
    extend: (extra) => Object.defineProperties(Object.create(ctx), Object.fromEntries(
      Object.entries(extra).map(([key, value]) => [key, { value, enumerable: true, writable: true, configurable: true }]),
    )),
    // services constructed with this context register themselves here
    services: new Map(),
    // Cordis awaits a disposer's promise before it is done unloading; so does this
    unload: async () => { await Promise.all(cleanups.map((dispose) => dispose())); cleanups.length = 0; },
  };
}

const newPlugin = (t, overrides) => {
  const tokenFile = join(tempDirFor(t, "ovsu-index-"), "tokens.json");
  return { ...fakeContext(overrides), tokenFile };
};

/**
 * The shape DSH hands a command handler.
 *
 * @param handle - what fakeContext returned: the agent's own context is a
 *   scoped child of the plugin's, made with the handle's `extend`.
 */
const invocationFor = (handle, rawInput, sessionId = "s-1") => ({
  agent: { ctx: handle.extend({ agent: { session: { id: sessionId } } }), session: { id: sessionId, append() {}, events: [] } },
  rawInput,
});

test("the plugin declares the services it needs, and does not wait on a service dmp 1.0 no longer provides", () => {
  assert.equal(plugin.name, "dsh-openviking-su");
  // dmp 1.0 publishes no `openvikingMemory` service; listing it kept this plugin
  // waiting for a service that never came, and it never started
  assert.ok(!plugin.inject.includes("openvikingMemory"), "still waits on openvikingMemory");
  for (const service of ["commands", "agents", "tools", "sessions"]) assert.ok(plugin.inject.includes(service), service);
  assert.equal(COMMAND_NAME, "ov-token");
});

// ---- routing: which account a conversation's requests go out as ----------------

/** dmp's OpenViking server, as the plugin is configured for it. */
const DMP_URL = "http://127.0.0.1:1933";
/** The headers dmp puts on a request on its own account. */
const AS_DMP = { Authorization: "Bearer dmp-key", "X-OpenViking-Account": "default", "X-OpenViking-User": "default" };

/** A stand-in for dmp's host object, shaped as its host.mjs is. */
function fakeDmpHost() {
  return { id: "dsh", read: (event, payload) => ({ sessionId: payload.session_id, cwd: payload.cwd }), events: { "session/event": "turnEnd" } };
}

/**
 * The plugin on a context with one live conversation, dmp's host object
 * wrapped, and every request recorded instead of sent.
 *
 * What dmp does for an event is modelled as it happens: `runStage` calls
 * `host.read(event, payload)` and then, on the same async chain, sends its
 * requests with the headers it built from its own config. `dmpSends` plays
 * exactly that, through the plugin's wrapper.
 *
 * @param t - the test.
 * @param options - `sessions` (default: one conversation, `s-1`).
 * @returns the handles, plus `dmpSends(sessionId)` and `pluginFetch`.
 */
async function pluginWithRouting(t, options = {}) {
  const session = { id: "s-1", header: {}, events: [] };
  const handle = newPlugin(t, { sessions: options.sessions ?? { get: (id) => (id === "s-1" ? session : undefined) } });
  const host = fakeDmpHost();
  // The recorder goes on fetch BEFORE the plugin starts: the plugin wraps
  // whatever fetch is current, so a recorder put on afterwards is never
  // reached — the wrapper still calls the one it captured.
  const seen = [];
  const recorder = async (url, init = {}) => {
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    return new Response("{}", { status: 200 });
  };
  globalThis.fetch = recorder;
  const remote = plugin.apply(handle.ctx, { tokenFile: handle.tokenFile, dmpHostModule: Promise.resolve({ loadDmpHost: async () => host }) });
  await settleMcp();
  // the plugin's wrapper is on fetch now, over the recorder
  const pluginFetch = globalThis.fetch;
  return {
    ...handle, session, host, remote, seen, pluginFetch, recorder,
    /** dmp reads the event, then sends to the session's route: what went out? */
    dmpSends: async (sessionId = "s-1", path = `/api/v1/sessions/dsh-${sessionId}/messages/batch`, headers = AS_DMP) => {
      host.read("session/event", { session_id: sessionId, cwd: process.cwd() });
      await pluginFetch(`${DMP_URL}${path}`, { method: "POST", headers });
      return seen.at(-1).headers;
    },
  };
}

test("a conversation that chose an account has its requests sent as that account", async (t) => {
  const r = await pluginWithRouting(t);
  try {
    const saved = await r.remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });

    // no choice yet: dmp's own identity
    let h = await r.dmpSends();
    assert.equal(h.get("Authorization"), "Bearer dmp-key");
    assert.equal(h.get("X-OpenViking-Account"), "default");

    // DSH appends the command to the conversation's log before the handler runs
    r.session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: saved.id } });
    await r.registered.get("ov-token").handler(invocationFor(r, saved.id));

    // the same event now goes as the chosen account
    h = await r.dmpSends();
    assert.equal(h.get("Authorization"), "Bearer vk-b");
    assert.equal(h.get("X-OpenViking-Account"), "team-b");
    assert.equal(h.get("X-OpenViking-User"), "shen");

    // a token removed later sends the conversation back to dmp's account
    r.remote.remove(saved.id);
    h = await r.dmpSends();
    assert.equal(h.get("Authorization"), "Bearer dmp-key");
  } finally {
    await r.unload();
  }
});

test("a conversation that chose nothing never goes as another conversation's account", async (t) => {
  // This is the failure that would be worse than not working: a request filed
  // under the wrong account. The plugin sets the context on EVERY read, null
  // when nothing was chosen, so a conversation cannot inherit what an earlier
  // one left behind.
  const a = { id: "s-a", header: {}, events: [{ type: "command/run", data: { name: COMMAND_NAME, args: "t_b" } }] };
  const b = { id: "s-b", header: {}, events: [] };
  const r = await pluginWithRouting(t, { sessions: { get: (id) => ({ "s-a": a, "s-b": b })[id] } });
  try {
    await r.remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });
    assert.equal((await r.dmpSends("s-a")).get("Authorization"), "Bearer vk-b", "A chose, so A goes as its account");
    assert.equal((await r.dmpSends("s-b")).get("Authorization"), "Bearer dmp-key", "B chose nothing but inherited A's account");
  } finally {
    await r.unload();
  }
});

test("a request that is not dmp's is left exactly as its caller made it", async (t) => {
  const r = await pluginWithRouting(t);
  try {
    await r.remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });
    r.session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: "t_b" } });
    const other = { Authorization: "Bearer other" };
    // another host
    r.host.read("session/event", { session_id: "s-1" });
    await r.pluginFetch("https://example.invalid/api/v1/sessions/x/messages", { headers: other });
    assert.equal(r.seen.at(-1).headers.get("Authorization"), "Bearer other", "a request to another host was rewritten");
    // the same server, but not its API: the server's own page or assets
    r.host.read("session/event", { session_id: "s-1" });
    await r.pluginFetch(`${DMP_URL}/`, { headers: other });
    assert.equal(r.seen.at(-1).headers.get("Authorization"), "Bearer other", "a request outside the API was rewritten");
  } finally {
    await r.unload();
  }
});

test("the conversation's recall goes as its account too, not only its writes", async (t) => {
  // dmp writes under /api/v1/sessions/… but recalls under /api/v1/search,
  // /api/v1/content and /api/v1/fs. Matching the writes alone left every
  // conversation reading the default account's memory while filing its own
  // messages under the account it chose.
  const r = await pluginWithRouting(t);
  try {
    await r.remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });
    r.session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: "t_b" } });
    for (const path of [
      "/api/v1/system/status",
      "/api/v1/fs/ls?uri=viking%3A%2F%2Fuser&output=original",
      "/api/v1/content/read?uri=viking%3A%2F%2Fuser%2Fdefault%2Fmemories%2Fprofile.md",
      "/api/v1/search/search",
      "/api/v1/search/recall",
      "/api/v1/sessions/dsh-s-1/messages/batch",
    ]) {
      r.host.read("session/event", { session_id: "s-1" });
      await r.pluginFetch(`${DMP_URL}${path}`, { method: "POST", headers: AS_DMP });
      const h = r.seen.at(-1).headers;
      assert.equal(h.get("Authorization"), "Bearer vk-b", path);
      assert.equal(h.get("X-OpenViking-Account"), "team-b", path);
    }
  } finally {
    await r.unload();
  }
});

test("unloading takes the routing off dmp's host and off fetch", async (t) => {
  const r = await pluginWithRouting(t);
  const wrapper = r.pluginFetch;
  assert.notEqual(wrapper, r.recorder, "the plugin did not wrap fetch");
  await r.unload();
  assert.equal(globalThis.fetch, r.recorder, "the wrapper is still on fetch after unload");
  // with the wrapper off, a request goes out exactly as made
  r.host.read("session/event", { session_id: "s-1" });
  await globalThis.fetch(`${DMP_URL}/api/v1/sessions/dsh-s-1/messages/batch`, { method: "POST", headers: AS_DMP });
  assert.equal(r.seen.at(-1).headers.get("Authorization"), "Bearer dmp-key");
});

test("unload unregisters the command and lifts every restriction", async (t) => {
  const handle = newPlugin(t, { toolNames: ["mcp__openviking__search", "mcp__openviking_t_b__search"] });
  const { ctx, tokenFile, gates, registered } = handle;
  const remote = plugin.apply(ctx, { tokenFile });
  const definition = registered.get("ov-token");
  await remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });
  await definition.handler(invocationFor(handle, "t_b"));
  assert.equal(gates.filter((gate) => gate.live()).length, 1);

  // (that unload also puts dmp's `read` and the global `fetch` back is checked
  // by "unloading takes the routing off dmp's host and off fetch")
  await handle.unload();
  assert.equal(registered.has("ov-token"), false);
  assert.equal(gates.filter((gate) => gate.live()).length, 0);
});

test("the adapter publishes a Remote service the browser can call", async (t) => {
  // The adapter needs DSH's Typert package, which only exists inside DSH. When
  // OVSU_TYPERT_DIR names a directory holding the extracted @deepseek-ai
  // packages, this test loads the REAL adapter next to the REAL package.
  const typert = process.env.OVSU_TYPERT_DIR;
  if (!typert) { t.skip("set OVSU_TYPERT_DIR to run this test against the extracted DSH packages"); return; }
  const { copyFileSync } = await import("node:fs");
  const { pathToFileURL } = await import("node:url");
  // place the adapter where its "@deepseek-ai/dsh-typert-protocol" import resolves
  const holder = tempDirFor(t, "ovsu-typert-");
  const remote = { list: async () => [], probe: async () => ({ ok: false }), save: async () => ({}), rename: async () => ({}), remove: () => {} };
  const moduleUrl = pathToFileURL(join(holder, "remote-service.mjs"));
  copyFileSync(new URL("./remote-service.js", import.meta.url), moduleUrl);
  // the extracted packages sit in <typert>/node_modules; link them under the holder
  const { symlinkSync } = await import("node:fs");
  symlinkSync(join(typert, "node_modules"), join(holder, "node_modules"), "junction");
  const adapter = await import(moduleUrl.href);

  const { Context } = await import(pathToFileURL(join(typert, "node_modules", "@deepseek-ai", "cordis", "lib", "index.js")).href);
  const service = adapter.publishRemote(new Context(), remote);
  assert.deepEqual(adapter.remoteMethodsOf(service).map((marker) => marker.method).sort(), [...plugin.REMOTE_METHODS].sort());
  for (const method of plugin.REMOTE_METHODS) assert.equal(typeof service[method], "function");
  // the service registers under the key the browser reaches as ctx.remote.openvikingSu
  assert.equal(service.name, "openvikingSu");
  // remote methods forward to the token management
  assert.deepEqual(await service.list(), []);

  // The gateway learns a method's parameters by reading its source text: it
  // takes the text between the method's parentheses, splits it on commas, and
  // requires each part to be a plain identifier. Anything else (a rest
  // parameter, destructuring, a default) makes the method uncallable. The
  // names must also be the ones the browser half's descriptors send.
  const expectedParameters = {
    list: [],
    probe: ["token"],
    save: ["record"],
    rename: ["id", "name"],
    deleteToken: ["id"],
  };
  for (const [method, expected] of Object.entries(expectedParameters)) {
    const source = Function.prototype.toString.call(service[method]);
    const open = source.indexOf("(");
    const close = source.indexOf(")", open + 1);
    const body = source.slice(open + 1, close).trim();
    const parts = body.length === 0 ? [] : body.split(",").map((part) => part.trim());
    for (const part of parts) {
      assert.match(part, /^[$A-Z_a-z][$\w]*$/, `${method}: parameter "${part}" is not a plain identifier, so the gateway rejects the method`);
    }
    assert.deepEqual(parts, expected, `${method}: its parameters differ from what the browser sends`);
  }
  // and the forwarded call keeps the values in order
  const seen = [];
  const recording = { list: async () => [], probe: async (token) => { seen.push(["probe", token]); return { ok: true }; }, save: async (record) => { seen.push(["save", record]); return record; }, rename: async (id, name) => { seen.push(["rename", id, name]); return {}; }, remove: (id) => { seen.push(["remove", id]); } };
  const live = adapter.publishRemote(new Context(), recording);
  await live.probe("vk-a");
  await live.rename("t_1", "家庭");
  live.deleteToken("t_1");
  // the published method is deleteToken; the host's own method it forwards to is still remove
  assert.deepEqual(seen, [["probe", "vk-a"], ["rename", "t_1", "家庭"], ["remove", "t_1"]]);
});

// ---- MCP proxies: one per non-default account ---------------------------------

/** The dsh-mcp-client plugin, as the stand-in module hands it over. */
const MCP_CLIENT = { name: "dsh-mcp-client" };
/**
 * How dmp launches its proxy; the per-account proxies derive from it. As the
 * real mcpPieces() builds it: the default identity (the fake dmp runtime boots
 * as vk-default) is in `env` so that isDefaultAccount can tell the default
 * account's token apart.
 */
const dmpConfigFor = (defaultIdentity) => ({
  transport: "stdio", command: "electron", args: ["dmp/servers/mcp-proxy.mjs"],
  env: { ELECTRON_RUN_AS_NODE: "1", OPENVIKING_API_KEY: defaultIdentity.apiKey, OPENVIKING_ACCOUNT: defaultIdentity.account, OPENVIKING_USER: defaultIdentity.user },
});
const DMP_CONFIG = dmpConfigFor({ apiKey: "vk-default", account: "", user: "" });
/** A stand-in module whose pieces load successfully, answering like the real mcpPieces. */
const pieces = () => Promise.resolve({ mcpPieces: (identity) => ({ mcpClient: MCP_CLIENT, dmpConfig: dmpConfigFor(identity) }) });

/** dmp's own identity in these tests: the fake host is not used, so loading it is refused. */
const dmpModule = () => Promise.resolve({
  loadDmpConfig: async () => ({ baseUrl: "http://127.0.0.1:1933", apiKey: "vk-default", account: "default", user: "default" }),
  loadDmpHost: async () => { throw new Error("no host in these tests"); },
});

/** Tokens for two accounts: the default one (which dmp's own proxy speaks as) and another. */
const DEFAULT_TOKEN = { id: "t_default", token: "vk-default", account: "default", user: "default" };
const OTHER_TOKEN = { id: "t_home", token: "vk-home", account: "Home", user: "admin" };

/** Let the pieces load and the proxies start. */
const settleMcp = () => new Promise((resolve) => setTimeout(resolve, 30));

/**
 * The plugin on a context whose `plugin()` records every child plugin Cordis
 * is asked to mount, with the stored tokens already in place.
 *
 * @param t - the test.
 * @param options - `tokens` to store, `mcpModule` (a promise of the stand-in
 *   module), `dmpHostModule` (default: dmp boots as vk-default, and its host
 *   cannot be loaded), `toolNames` the conversation's tools are restricted
 *   among, `agents` the live conversations (default: none), and `settle: false`
 *   to return at once, for a test that holds the pieces back and lets them go.
 * @returns fakeContext's handles plus `mounted`, `tokenFile` and `mcpModule`.
 */
async function pluginWithMcp(t, { tokens, mcpModule = pieces(), dmpHostModule = dmpModule(), toolNames, agents, settle = true }) {
  const fake = mcpContext({ toolNames, agents }, mcpModule, t);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(fake.tokenFile, JSON.stringify({ version: 1, tokens }));
  plugin.apply(fake.ctx, { tokenFile: fake.tokenFile, mcpModule: fake.mcpModule, dmpHostModule });
  if (settle) await settleMcp();
  return fake;
}

function mcpContext(overrides, mcpModule, t) {
  const mounted = [];
  const fake = fakeContext({ ...overrides, plugin: (definition, config) => {
    const entry = { definition, config, disposed: false };
    mounted.push(entry);
    return { dispose: async () => { entry.disposed = true; } };
  } });
  return { ...fake, mounted, mcpModule, tokenFile: join(tempDirFor(t, "ovsu-index-"), "tokens.json") };
}

test("a proxy is started for each stored token other than dmp's own", async (t) => {
  // dmp already runs a proxy for the token it boots with; a second one for the
  // same token would only be a duplicate process serving the same tools.
  const { mounted } = await pluginWithMcp(t, { tokens: [DEFAULT_TOKEN, OTHER_TOKEN] });
  assert.deepEqual(mounted.map((m) => m.config.serverName), ["openviking_t_home"]);
  for (const m of mounted) assert.equal(m.definition, MCP_CLIENT);
  const config = mounted[0].config;
  // how the proxy is launched is dmp's; the identity is this account's
  assert.equal(config.command, DMP_CONFIG.command);
  assert.deepEqual(config.args, DMP_CONFIG.args);
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(config.env.OPENVIKING_CREDENTIAL_SOURCE, "env");
  assert.equal(config.env.OPENVIKING_API_KEY, "vk-home");
  assert.equal(config.env.OPENVIKING_ACCOUNT, "Home");
  assert.equal(config.env.OPENVIKING_USER, "admin");
});

test("every stored token gets a proxy when dmp's own identity cannot be read", async (t) => {
  // dmp's config module may be missing or unloadable. Then dmp's own token
  // cannot be told apart, and the safe answer is a proxy for every token:
  // one duplicate process, never a conversation shown another account's tools.
  const { mounted } = await pluginWithMcp(t, { tokens: [DEFAULT_TOKEN, OTHER_TOKEN], dmpHostModule: Promise.resolve({}) });
  assert.deepEqual(mounted.map((m) => m.config.serverName).sort(), ["openviking_t_default", "openviking_t_home"]);
});

test("a conversation that chose an account before its proxy was up has its tools gated once the proxy registers", async (t) => {
  // This is the path that took the host down. The proxies start asynchronously
  // after this plugin has loaded; when they do, every conversation that already
  // chose an account has its tool gate redone, because that account's tools
  // were not registered to be named the first time. That redo reads the live
  // conversations (ctx.agents), and it used to run without that service being
  // injected: the suite was green, and the host exited on startup.
  //
  // So the assertion is about the effect, not about nothing being thrown: an
  // exception caught inside the callback would leave the suite just as green.
  const chosen = { session: { id: "s-chosen", header: {} }, ctx: null };
  const toolNames = ["read", "mcp__openviking__search"];
  // the pieces load only once the test lets them: the conversation chooses first
  let loadPieces;
  const slow = new Promise((resolve) => { loadPieces = () => resolve(pieces()); });
  const handle = await pluginWithMcp(t, { tokens: [OTHER_TOKEN], mcpModule: slow, toolNames, agents: { list: () => [chosen] } });
  const { ctx, registered, gates } = handle;
  const session = { id: "s-chosen", header: {}, events: [] };
  chosen.session = session;
  chosen.ctx = handle.extend({ agent: chosen, tools: ctx.tools });
  // the conversation chooses, the way a real one does: one agent, one session
  await registered.get("ov-token").handler({ agent: chosen, rawInput: "t_home" });
  // DSH appends the command to the conversation's log before the handler runs
  session.events.push({ type: "command/run", data: { name: "ov-token", args: "t_home" } });
  // only the default account's OpenViking tool exists so far: that is all the gate can hide
  assert.deepEqual(gates.filter((g) => g.live()).map((g) => g.filter), [{ deny: ["mcp__openviking__search"] }]);

  // now the account's proxy comes up and its tool registers
  toolNames.push("mcp__openviking_t_home__search");
  loadPieces();
  await settleMcp();
  assert.equal(handle.mounted.length, 1, "the proxy did not start");
  // the gate was redone for that conversation: still the default account's tool
  // hidden, by a restriction made AFTER the proxy registered (the newest gate)
  const newest = gates.filter((g) => g.live()).at(-1);
  assert.ok(newest, "no gate is live for the conversation after its proxy came up");
  assert.deepEqual(newest.filter, { deny: ["mcp__openviking__search"] });
  assert.ok(gates.length >= 2, "the gate was not redone when the proxy registered");
  // and nothing about the redo reached the trace as a failure
  const { readFileSync } = await import("node:fs");
  const trace = readFileSync(handle.tokenFile.replace(/tokens\.json$/, "trace.log"), "utf8");
  assert.ok(!/tool gates NOT reapplied/.test(trace), `the redo failed: ${trace.split("\n").at(-2)}`);
});

test("when the DSH-only pieces cannot be fetched, no proxy starts and the reason is traced", async (t) => {
  // Outside DSH, or on a DSH that lacks the bridge, the plugin must still
  // work: every conversation then sees the default account's tools.
  const failing = Promise.resolve({ mcpPieces: () => { throw new Error("Cannot find package '@deepseek-ai/dsh-mcp-client'"); } });
  const { mounted, tokenFile } = await pluginWithMcp(t, { tokens: [OTHER_TOKEN], mcpModule: failing });
  assert.equal(mounted.length, 0, "a proxy was started although the pieces failed");
  const { readFileSync } = await import("node:fs");
  const trace = readFileSync(tokenFile.replace(/tokens\.json$/, "trace.log"), "utf8");
  assert.match(trace, /mcp pieces NOT available: Cannot find package '@deepseek-ai\/dsh-mcp-client'/);
});

test("unloading while the pieces are still loading starts no proxy", async (t) => {
  // Unloaded mid-load, and the load then settles: starting the proxies anyway
  // would leave processes that nobody owns.
  let release;
  const slow = new Promise((resolve) => { release = () => resolve({ mcpPieces: (identity) => ({ mcpClient: MCP_CLIENT, dmpConfig: dmpConfigFor(identity) }) }); });
  const { writeFileSync } = await import("node:fs");
  const fake = mcpContext({}, slow, t);
  writeFileSync(fake.tokenFile, JSON.stringify({ version: 1, tokens: [OTHER_TOKEN] }));
  plugin.apply(fake.ctx, { tokenFile: fake.tokenFile, mcpModule: fake.mcpModule });
  await fake.unload();
  release();
  await settleMcp();
  assert.equal(fake.mounted.length, 0, "a proxy started after the plugin was unloaded");
});

test("unloading stops the proxies the plugin started", async (t) => {
  const { mounted, unload } = await pluginWithMcp(t, { tokens: [OTHER_TOKEN] });
  assert.equal(mounted.length, 1);
  await unload();
  assert.equal(mounted[0].disposed, true, "the proxy outlived the plugin");
});

test("a conversation on another account is shown only that account's tools, and the default's on the default", async (t) => {
  const toolNames = ["read", "write", "mcp__openviking__search", "mcp__openviking_t_home__search"];
  const handle = await pluginWithMcp(t, { tokens: [DEFAULT_TOKEN, OTHER_TOKEN], toolNames });
  const { gates, registered } = handle;
  const handler = registered.get("ov-token").handler;
  const live = () => gates.filter((gate) => gate.live()).map((gate) => gate.filter);

  // the conversation chooses Home: the default account's OpenViking tools go
  assert.deepEqual(handler(invocationFor(handle, "t_home")), { kind: "success" });
  assert.deepEqual(live(), [{ deny: ["mcp__openviking__search"] }]);
  // back to the default: Home's tools go, and nothing else is touched
  assert.deepEqual(handler(invocationFor(handle, "")), { kind: "success" });
  assert.deepEqual(live(), [{ deny: ["mcp__openviking_t_home__search"] }]);
});
