import { test } from "node:test";
import assert from "node:assert/strict";
import { installRouter } from "./router.js";

const TOKENS = {
  t_a: { token: "vk-b", account: "team-b", user: "shen" },
};

/**
 * A stand-in for dmp's runtime: the same surface dmp's listeners call, with
 * methods that record which object they ran on and which client they used.
 * The client is a class instance, as dmp's real client is.
 */
function fakeRuntime() {
  const calls = [];
  class FakeClient {
    constructor(config) {
      this.config = config;
      this.calls = calls;
    }
  }
  const client = (apiKey) => new FakeClient({ apiKey, baseUrl: "http://ov", account: "acct", user: "u" });
  const runtime = {
    calls,
    client: client("vk-a"),
    states: new Map(),
    config: { baseUrl: "http://ov", apiKey: "vk-a" },
    _apiKeyOf(session) {
      const state = this.states.get(session.id);
      return state ? state.apiKey : this.client.config.apiKey;
    },
    async initialize(agent) {
      this.states.set(agent.session.id, { apiKey: this.client.config.apiKey });
      calls.push(["initialize", agent.session.id, this === runtime ? "default" : "view", this.client.config.apiKey]);
    },
    async recallMessage(agent) {
      calls.push(["recallMessage", agent.session.id, this === runtime ? "default" : "view", this._apiKeyOf(agent.session)]);
      return "recall";
    },
    async capture(session) {
      this.states.set(session.id, { apiKey: this.client.config.apiKey });
      calls.push(["capture", session.id, this === runtime ? "default" : "view", this.client.config.apiKey]);
    },
    async maybeCommit(session) {
      calls.push(["maybeCommit", session.id, this === runtime ? "default" : "view", this._apiKeyOf(session)]);
    },
    async flush() {},
    async dispose(session) {
      this.states.delete(session.id);
    },
    async replayPendingQueue() {
      calls.push(["replayPendingQueue", this === runtime ? "default" : "view", this.client.config.apiKey]);
    },
  };
  return runtime;
}

const setup = (selection = {}) => {
  const runtime = fakeRuntime();
  const router = installRouter(runtime, {
    selectionOf: (session) => selection[session.id],
    tokensOf: (id) => TOKENS[id],
    log: () => {},
  });
  return { runtime, router, calls: runtime.calls };
};

test("a conversation on the default account runs on dmp's own object with dmp's client", async () => {
  const { runtime, calls } = setup();
  await runtime.capture({ id: "s-default", header: {} });
  await runtime.recallMessage({ session: { id: "s-default", header: {} }, options: {} });
  assert.deepEqual(calls, [
    ["capture", "s-default", "default", "vk-a"],
    ["recallMessage", "s-default", "default", "vk-a"],
  ]);
});

test("a conversation that chose another account runs on that account's view and client", async () => {
  const { runtime, calls } = setup({ "s-b": "t_a" });
  const session = { id: "s-b", header: {} };
  await runtime.initialize({ session, options: {} });
  await runtime.capture(session);
  await runtime.recallMessage({ session, options: {} });
  await runtime.maybeCommit(session);
  assert.deepEqual(calls, [
    ["initialize", "s-b", "view", "vk-b"],
    ["capture", "s-b", "view", "vk-b"],
    ["recallMessage", "s-b", "view", "vk-b"],
    ["maybeCommit", "s-b", "view", "vk-b"],
  ]);
});

test("interleaved conversations keep their own identity", async () => {
  const { runtime, calls } = setup({ "s-b": "t_a" });
  const a = { id: "s-a", header: {} };
  const b = { id: "s-b", header: {} };
  await runtime.capture(a);
  await runtime.capture(b);
  await Promise.all([runtime.capture(a), runtime.capture(b)]);
  assert.deepEqual(calls.map((call) => [call[1], call[3]]), [
    ["s-a", "vk-a"], ["s-b", "vk-b"], ["s-a", "vk-a"], ["s-b", "vk-b"],
  ]);
});

test("the two accounts keep separate session tables", async () => {
  const { runtime, router } = setup({ "s-b": "t_a" });
  const b = { id: "s-b", header: {} };
  await runtime.capture(b);
  await runtime.capture({ id: "s-a", header: {} });
  assert.equal(runtime.states.has("s-b"), false);
  assert.equal(router.viewFor(b).states.has("s-b"), true);
  assert.equal(router.viewFor(b).states.has("s-a"), false);
  assert.equal(runtime.states.has("s-a"), true);
});

