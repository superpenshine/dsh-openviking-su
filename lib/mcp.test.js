import { test } from "node:test";
import assert from "node:assert/strict";
import { createToolGate, foreignServerNames, proxyConfigFor, installProxies } from "./mcp.js";

const DMP_CONFIG = {
  transport: "stdio",
  serverName: "openviking",
  command: "node.exe",
  args: ["C:/dmp/servers/mcp-proxy.mjs"],
  env: {
    ELECTRON_RUN_AS_NODE: "1",
    OPENVIKING_CREDENTIAL_SOURCE: "env",
    OPENVIKING_URL: "http://127.0.0.1:1933",
    OPENVIKING_API_KEY: "vk-default",
    OPENVIKING_ACCOUNT: "default",
    OPENVIKING_USER: "default",
    OPENVIKING_AUTH_MODE: "api_key",
    OPENVIKING_TIMEOUT_MS: "15000",
  },
  toolCallTimeoutMs: 60000,
};

test("proxyConfigFor builds an mcp-client config that speaks as the given token", () => {
  const config = proxyConfigFor({ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }, DMP_CONFIG);
  assert.equal(config.transport, "stdio");
  assert.equal(config.serverName, "openviking_t_b");
  assert.equal(config.command, "node.exe");
  assert.deepEqual(config.args, ["C:/dmp/servers/mcp-proxy.mjs"]);
  assert.equal(config.toolCallTimeoutMs, 60000);
  assert.equal(config.env.OPENVIKING_CREDENTIAL_SOURCE, "env");
  assert.equal(config.env.OPENVIKING_API_KEY, "vk-b");
  assert.equal(config.env.OPENVIKING_ACCOUNT, "team-b");
  assert.equal(config.env.OPENVIKING_USER, "shen");
  assert.equal(config.env.OPENVIKING_URL, "http://127.0.0.1:1933");
  assert.ok(!JSON.stringify(config).includes("vk-default"));
});

test("the generated serverName always satisfies the mcp-client name rule", () => {
  const pattern = /^[A-Za-z0-9_-]{1,32}$/;
  for (const id of ["t_1", "a".repeat(40), "t_../x", "t_中文"]) {
    const config = proxyConfigFor({ id, token: "vk", account: "a", user: "u" }, DMP_CONFIG);
    assert.match(config.serverName, pattern);
  }
});

test("distinct ids never collapse into the same serverName", () => {
  const names = new Set(["t_../x", "t_..%2Fx", "t_a", "t_b"].map((id) => proxyConfigFor({ id, token: "vk", account: "a", user: "u" }, DMP_CONFIG).serverName));
  assert.equal(names.size, 4);
});

test("foreignServerNames lists every account except the current one", () => {
  assert.deepEqual(foreignServerNames("openviking_t_b", ["openviking", "openviking_t_b", "openviking_t_c"]), ["openviking", "openviking_t_c"]);
  assert.deepEqual(foreignServerNames("openviking", ["openviking", "openviking_t_b"]), ["openviking_t_b"]);
  assert.deepEqual(foreignServerNames("openviking", ["openviking"]), []);
});

/** Tool names DSH has registered for the three accounts' proxies. */
const REGISTERED = [
  "mcp__openviking__search", "mcp__openviking__read",
  "mcp__openviking_t_b__search", "mcp__openviking_t_b__read",
  "mcp__openviking_t_c__search",
  "read", "mcp__windows__screenshot", // unrelated tools must never be touched
];

function fakeTools() {
  const calls = [];
  const active = () => calls.filter((call) => call[0] === "restrict" && call[1]());
  return {
    calls,
    tools: {
      restrict(filter) {
        let live = true;
        const entry = ["restrict", () => live, filter];
        calls.push(entry);
        return () => {
          live = false;
          calls.push(["lift", entry]);
        };
      },
    },
    activeFilters: () => active().map((call) => call[2]),
  };
}

const gateOn = (fake) => createToolGate(fake.tools, () => REGISTERED);

test("the tool gate hides every other account's tools for the conversation", () => {
  const fake = fakeTools();
  gateOn(fake).showOnly("openviking_t_b", ["openviking", "openviking_t_b", "openviking_t_c"]);
  assert.deepEqual(fake.activeFilters(), [{
    deny: ["mcp__openviking__search", "mcp__openviking__read", "mcp__openviking_t_c__search"],
  }]);
});

test("switching lifts the previous restriction before adding the new one", () => {
  const fake = fakeTools();
  const gate = gateOn(fake);
  gate.showOnly("openviking_t_b", ["openviking", "openviking_t_b"]);
  gate.showOnly("openviking", ["openviking", "openviking_t_b"]);
  assert.deepEqual(fake.activeFilters(), [{ deny: ["mcp__openviking_t_b__search", "mcp__openviking_t_b__read"] }]);
  assert.deepEqual(fake.calls.map((call) => call[0]), ["restrict", "lift", "restrict"]);
});

