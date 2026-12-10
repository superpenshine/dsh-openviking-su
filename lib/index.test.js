import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempDirFor } from "./test-helpers.js";
import { enforcingContext } from "./test-cordis-context.js";
import * as plugin from "./index.js";
import { COMMAND_NAME, PROJECTION_KEY, readSelection } from "./selection.js";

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

/**
 * A stand-in for `ctx.sessionProjections` (dsh-session-projection), doing what
 * the real registry does with a definition and nothing more.
 *
 * `register()` answers ONE object that is two things at once, as the real one
 * does: a function that releases the registration when called, and a thenable
 * that settles to the ready handle. A test that mistook one for the other had
 * the plugin calling the handle as a disposer.
 *
 * Inside, the real registry holds the unit through an effect on ITS OWN
 * context, which outlives any one plugin: nothing is released when a plugin
 * goes away unless that plugin releases what `register()` handed it. So the
 * holder here is not tied to the plugin's effects, and `refs()` says what is
 * held right now.
 *
 * It does NOT fold anything: a test drives a unit's own `init` and `apply`.
 *
 * @returns the service, plus `units` for a test to read.
 */
function fakeProjections() {
  const units = [];
  return {
    units,
    register(definition) {
      const unit = { ...definition, holders: 1, refs: () => unit.holders };
      units.push(unit);
      // what the plugin is handed: call it to release, await it for the handle
      const release = () => { unit.holders = 0; return Promise.resolve(); };
      const ready = Promise.resolve({ stateOf: () => undefined, dispose: release });
      return Object.assign(release, { then: ready.then.bind(ready) });
    },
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
  // the registry is built after `plain`, because it registers through the
  // context's own `effect`, as the real one does
  plain.sessionProjections = overrides.sessionProjections ?? fakeProjections();
  // refuse reads of services the plugin did not inject, as Cordis's context does:
  // a plain object let regateAll read `ctx.agents` un-injected, and the host crashed on startup
  const ctx = enforcingContext(plain, plugin.inject);
  return {
    ctx,
    registered,
    gates,
    cleanups,
    agents,
    projections: plain.sessionProjections,
    // a scoped context, as agent.ctx: its own members are defined on it the way
    // Cordis's extend() defines them, not assigned through the proxy
    extend: (extra) => Object.defineProperties(Object.create(ctx), Object.fromEntries(
      Object.entries(extra).map(([key, value]) => [key, { value, enumerable: true, writable: true, configurable: true }]),
    )),
    // services constructed with this context register themselves here
    services: new Map(),
    // Cordis awaits a disposer's promise before it is done unloading; so does this
    unload: async () => { await Promise.all(cleanups.map((dispose) => dispose())); cleanups.length = 0; },
    /**
     * When everything `apply()` started has landed.
     *
     * A registration, like every other piece this plugin starts, is on its way
     * when `apply()` returns; a test reads it after this.
     */
    settled: () => new Promise((resolve) => setTimeout(resolve, 10)),
  };
}

const newPlugin = (t, overrides) => {
  const tokenFile = join(tempDirFor(t, "ovsu-index-"), "tokens.json");
  return { ...fakeContext(overrides), tokenFile };
};

/**
 * DSH's schema library, the one its own packages build schemas with.
 *
 * From the extracted DSH packages when they are there (see
 * dsh-openviking-su.md), so a schema is validated by the real `z` the registry
 * runs `.parse()` with. Anywhere else a stand-in stands in: `.parse()` that
 * checks the one shape this plugin's schemas describe, and throws otherwise.
 *
 * @returns `{ z }` as `lib/schema-dsh.js` hands it over.
 */
function schemaModule() {
  const extracted = process.env.OVSU_TYPERT_DIR;
  if (extracted) {
    // zod's CommonJS entry, so this needs no await
    return Promise.resolve({ z: createRequire(import.meta.url)(join(extracted, "node_modules", "zod")) });
  }
  const string = { parse: (value) => { if (typeof value !== "string") throw new Error("expected a string"); return value; } };
  const object = (shape) => ({ parse: (value) => {
    if (value === null || typeof value !== "object") throw new Error("expected an object");
    return Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.parse(value[key])]));
  } });
  return Promise.resolve({ z: { object, string: () => string } });
}

/**
 * The config every test applies the plugin with.
 *
 * The schema library resolves only where DSH keeps it, so a test hands it in
 * rather than let `apply` import it.
 *
 * @param handle - what `newPlugin` or `mcpContext` returned.
 * @param extra - the stand-ins a test adds (`mcpModule`, `dmpHostModule`).
 * @returns the plugin's config.
 */