test("the per-account view inherits dmp's methods and config but uses its own client", () => {
  const { runtime, router } = setup({ "s-b": "t_a" });
  const view = router.viewFor({ id: "s-b", header: {} });
  assert.notEqual(view, runtime);
  assert.equal(Object.getPrototypeOf(view), runtime);
  // the wrapper that dmp's listeners call is inherited, not copied
  assert.equal(view.capture, runtime.capture);
  assert.equal(view.replayPendingQueue, runtime.replayPendingQueue);
  assert.equal(view.client.config.apiKey, "vk-b");
  assert.equal(view.config.apiKey, "vk-b");
  assert.equal(view.config.account, "team-b");
  assert.equal(view.config.baseUrl, runtime.config.baseUrl);
  assert.equal(runtime.client.config.apiKey, "vk-a");
});

test("the second account gets a real client built with dmp's client constructor", () => {
  const runtime = fakeRuntime();
  class FakeClient {
    constructor(config) { this.config = config; }
  }
  runtime.client = new FakeClient({ apiKey: "vk-a", baseUrl: "http://ov", requestTimeoutMs: 15000 });
  const { router } = { router: installRouter(runtime, { selectionOf: () => "t_a", tokensOf: (id) => TOKENS[id], log: () => {} }) };
  const view = router.viewFor({ id: "s-x", header: {} });
  assert.ok(view.client instanceof FakeClient);
  assert.notEqual(view.client, runtime.client);
  assert.equal(view.client.config.apiKey, "vk-b");
  assert.equal(view.client.config.baseUrl, "http://ov");
  assert.equal(view.client.config.requestTimeoutMs, 15000);
});

test("a selection whose token no longer exists falls back to the default account", async () => {
  const { runtime, calls } = setup({ "s-gone": "t_removed" });
  await runtime.capture({ id: "s-gone", header: {} });
  assert.deepEqual(calls, [["capture", "s-gone", "default", "vk-a"]]);
});

test("uninstall restores dmp's own methods", async () => {
  const { runtime, router } = setup({ "s-b": "t_a" });
  const capture = runtime.capture;
  router.uninstall();
  assert.notEqual(runtime.capture, capture);
  await runtime.capture({ id: "s-b", header: {} });
  assert.equal(runtime.calls.at(-1)[2], "default");
});

test("release drops a conversation's state from the account views", async () => {
  const { runtime, router } = setup({ "s-b": "t_a" });
  const session = { id: "s-b", header: {} };
  await runtime.capture(session);
  router.release(session);
  assert.equal(router.viewFor(session).states.has("s-b"), false);
});

test("the pending-queue replay uses the client of the conversation an entry belongs to", async () => {
  const runtime = fakeRuntime();
  const entries = [
    { entry: { type: "addMessage", sessionId: "dsh-s-b", payload: {} } },
    { entry: { type: "addMessage", sessionId: "dsh-s-a", payload: {} } },
    { entry: { type: "commitSession", sessionId: "dsh-s-unknown", payload: {} } },
  ];
  const sent = [];
  const replay = async ({ viewForEntry }) => {
    for (const item of entries) {
      const target = viewForEntry(item.entry.sessionId);
      sent.push([item.entry.sessionId, target.client.config.apiKey]);
    }
  };
  const router = installRouter(runtime, {
    // the DSH session id behind "dsh-s-b" is "s-b"
    selectionOf: (session) => ({ "s-b": "t_a", "s-a": undefined })[session.id],
    tokensOf: (id) => TOKENS[id],
    replay,
    log: () => {},
  });
  await runtime.replayPendingQueue({ consumeRetries: false });
  router.uninstall();
  assert.deepEqual(sent, [["dsh-s-b", "vk-b"], ["dsh-s-a", "vk-a"], ["dsh-s-unknown", "vk-a"]]);
});

test("a second install takes over the resolution rules without wrapping the wrappers again", async () => {
  const runtime = fakeRuntime();
  const first = installRouter(runtime, { selectionOf: () => "t_a", tokensOf: (id) => TOKENS[id], log: () => {} });
  installRouter(runtime, { selectionOf: () => undefined, tokensOf: (id) => TOKENS[id], log: () => {} });
  // the newer rules decide, and dmp's methods are still wrapped only once
  await runtime.capture({ id: "s-b", header: {} });
  assert.deepEqual(runtime.calls.at(-1), ["capture", "s-b", "default", "vk-a"]);
  // one uninstall is enough to restore dmp, whichever handle is used
  first.uninstall();
  await runtime.capture({ id: "s-b", header: {} });
  assert.deepEqual(runtime.calls.at(-1), ["capture", "s-b", "default", "vk-a"]);
  assert.equal(Object.getPrototypeOf(runtime).capture, undefined);
});