test("tools of an account whose proxy is not up yet are hidden once they register", () => {
  const fake = fakeTools();
  let registered = ["mcp__openviking__search"];
  const gate = createToolGate(fake.tools, () => registered);
  gate.showOnly("openviking_t_b", ["openviking", "openviking_t_b", "openviking_t_c"]);
  assert.deepEqual(fake.activeFilters(), [{ deny: ["mcp__openviking__search"] }]);
  registered = [...registered, "mcp__openviking_t_c__search"];
  // re-applying the same account picks up tools that registered in the meantime
  gate.showOnly("openviking_t_b", ["openviking", "openviking_t_b", "openviking_t_c"], { force: true });
  assert.deepEqual(fake.activeFilters(), [{
    deny: ["mcp__openviking__search", "mcp__openviking_t_c__search"],
  }]);
});

test("choosing the same account again does not touch the tools", () => {
  const fake = fakeTools();
  const gate = gateOn(fake);
  gate.showOnly("openviking", ["openviking", "openviking_t_b"]);
  const before = fake.calls.length;
  gate.showOnly("openviking", ["openviking", "openviking_t_b"]);
  assert.equal(fake.calls.length, before);
});

test("reset leaves the conversation unrestricted", () => {
  const fake = fakeTools();
  const gate = gateOn(fake);
  gate.showOnly("openviking_t_b", ["openviking", "openviking_t_b"]);
  gate.reset();
  assert.deepEqual(fake.activeFilters(), []);
  gate.reset(); // harmless twice
});

test("restrict is not called when there is nothing to hide", () => {
  const fake = fakeTools();
  gateOn(fake).showOnly("openviking_t_b", ["openviking_t_b"]);
  assert.deepEqual(fake.calls, []);
});

test("dmp's own token gets no proxy of its own: dmp already runs one for it", async () => {
  // dmp starts the "openviking" proxy with the token from ovcli.conf. The same
  // token stored here would only add a second process under the same identity,
  // so it is skipped. Any other token still gets one.
  const mounted = [];
  const mcpClient = { name: "mcp-client" };
  const ctx = { plugin(_definition, config) { mounted.push(config.serverName); return { dispose: async () => {} }; } };
  const proxies = installProxies(ctx, DMP_CONFIG, mcpClient);
  // DMP_CONFIG carries OPENVIKING_API_KEY "vk-default": dmp's own token
  const tokens = [
    { id: "t_same", token: "vk-default", account: "default", user: "default" },
    { id: "t_b", token: "vk-b", account: "team-b", user: "shen" },
  ];
  const handles = await proxies.sync(tokens);
  assert.deepEqual(mounted, ["openviking_t_b"], "a proxy was started for dmp's own token");
  assert.deepEqual([...handles.keys()], ["t_b"]);
});

test("a different token for the same account as dmp's still gets its own proxy", async () => {
  // Two tokens can name the same account and be different credentials. Letting
  // one of them ride on dmp's proxy would quietly send the other, so the
  // comparison is by token, not by account name.
  const mounted = [];
  const ctx = { plugin(_definition, config) { mounted.push(config.serverName, config.env.OPENVIKING_API_KEY); return { dispose: async () => {} }; } };
  const proxies = installProxies(ctx, DMP_CONFIG, { name: "mcp-client" });
  await proxies.sync([{ id: "t_other", token: "vk-other-key", account: "default", user: "default" }]);
  assert.deepEqual(mounted, ["openviking_t_other", "vk-other-key"], "a same-account token was made to share dmp's proxy, i.e. dmp's credential");
});

test("installProxies starts one proxy per token and reconciles on sync", async () => {
  const mounted = [];
  const disposals = [];
  const mcpClient = { name: "mcp-client" };
  const ctx = {
    plugin(definition, config) {
      assert.equal(definition, mcpClient);
      mounted.push(config.serverName);
      return { dispose: async () => { disposals.push(config.serverName); } };
    },
  };
  const proxies = installProxies(ctx, DMP_CONFIG, mcpClient);
  const tokens = [
    { id: "t_b", token: "vk-b", account: "team-b", user: "shen" },
    { id: "t_c", token: "vk-c", account: "team-c", user: "shen" },
  ];
  const handles = await proxies.sync(tokens);
  assert.deepEqual([...handles.keys()], ["t_b", "t_c"]);
  assert.deepEqual(mounted, ["openviking_t_b", "openviking_t_c"]);
  assert.deepEqual(proxies.serverNames(), ["openviking_t_b", "openviking_t_c"]);

  const next = await proxies.sync([{ id: "t_c", token: "vk-c", account: "team-c", user: "shen" }]);
  assert.equal(next.has("t_b"), false);
  assert.deepEqual(disposals, ["openviking_t_b"]);
  assert.deepEqual(mounted, ["openviking_t_b", "openviking_t_c"]); // t_c was not restarted
  assert.deepEqual(proxies.serverNames(), ["openviking_t_c"]);

  await proxies.dispose();
  assert.deepEqual(disposals, ["openviking_t_b", "openviking_t_c"]);
  assert.deepEqual(proxies.serverNames(), []);
});