const configFor = (handle, extra = {}) => ({ tokenFile: handle.tokenFile, schemaModule: schemaModule(), ...extra });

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
  assert.equal(COMMAND_NAME, "ov-su");
});

// ---- the choice as a session projection ---------------------------------------
// A conversation's choice is written to its log as a `/ov-su` command. The
// browser half holds no log, so it learns the choice the way the official
// pickers do: the host folds the log into a session projection, and the page
// subscribes to that key (dsh-permission-presets does this for `permissions`).

/** Fold a unit over a log by hand, the way SessionProjectionRegistry drives it. */
const fold = (unit, events) => events.reduce((state, event) => unit.apply(state, event), unit.init({}, 0));

/**
 * The projection unit this plugin registered, found by its key.
 *
 * @param registry - the fake `sessionProjections` service.
 * @returns the registered definition.
 */
const unitOf = (registry) => registry.units.find((unit) => unit.key === PROJECTION_KEY);

test("the plugin declares the projection service, whose absence would crash the host on a read", () => {
  // Reading a Cordis service the plugin did not inject throws — at the read,
  // where `?.` does not help — and a throw while the host boots takes DSH down.
  assert.ok(plugin.inject.includes("sessionProjections"), "sessionProjections is not injected");
});

test("the plugin projects each conversation's choice from its log", async (t) => {
  const handle = newPlugin(t);
  plugin.apply(handle.ctx, configFor(handle));
  await handle.settled();
  const unit = unitOf(handle.projections);
  assert.ok(unit, `no projection named ${PROJECTION_KEY} was registered`);

  // The log as DSH writes it: `command/run` carries the command's raw input.
  const run = (args, seq) => ({ type: "command/run", seq, data: { commandId: `cmd-${seq}`, name: "ov-su", args, source: { kind: "user" } } });
  const view = (events) => unit.wire.viewSchema.parse(unit.wire.view(fold(unit, events)));
  // nothing chosen: the default account, which is what /ov-su with no argument means
  assert.deepEqual(view([]), { currentValue: "" });
  // the last /ov-su in the log wins, and its argument is trimmed
  assert.deepEqual(view([run(" t_b", 1)]), { currentValue: "t_b" });
  assert.deepEqual(view([run(" t_b", 1), run(" t_c", 2)]), { currentValue: "t_c" });
  assert.deepEqual(view([run(" t_b", 1), run(" ", 2)]), { currentValue: "" });
  // other commands are not the choice, even when their name contains this one's
  assert.deepEqual(view([
    { type: "command/run", seq: 1, data: { commandId: "c1", name: "permission", args: " read-only", source: { kind: "user" } } },
    { type: "command/run", seq: 2, data: { commandId: "c2", name: "xov-su", args: " t_b", source: { kind: "user" } } },
  ]), { currentValue: "" });
  // unrelated events leave the choice standing
  assert.deepEqual(view([run(" t_b", 1), { type: "user/message", seq: 2, data: {} }]), { currentValue: "t_b" });
});

test("an event unrelated to the choice keeps the unit's state reference, the registry's change gate", async (t) => {
  // The registry tells the browser only when a unit's state reference changes.
  // A unit that returned a fresh object for every event would publish a frame
  // per event of the whole conversation.
  const handle = newPlugin(t);
  plugin.apply(handle.ctx, configFor(handle));
  await handle.settled();
  const unit = unitOf(handle.projections);
  assert.ok(unit, `no projection named ${PROJECTION_KEY} was registered`);
  const start = unit.init({}, 0);
  const chosen = unit.apply(start, { type: "command/run", seq: 1, data: { commandId: "c1", name: "ov-su", args: " t_b", source: { kind: "user" } } });
  assert.notEqual(chosen, start, "a choice did not change the state");
  assert.equal(unit.apply(chosen, { type: "user/message", seq: 2, data: {} }), chosen, "an unrelated event replaced the state");
  assert.equal(unit.apply(chosen, { type: "command/run", seq: 3, data: { commandId: "c2", name: "permission", args: " read-only", source: { kind: "user" } } }), chosen, "another command replaced the state");
  // choosing the account that is already chosen changes nothing, and says so by reference
  assert.equal(unit.apply(chosen, { type: "command/run", seq: 4, data: { commandId: "c3", name: "ov-su", args: "t_b", source: { kind: "user" } } }), chosen, "choosing the current account again replaced the state");
});

test("unloading the plugin releases its projection", async (t) => {
  // A unit left registered after its plugin is gone keeps folding every event
  // of every conversation for nobody.
  const handle = newPlugin(t);
  plugin.apply(handle.ctx, configFor(handle));
  await handle.settled();
  assert.ok(unitOf(handle.projections), `no projection named ${PROJECTION_KEY} was registered`);
  assert.equal(unitOf(handle.projections)?.refs(), 1, "the projection was not held");
  await handle.unload();
  assert.equal(unitOf(handle.projections)?.refs(), 0, "the projection outlived the plugin");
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
  // dmp's server for this test: its own answer unless the test moves it
  const server = options.dmpModule ? (await (await options.dmpModule()).loadDmpConfig()).baseUrl : DMP_URL;
  // The recorder goes on fetch BEFORE the plugin starts: the plugin wraps
  // whatever fetch is current, so a recorder put on afterwards is never
  // reached — the wrapper still calls the one it captured.
  const seen = [];
  // how /health answers: with no identity unless the test says otherwise, so
  // that a token is "identified" only where the test means it to be
  const health = options.health ?? (() => ({}));
  const recorder = async (url, init = {}) => {
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    if (/\/health$/.test(String(url))) return new Response(JSON.stringify(health(new Headers(init.headers).get("Authorization"))), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  globalThis.fetch = recorder;
  const remote = plugin.apply(handle.ctx, configFor(handle, {
    dmpHostModule: options.dmpModule ? Promise.resolve({ ...await options.dmpModule(), loadDmpHost: async () => host }) : Promise.resolve({ loadDmpHost: async () => host }),
  }));
  await settleMcp();
  // the plugin's wrapper is on fetch now, over the recorder
  const pluginFetch = globalThis.fetch;
  return {
    ...handle, session, host, remote, seen, pluginFetch, recorder, server,
    /** dmp reads the event, then sends to the session's route: what went out? */
    dmpSends: async (sessionId = "s-1", path = `/api/v1/sessions/dsh-${sessionId}/messages/batch`, headers = AS_DMP) => {
      host.read("session/event", { session_id: sessionId, cwd: process.cwd() });
      await pluginFetch(`${server}${path}`, { method: "POST", headers });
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
    await r.registered.get("ov-su").handler(invocationFor(r, saved.id));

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
  const remote = plugin.apply(ctx, configFor(handle));
  const definition = registered.get("ov-su");
  await remote.save({ id: "t_b", name: "B", token: "vk-b", account: "team-b", user: "shen", role: "user" });
  await definition.handler(invocationFor(handle, "t_b"));
  assert.equal(gates.filter((gate) => gate.live()).length, 1);

  // (that unload also puts dmp's `read` and the global `fetch` back is checked
  // by "unloading takes the routing off dmp's host and off fetch")
  await handle.unload();
  assert.equal(registered.has("ov-su"), false);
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
    getServer: [],
    setServer: ["baseUrl"],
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
  plugin.apply(fake.ctx, configFor(fake, { mcpModule: fake.mcpModule, dmpHostModule }));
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
  await registered.get("ov-su").handler({ agent: chosen, rawInput: "t_home" });
  // DSH appends the command to the conversation's log before the handler runs
  session.events.push({ type: "command/run", data: { name: "ov-su", args: "t_home" } });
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
  plugin.apply(fake.ctx, configFor(fake, { mcpModule: fake.mcpModule }));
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
  const handler = registered.get("ov-su").handler;
  const live = () => gates.filter((gate) => gate.live()).map((gate) => gate.filter);

  // the conversation chooses Home: the default account's OpenViking tools go
  assert.equal(handler(invocationFor(handle, "t_home")).kind, "success");
  assert.deepEqual(live(), [{ deny: ["mcp__openviking__search"] }]);
  // back to the default: Home's tools go, and nothing else is touched
  assert.equal(handler(invocationFor(handle, "")).kind, "success");
  assert.deepEqual(live(), [{ deny: ["mcp__openviking_t_home__search"] }]);
});

// ---- what the command says in the conversation --------------------------------
// DSH shows a command's result on a card in the conversation: its name, then
// the text the handler answered. Without a text it falls back to its own
// generic "已完成", which said nothing about which account was chosen. The
// handler names the account instead, using the selector's own label so the
// card and the dropdown never disagree.

/** The plugin with two stored tokens: dmp's own account's, and Home's. */
async function pluginWithAccounts(t) {
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle));
  await remote.save({ id: "t_home", name: "", token: "vk-home", account: "Home", user: "admin" });
  await remote.save({ id: "t_work", name: "工作", token: "vk-work", account: "team-b", user: "shen" });
  return handle;
}

test("choosing an account says which one, by the same label the dropdown shows", async (t) => {
  const handle = await pluginWithAccounts(t);
  const { handler } = handle.registered.get("ov-su");
  assert.deepEqual(handler(invocationFor(handle, "t_home")), { kind: "success", text: "已切换到Home / admin" });
  // a named token is shown by its name alone, as the dropdown shows it
  assert.deepEqual(handler(invocationFor(handle, "t_work")), { kind: "success", text: "已切换到工作" });
});

test("switching back to the default account says so", async (t) => {
  const handle = await pluginWithAccounts(t);
  const { handler } = handle.registered.get("ov-su");
  assert.deepEqual(handler(invocationFor(handle, "")), { kind: "success", text: "已切换到默认" });
});

test("the command with no argument switches back to the default, and says so rather than claiming to only report", async (t) => {
  // DSH writes a command into the conversation's log BEFORE it runs the
  // handler, and for this plugin that record IS the choice. So a bare /ov-su
  // typed by hand is a switch to the default account, whatever it was meant
  // as: the card must not pretend it only looked. (DSH's own /permission can
  // answer "current preset …" because the permission is not read back off the
  // log.)
  const handle = await pluginWithAccounts(t);
  const { handler } = handle.registered.get("ov-su");
  const session = { id: "s-1", header: {}, events: [{ type: "command/run", data: { name: "ov-su", args: "t_home" } }] };
  // the conversation chose Home, and DSH has just logged the bare command after it
  session.events.push({ type: "command/run", data: { name: "ov-su", args: "" } });
  assert.deepEqual(handler(invocationFor(handle, "")), { kind: "success", text: "已切换到默认" });
  // and that is what the router now reads off the log
  assert.equal(readSelection(session, COMMAND_NAME), undefined);
});

test("an unknown token is refused, and says which one", async (t) => {
  const handle = await pluginWithAccounts(t);
  const { handler } = handle.registered.get("ov-su");
  assert.deepEqual(handler(invocationFor(handle, "t_nope")), { kind: "error", text: 'unknown OpenViking token "t_nope"' });
});

// ---- which server a token is verified against ---------------------------------
// The probe reaches for the same OpenViking server the conversations' memory
// goes to. That server is wherever dmp is configured to talk to, so the probe
// takes dmp's answer: a hard-wired address showed "无法连接" for every token on
// a machine whose server lives elsewhere, while the memory itself worked.
// (The address in these tests is deliberately NOT 127.0.0.1:1933, which is the
// plugin's own fallback: with that address the test could not tell the two
// apart.)

/** dmp configured for a server of its own, with its host object unloadable as in the other tests. */
const dmpModuleAt = (baseUrl) => () => Promise.resolve({
  loadDmpConfig: async () => ({ baseUrl, apiKey: "vk-default", account: "default", user: "default" }),
  loadDmpHost: async () => { throw new Error("no host in these tests"); },
});

test("a token is verified against the server dmp is configured for, not the plugin's fallback", async (t) => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  // the request is recorded and answered, never sent
  globalThis.fetch = async (url, init) => {
    seen.push([String(url), new Headers(init.headers).get("Authorization")]);
    return new Response(JSON.stringify({ account_id: "Home", user_id: "admin", role: "admin" }), { status: 200 });
  };
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: dmpModuleAt("http://10.0.0.7:1933")() }));
  await handle.settled();
  const result = await remote.probe("vk-home");
  assert.deepEqual(result, { ok: true, account: "Home", user: "admin", role: "admin" });
  assert.deepEqual(seen, [["http://10.0.0.7:1933/health", "Bearer vk-home"]]);
});