// ---- which server a proxy talks to ---------------------------------------------
// A proxy reads its server from OPENVIKING_URL in its environment. The plugin's
// proxies inherit dmp's, so when the user chooses another server for the
// accounts they must be told, or each account's tools would query a server
// that does not know the account's token.

test("a proxy for a chosen server is pointed at it, and nothing else about it changes", () => {
  const dmp = proxyConfigFor({ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }, DMP_CONFIG);
  const chosen = proxyConfigFor({ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }, DMP_CONFIG, "http://10.0.0.9:1933");
  assert.equal(chosen.env.OPENVIKING_URL, "http://10.0.0.9:1933");
  assert.equal(dmp.env.OPENVIKING_URL, "http://127.0.0.1:1933");
  // the identity is the account's own either way
  assert.deepEqual(
    Object.fromEntries(Object.entries(chosen.env).filter(([name]) => name !== "OPENVIKING_URL")),
    Object.fromEntries(Object.entries(dmp.env).filter(([name]) => name !== "OPENVIKING_URL")),
  );
  assert.deepEqual({ ...chosen, env: undefined }, { ...dmp, env: undefined });
});

test("a server that is not given leaves the proxy on dmp's", () => {
  for (const server of [undefined, null, ""]) {
    assert.equal(proxyConfigFor({ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }, DMP_CONFIG, server).env.OPENVIKING_URL, "http://127.0.0.1:1933");
  }
});

test("a trailing slash on the chosen server is not passed on", () => {
  assert.equal(proxyConfigFor({ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }, DMP_CONFIG, "http://10.0.0.9:1933/").env.OPENVIKING_URL, "http://10.0.0.9:1933");
});

test("a token whose server changed gets its proxy restarted on that server; an unchanged one is left running", async () => {
  // A proxy reads its server once, at start. When the user points the accounts
  // at another server, the running proxies still talk to the old one and must
  // be replaced — but only those: restarting a proxy whose server did not
  // change would drop its tools from every conversation for nothing.
  const mounted = [];
  const disposals = [];
  const mcpClient = { name: "mcp-client" };
  const ctx = {
    plugin(definition, config) {
      mounted.push([config.serverName, config.env.OPENVIKING_URL]);
      return { dispose: async () => { disposals.push(config.serverName); } };
    },
  };
  const proxies = installProxies(ctx, DMP_CONFIG, mcpClient, () => "http://10.0.0.9:1933");
  const tokens = [
    { id: "t_b", token: "vk-b", account: "team-b", user: "shen" },
    { id: "t_c", token: "vk-c", account: "team-c", user: "shen" },
  ];
  await proxies.sync(tokens);
  assert.deepEqual(mounted, [["openviking_t_b", "http://10.0.0.9:1933"], ["openviking_t_c", "http://10.0.0.9:1933"]]);

  // the same server, the same tokens: nothing is restarted
  await proxies.sync(tokens);
  assert.equal(mounted.length, 2);

  // the user chooses another server: every proxy is replaced, on the new one
  await proxies.sync(tokens, "http://10.0.0.7:1933");
  assert.deepEqual(disposals, ["openviking_t_b", "openviking_t_c"]);
  assert.deepEqual(mounted.slice(2), [["openviking_t_b", "http://10.0.0.7:1933"], ["openviking_t_c", "http://10.0.0.7:1933"]]);
  assert.deepEqual(proxies.serverNames(), ["openviking_t_b", "openviking_t_c"]);

  await proxies.dispose();
  assert.equal(disposals.length, 4);
});

test("without a server given, proxies run on dmp's and are never restarted for the server's sake", async () => {
  const mounted = [];
  const disposals = [];
  const ctx = {
    plugin(definition, config) {
      mounted.push(config.env.OPENVIKING_URL);
      return { dispose: async () => { disposals.push(1); } };
    },
  };
  const proxies = installProxies(ctx, DMP_CONFIG, { name: "mcp-client" });
  const tokens = [{ id: "t_b", token: "vk-b", account: "team-b", user: "shen" }];
  await proxies.sync(tokens);
  await proxies.sync(tokens);
  assert.deepEqual(mounted, ["http://127.0.0.1:1933"]);
  assert.deepEqual(disposals, []);
  await proxies.dispose();
});