test("a probe made before dmp's configuration has arrived waits for it rather than guessing", async (t) => {
  // dmp's config loads asynchronously, and a token may be pasted into Settings
  // before it has. Guessing the fallback address there would report a working
  // server as unreachable.
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  let answerConfig;
  const slow = () => Promise.resolve({
    loadDmpConfig: () => new Promise((resolve) => { answerConfig = () => resolve({ baseUrl: "http://10.0.0.7:1933", apiKey: "vk-default", account: "default", user: "default" }); }),
    loadDmpHost: async () => { throw new Error("no host in these tests"); },
  });
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: slow() }));
  await handle.settled();
  const probing = remote.probe("vk-home");
  // dmp has not answered yet: nothing has been sent anywhere
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(seen, [], "the probe went to an address of its own choosing");
  answerConfig();
  await probing;
  assert.deepEqual(seen, ["http://10.0.0.7:1933/health"]);
});

test("the plugin's own configured address, when it has one, comes before dmp's", async (t) => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle, { baseUrl: "http://10.0.9.1:1933", dmpHostModule: dmpModuleAt("http://10.0.0.7:1933")() }));
  await handle.settled();
  await remote.probe("vk-a");
  assert.deepEqual(seen, ["http://10.0.9.1:1933/health"]);
});

test("without dmp's configuration the probe still reaches the plugin's fallback address", async (t) => {
  // dmp may be missing or unloadable. Verifying a token must not hang on it:
  // the fallback is the address dsh-memory-plugin itself uses by default.
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: Promise.resolve({}) }));
  await handle.settled();
  await remote.probe("vk-a");
  assert.deepEqual(seen, ["http://127.0.0.1:1933/health"]);
});

test("a dmp that cannot be loaded leaves the rest of the plugin working on the fallback address", async (t) => {
  // dmp may be missing, or broken by an upgrade. That must cost only what
  // needs dmp: tokens are still verified, stored and listed, against the
  // address dsh-memory-plugin itself defaults to.
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, init) => {
    seen.push([String(url), new Headers(init.headers).get("Authorization")]);
    return new Response(JSON.stringify({ account_id: "Home", user_id: "admin", role: "admin" }), { status: 200 });
  };
  const handle = newPlugin(t);
  const remote = plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: Promise.reject(new Error("dsh-memory-plugin is not installed")) }));
  await handle.settled();
  assert.deepEqual(await remote.probe("vk-home"), { ok: true, account: "Home", user: "admin", role: "admin" });
  assert.deepEqual(seen, [["http://127.0.0.1:1933/health", "Bearer vk-home"]]);
  // and it says so in the trace rather than failing silently
  const { readFileSync } = await import("node:fs");
  const trace = readFileSync(handle.tokenFile.replace(/tokens\.json$/, "trace.log"), "utf8");
  assert.match(trace, /dmp NOT available: dsh-memory-plugin is not installed/);
  // nothing is routed: there is no dmp host to wrap
  assert.equal(plugin.routerOf(), undefined);
});

test("the memory and the token probe reach the same server", async (t) => {
  // They were two rules. A token was verified against one address while the
  // conversations' memory went to another, and a server that lived anywhere
  // but the fallback showed every token as unreachable.
  const r = await pluginWithRouting(t, { dmpModule: dmpModuleAt("http://10.0.0.7:1933") });
  try {
    assert.equal(r.server, "http://10.0.0.7:1933", "dmp's server was not taken from its configuration");
    // the router is installed ON that server: it is the address whose requests it rewrites
    assert.equal(plugin.routerOf().serverUrl(), "http://10.0.0.7:1933", "routing is not on dmp's server");
    // a conversation's memory request goes out as dmp makes it
    await r.dmpSends();
    const memory = r.seen.at(-1).url;
    // and a token is verified against that same server
    await r.remote.probe("vk-a");
    const probe = r.seen.at(-1).url;
    assert.equal(new URL(probe).host, new URL(memory).host, "the probe and the memory reach different servers");
    assert.equal(memory, "http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch");
    assert.equal(probe, "http://10.0.0.7:1933/health");
  } finally {
    await r.unload();
  }
});

// ---- choosing the server from Settings ----------------------------------------
// The user may point the plugin at another OpenViking server. Tokens are then
// verified against it, and so is the memory of every conversation that chose
// one of them. The default account is the exception: it is dmp's own, and
// goes on talking to dmp's own server with dmp's own token.

/** The plugin with dmp on DMP's server and a recorder on fetch; answers /health as `health` says. */
async function pluginChoosing(t, { dmpUrl = "http://10.0.0.7:1933", health = () => ({ account_id: "Home", user_id: "admin", role: "admin" }) } = {}) {
  const seen = [];
  const mounted = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    if (/\/health$/.test(String(url))) return new Response(JSON.stringify(health(new Headers(init.headers).get("Authorization"))), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  const host = fakeDmpHost();
  const handle = newPlugin(t, { sessions: { get: () => undefined }, plugin: (definition, config) => {
    const entry = { definition, config, disposed: false };
    mounted.push(entry);
    return { dispose: async () => { entry.disposed = true; } };
  } });
  const remote = plugin.apply(handle.ctx, configFor(handle, {
    dmpHostModule: Promise.resolve({
      loadDmpConfig: async () => ({ baseUrl: dmpUrl, apiKey: "vk-default", account: "default", user: "default" }),
      loadDmpHost: async () => host,
    }),
    // the pieces that resolve only inside DSH, as a stand-in that loads
    mcpModule: Promise.resolve({ mcpPieces: (identity) => ({ mcpClient: MCP_CLIENT, dmpConfig: dmpConfigFor(identity) }) }),
  }));
  await settleMcp();
  await handle.settled();
  return { ...handle, remote, host, seen, mounted };
}

test("before the user chooses, the server in use follows dmp", async (t) => {
  const r = await pluginChoosing(t);
  // no choice of the user's, and the address in effect is dmp's
  assert.deepEqual(await r.remote.getServer(), { baseUrl: null, effective: "http://10.0.0.7:1933" });
  assert.equal(plugin.routerOf().serverUrl(), "http://10.0.0.7:1933");
  assert.equal(plugin.routerOf().targetUrl(), "http://10.0.0.7:1933");
});

test("choosing a server from Settings moves token verification, routing and the proxies to it", async (t) => {
  const r = await pluginChoosing(t);
  const answer = await r.remote.setServer("http://10.0.0.9:1933");
  assert.equal(answer.baseUrl, "http://10.0.0.9:1933");
  // tokens are verified against it from now on
  r.seen.length = 0;
  await r.remote.probe("vk-a");
  assert.equal(r.seen.at(-1).url, "http://10.0.0.9:1933/health");
  // dmp still SENDS to its own server, so that is still what is recognised as
  // its traffic; what moves is where a chosen account's request is sent
  assert.equal(plugin.routerOf().serverUrl(), "http://10.0.0.7:1933");
  assert.equal(plugin.routerOf().targetUrl(), "http://10.0.0.9:1933");
  assert.equal(plugin.routerOf().redirected("http://10.0.0.7:1933/api/v1/search/search?q=x"), "http://10.0.0.9:1933/api/v1/search/search?q=x");
});

test("the default account stays on dmp's own server and token whatever the user chose", async (t) => {
  // "默认" is dmp's account. A conversation on it must keep talking to dmp's
  // server with dmp's token: that is the only place that token is good.
  const r = await pluginChoosing(t);
  await r.remote.setServer("http://10.0.0.9:1933");
  r.host.read("session/event", { session_id: "s-none", cwd: process.cwd() });
  await globalThis.fetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-none/messages/batch", { method: "POST", headers: AS_DMP });
  // untouched: as dmp made it, to dmp's server
  assert.equal(r.seen.at(-1).headers.get("Authorization"), "Bearer dmp-key");
});

test("each account's proxy is pointed at the chosen server", async (t) => {
  // A proxy takes its server from OPENVIKING_URL in its environment. Without
  // it the proxy reads dmp's ovcli.conf and talks to a different server than
  // the one the account's token was verified on.
  const r = await pluginChoosing(t);
  await r.remote.save({ name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" });
  await settleMcp();
  await r.remote.setServer("http://10.0.0.9:1933");
  await settleMcp();
  // the proxies still running, not the ones replaced for the old server
  const live = r.mounted.filter((proxy) => !proxy.disposed);
  assert.ok(live.length > 0, "no proxy is running for the token");
  for (const proxy of live) assert.equal(proxy.config.env.OPENVIKING_URL, "http://10.0.0.9:1933");
  // and every proxy started on the old server is gone
  assert.ok(r.mounted.filter((proxy) => proxy.config.env.OPENVIKING_URL !== "http://10.0.0.9:1933").every((proxy) => proxy.disposed), "a proxy is still running on the old server");
});

test("a token the chosen server does not know is not offered in the dropdown any more", async (t) => {
  // The token was issued by another server. Its text is kept, its identity is
  // not: the dropdown lists accounts, and this token is none on that server.
  const r = await pluginChoosing(t, { health: (authorization) => (authorization === "Bearer vk-other" ? {} : { account_id: "Home", user_id: "admin", role: "admin" }) });
  await r.remote.save({ name: "", token: "vk-home", account: "Old", user: "x", role: "" });
  const other = await r.remote.save({ name: "", token: "vk-other", account: "Other", user: "y", role: "" });
  const answer = await r.remote.setServer("http://10.0.0.9:1933");
  const listed = await r.remote.list();
  assert.deepEqual(listed.map((token) => [token.account, token.user]), [["Home", "admin"], ["", ""]]);
  assert.deepEqual(answer.unidentified.map((token) => token.id), [other.id]);
  // and the host refuses to switch a conversation to it
  const { handler } = r.registered.get("ov-su");
  assert.equal(handler(invocationFor(r, other.id)).kind, "error");
});

test("a conversation's memory request is redirected to the chosen server, not merely re-labelled", async (t) => {
  // dmp always sends to ITS OWN server. When the user has chosen another one
  // for the accounts, a conversation that chose an account must have its
  // request sent to the chosen server — the token is not good anywhere else.
  // Replacing only the identity would send a foreign token to dmp's server.
  const r = await pluginWithRouting(t, { dmpModule: dmpModuleAt("http://10.0.0.7:1933"), health: (authorization) => (authorization === "Bearer vk-home" ? { account_id: "Home", user_id: "admin", role: "admin" } : {}) });
  try {
    const saved = await r.remote.save({ name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" });
    r.session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: saved.id } });
    await r.remote.setServer("http://10.0.0.9:1933");
    await settleMcp();
    assert.equal(r.remote.get(saved.id).account, "Home", "the chosen server did not identify the token");
    // dmp reads the event, then sends to ITS server, as it always does
    r.host.read("session/event", { session_id: "s-1", cwd: process.cwd() });
    await r.pluginFetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", { method: "POST", headers: AS_DMP });
    // the request just made: the last one that is not a /health probe
    const sent = r.seen.filter((request) => !request.url.endsWith("/health")).at(-1);
    assert.equal(sent.url, "http://10.0.0.9:1933/api/v1/sessions/dsh-s-1/messages/batch", "the request still went to dmp's server");
    assert.equal(sent.headers.get("Authorization"), "Bearer vk-home");
    assert.equal(sent.headers.get("X-OpenViking-Account"), "Home");
  } finally {
    await r.unload();
  }
});

test("a conversation on the default account keeps sending to dmp's own server after another was chosen", async (t) => {
  const r = await pluginWithRouting(t, { dmpModule: dmpModuleAt("http://10.0.0.7:1933") });
  try {
    await r.remote.setServer("http://10.0.0.9:1933");
    r.host.read("session/event", { session_id: "s-1", cwd: process.cwd() });
    await r.pluginFetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", { method: "POST", headers: AS_DMP });
    const sent = r.seen.at(-1);
    assert.equal(sent.url, "http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch");
    assert.equal(sent.headers.get("Authorization"), "Bearer dmp-key");
  } finally {
    await r.unload();
  }
});

test("a token saved from Settings gets its proxy without a restart", async (t) => {
  // The proxies were brought in step with the stored tokens once, as the
  // plugin started. A token added later never got one until DSH was
  // restarted, so its tools were missing from every conversation that chose it.
  const r = await pluginChoosing(t);
  const saved = await r.remote.save({ name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" });
  await settleMcp();
  assert.deepEqual(r.mounted.map((proxy) => proxy.config.serverName), [`openviking_${saved.id}`]);
  assert.equal(r.mounted[0].config.env.OPENVIKING_API_KEY, "vk-home");
});

test("a token removed from Settings loses its proxy", async (t) => {
  const r = await pluginChoosing(t);
  const saved = await r.remote.save({ name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" });
  await settleMcp();
  assert.equal(r.mounted.length, 1);
  r.remote.remove(saved.id);
  await settleMcp();
  assert.equal(r.mounted[0].disposed, true, "the proxy outlived its token");
});

test("a conversation whose chosen token can no longer be identified goes as the default account", async (t) => {
  // The conversation chose a token, and the user then pointed the plugin at a
  // server that does not know it. The choice is still in the conversation's
  // log, but the token names no account there: sending its text to that
  // server would only be refused (401), and the conversation would lose its
  // memory. It goes as the default account instead, to dmp's own server.
  const r = await pluginWithRouting(t, { dmpModule: dmpModuleAt("http://10.0.0.7:1933") });
  try {
    const saved = await r.remote.save({ name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" });
    r.session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: saved.id } });
    // the new server answers /health with no identity (the recorder answers {} to everything)
    await r.remote.setServer("http://10.0.0.9:1933");
    assert.equal(r.remote.get(saved.id).account, "", "the token should have lost its identity on the new server");
    r.host.read("session/event", { session_id: "s-1", cwd: process.cwd() });
    await r.pluginFetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", { method: "POST", headers: AS_DMP });
    const sent = r.seen.filter((request) => !request.url.endsWith("/health")).at(-1);
    assert.equal(sent.url, "http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", "a token with no account must not move the request");
    assert.equal(sent.headers.get("Authorization"), "Bearer dmp-key", "a token with no account must not be sent");
  } finally {
    await r.unload();
  }
});

test("after another server is chosen, dmp's own server is still recognised as dmp's traffic, and only it", async (t) => {
  // dmp goes on sending to ITS server whatever the user chose for the
  // accounts. The router recognises a request as dmp's by that address; if it
  // recognised by the chosen one instead, nothing dmp sends would ever match
  // — and a conversation's request would silently go out as the default
  // account. "The request was left alone" cannot tell the two apart, so this
  // is asserted on the recognition itself.
  const r = await pluginWithRouting(t, { dmpModule: dmpModuleAt("http://10.0.0.7:1933") });
  try {
    await r.remote.setServer("http://10.0.0.9:1933");
    const router = plugin.routerOf();
    assert.equal(router.serverUrl(), "http://10.0.0.7:1933", "dmp's own server must stay what dmp's traffic is recognised by");
    assert.equal(router.targetUrl(), "http://10.0.0.9:1933");
    assert.equal(router.wouldRoute("http://10.0.0.7:1933/api/v1/sessions/x/messages/batch"), true, "a request dmp makes is no longer recognised");
    assert.equal(router.wouldRoute("http://10.0.0.9:1933/api/v1/sessions/x/messages/batch"), false, "the chosen server is mistaken for dmp's own traffic");
  } finally {
    await r.unload();
  }
});

test("on a restart with a server already chosen, dmp's traffic is recognised on dmp's server and sent to the chosen one", async (t) => {
  // The user chose a server in an earlier run, so it is in the file before
  // the plugin starts. From the very first request, dmp's traffic must be
  // recognised by dmp's OWN address (where dmp sends) and redirected to the
  // chosen one: recognising by the chosen address would match nothing dmp
  // ever sends, and every conversation would silently go as the default
  // account until the user touched the address again.
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const recorder = async (url, init = {}) => { seen.push({ url: String(url), headers: new Headers(init.headers) }); return new Response("{}", { status: 200 }); };
  globalThis.fetch = recorder;
  const session = { id: "s-1", header: {}, events: [] };
  const handle = newPlugin(t, { sessions: { get: () => session } });
  // the file as an earlier run left it: a chosen server, and a token on it
  const { writeFileSync } = await import("node:fs");
  writeFileSync(handle.tokenFile, JSON.stringify({ version: 2, baseUrl: "http://10.0.0.9:1933", tokens: [{ id: "t_home", name: "", token: "vk-home", account: "Home", user: "admin", role: "admin" }] }));
  session.events.push({ type: "command/run", data: { name: COMMAND_NAME, args: "t_home" } });
  const host = fakeDmpHost();
  plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: Promise.resolve({ ...await dmpModuleAt("http://10.0.0.7:1933")(), loadDmpHost: async () => host }) }));
  await settleMcp();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const router = plugin.routerOf();
  assert.equal(router.serverUrl(), "http://10.0.0.7:1933");
  assert.equal(router.targetUrl(), "http://10.0.0.9:1933");
  assert.equal(router.wouldRoute("http://10.0.0.7:1933/api/v1/sessions/x/messages/batch"), true);
  assert.equal(router.wouldRoute("http://10.0.0.9:1933/api/v1/sessions/x/messages/batch"), false);
  // and a conversation's very first request is redirected, with its account
  host.read("session/event", { session_id: "s-1", cwd: process.cwd() });
  await globalThis.fetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", { method: "POST", headers: AS_DMP });
  const sent = seen.at(-1);
  assert.equal(sent.url, "http://10.0.0.9:1933/api/v1/sessions/dsh-s-1/messages/batch");
  assert.equal(sent.headers.get("Authorization"), "Bearer vk-home");
  await handle.unload();
});

test("a conversation whose chosen token became unidentifiable is sent as the default account, to dmp's own server", async (t) => {
  // The whole chain in one: the conversation's log names a token, the token
  // names no account on the server now in use, and the request that goes out
  // is the default account's — dmp's own token, to dmp's own server. The
  // dropdown reads "默认" for this conversation; this is the host keeping the
  // same promise.
  const session = { id: "s-1", header: {}, events: [{ type: "command/run", data: { name: COMMAND_NAME, args: "t_old" } }] };
  const seen = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, init = {}) => { seen.push({ url: String(url), headers: new Headers(init.headers) }); return new Response("{}", { status: 200 }); };
  const host = fakeDmpHost();
  const handle = newPlugin(t, { sessions: { get: () => session } });
  const { writeFileSync } = await import("node:fs");
  // a server was chosen earlier, and this token is not one of its
  writeFileSync(handle.tokenFile, JSON.stringify({ version: 2, baseUrl: "http://10.0.0.9:1933", tokens: [{ id: "t_old", name: "", token: "vk-foreign", account: "", user: "", role: "" }] }));
  plugin.apply(handle.ctx, configFor(handle, { dmpHostModule: Promise.resolve({ ...await dmpModuleAt("http://10.0.0.7:1933")(), loadDmpHost: async () => host }) }));
  await settleMcp();
  await new Promise((resolve) => setTimeout(resolve, 20));
  host.read("session/event", { session_id: "s-1", cwd: process.cwd() });
  await globalThis.fetch("http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", { method: "POST", headers: AS_DMP });
  const sent = seen.filter((request) => !request.url.endsWith("/health")).at(-1);
  assert.equal(sent.url, "http://10.0.0.7:1933/api/v1/sessions/dsh-s-1/messages/batch", "a token that names no account must not move the request");
  assert.equal(sent.headers.get("Authorization"), "Bearer dmp-key", "a token that names no account must not be sent");
  assert.equal(sent.headers.get("X-OpenViking-Account"), "default");
  await handle.unload();
});
