import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDirFor } from "./test-helpers.js";
import { createRemoteService } from "./remote.js";
import { createTokenStore } from "./store.js";

const newService = (t, probe = async () => ({ ok: true, account: "team-a", user: "shen", role: "user" })) =>
  createRemoteService({
    store: createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json")),
    probe,
    baseUrl: "http://127.0.0.1:1933",
    log: () => {},
  });

test("list never exposes a full token", async (t) => {
  const service = newService(t);
  await service.save({ name: "工作", token: "vk-secret-value-123456", account: "team-a", user: "shen", role: "user" });
  const text = JSON.stringify(await service.list());
  assert.ok(!text.includes("vk-secret-value-123456"));
  const [item] = await service.list();
  assert.equal(item.name, "工作");
  assert.equal(item.account, "team-a");
  assert.equal(item.user, "shen");
  // the mask keeps the first three and the last two characters
  assert.match(item.tokenMask, /^vk-\*+56$/);
  assert.match(item.id, /^t_[a-z0-9]+$/);
});

test("save rejects a record whose token was never verified", async (t) => {
  const service = newService(t);
  await assert.rejects(service.save({ name: "x", token: "vk-a" }), /verified/i);
  assert.deepEqual(await service.list(), []);
});

test("save keeps the full record in the store and assigns a stable id", async (t) => {
  const service = newService(t);
  const saved = await service.save({ name: "工作", token: "vk-a", account: "team-a", user: "shen", role: "user" });
  // `save` hands back the public view; the full record comes from `get`.
  const renamed = await service.save({ ...service.get(saved.id), name: "公司" });
  assert.equal(renamed.id, saved.id);
  assert.deepEqual(service.get(saved.id), { id: saved.id, name: "公司", token: "vk-a", account: "team-a", user: "shen", role: "user" });
});

test("save keeps the record id when the token text changes but drops the stale identity", async (t) => {
  const service = newService(t);
  const first = await service.save({ name: "a", token: "vk-a", account: "team-a", user: "shen", role: "user" });
  await assert.rejects(
    service.save({ id: first.id, name: "a", token: "vk-changed", account: "team-a", user: "shen", role: "user" }),
    /changed/i,
  );
  assert.equal(service.get(first.id).token, "vk-a");
});

test("remove is harmless for an unknown id", async (t) => {
  const service = newService(t);
  service.remove("t_missing");
  assert.deepEqual(await service.list(), []);
});

test("probe passes the result through without the token", async (t) => {
  const calls = [];
  const service = newService(t, async ({ baseUrl, token }) => {
    calls.push([baseUrl, token]);
    return { ok: false, reason: "unreachable" };
  });
  assert.deepEqual(await service.probe("vk-a"), { ok: false, reason: "unreachable" });
  assert.deepEqual(calls, [["http://127.0.0.1:1933", "vk-a"]]);
  assert.ok(!JSON.stringify(await service.list()).includes("vk-a"));
});

test("probe rejects an empty token without calling the server", async (t) => {
  let called = 0;
  const service = newService(t, async () => {
    called += 1;
    return { ok: true };
  });
  assert.deepEqual(await service.probe("   "), { ok: false, reason: "invalid" });
  assert.equal(called, 0);
});
test("rename changes only the name and needs no token text", async (t) => {
  const service = newService(t);
  const saved = await service.save({ name: "工作", token: "vk-a", account: "team-a", user: "shen", role: "user" });
  const renamed = await service.rename(saved.id, "公司");
  assert.equal(renamed.name, "公司");
  assert.deepEqual(service.get(saved.id), { id: saved.id, name: "公司", token: "vk-a", account: "team-a", user: "shen", role: "user" });
});

test("rename of an unknown id is rejected", async (t) => {
  const service = newService(t);
  await assert.rejects(service.rename("t_missing", "x"), /unknown/i);
});

// ---- which server a token is verified against ---------------------------------
// The probe has to reach the same OpenViking server the conversations' memory
// goes to, and that one is wherever dmp is configured to talk to (its
// ovcli.conf). A probe hard-wired to one address showed "无法连接" for every
// token on a machine whose server lives elsewhere, while the memory itself
// worked.

test("a token is verified against the server dmp is configured for", async (t) => {
  const calls = [];
  const service = createRemoteService({
    store: createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json")),
    probe: async ({ baseUrl, token }) => { calls.push([baseUrl, token]); return { ok: true, account: "Home", user: "admin" }; },
    // the address is answered when it is asked for, as dmp's config arrives some time after the plugin starts
    baseUrl: async () => "http://10.0.0.7:1933/",
    log: () => {},
  });
  const result = await service.probe("vk-a");
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [["http://10.0.0.7:1933/", "vk-a"]]);
});

test("the server is asked for at each probe, so one found late is still used", async (t) => {
  // dmp's config loads asynchronously. A probe made before it has arrived must
  // not pin the plugin to the fallback address for good.
  let dmpBaseUrl;
  const ready = new Promise((resolve) => { dmpBaseUrl = resolve; });
  const calls = [];
  const service = createRemoteService({
    store: createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json")),
    probe: async ({ baseUrl }) => { calls.push(baseUrl); return { ok: true, account: "a", user: "u" }; },
    baseUrl: () => ready,
    log: () => {},
  });
  const early = service.probe("vk-a");
  dmpBaseUrl("http://10.0.0.7:1933");
  await early;
  assert.deepEqual(calls, ["http://10.0.0.7:1933"]);
});

// ---- choosing the server from Settings ----------------------------------------
// A token is only good for the server that issued it. The user may point the
// plugin at another server; every stored token is then asked who it is on
// THAT server, and the ones that answer no longer belong anywhere are kept
// (the text is still the user's) but carry no identity, so nothing offers
// them as an account.

/**
 * A service whose server is chosen, as Settings chooses it.
 *
 * The address a token is probed against is read from the store, as the plugin
 * reads it: the user's choice once they have made one, and null (follow dmp)
 * before that.
 *
 * @returns `{ service }`, plus `listed`: the calls the probe received.
 */
const choosingService = (t, probe, chosen = { baseUrl: null }) => {
  const store = createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json"));
  if (chosen.baseUrl !== null) store.setBaseUrl(chosen.baseUrl);
  const service = createRemoteService({
    store,
    probe,
    baseUrl: () => store.baseUrl(),
    log: () => {},
  });
  return { service, store };
};

test("the server in use is reported, and it is null while the user has chosen none", async (t) => {
  // with no choice, the address in effect is whoever answers the probe's question: here nobody, so null
  const { service } = choosingService(t);
  assert.deepEqual(await service.getServer(), { baseUrl: null, effective: null });
  await service.setServer("http://10.0.0.7:1933");
  assert.deepEqual(await service.getServer(), { baseUrl: "http://10.0.0.7:1933", effective: "http://10.0.0.7:1933" });
});

test("choosing a server stores it, and every stored token is asked who it is on that server", async (t) => {
  const asked = [];
  const { service } = choosingService(t, async ({ baseUrl, token }) => {
    asked.push([baseUrl, token]);
    return token === "vk-home" ? { ok: true, account: "Home", user: "admin", role: "admin" } : { ok: false, reason: "invalid", status: 401 };
  });
  await service.save({ name: "家", token: "vk-home", account: "Old", user: "whoever", role: "" });
  await service.save({ name: "", token: "vk-other", account: "Other", user: "x", role: "" });
  const answer = await service.setServer("http://10.0.0.7:1933");
  // the new server's answer replaced the identity that was stored before
  const home = (await service.list()).find((token) => token.name === "家");
  assert.deepEqual([home.account, home.user, home.role], ["Home", "admin", "admin"]);
  // asked once per stored token, all against the chosen server
  assert.deepEqual(asked.map(([baseUrl]) => baseUrl), ["http://10.0.0.7:1933", "http://10.0.0.7:1933"]);
});

test("a token the new server does not know keeps its text and loses its identity, so it is offered as no account", async (t) => {
  const { service } = choosingService(t, async ({ token }) => (token === "vk-home"
    ? { ok: true, account: "Home", user: "admin", role: "admin" }
    : { ok: false, reason: "invalid", status: 401 }));
  const other = await service.save({ name: "", token: "vk-other", account: "Other", user: "x", role: "" });
  const answer = await service.setServer("http://10.0.0.7:1933");
  const after = (await service.list()).find((token) => token.id === other.id);
  assert.deepEqual([after.account, after.user, after.role], ["", "", ""], "a token the server refused still carries an identity");
  // the text is still there: the user may point the plugin back at the server that issued it
  assert.equal(service.get(other.id).token, "vk-other");
  // and the answer says which token could not be identified, and why
  assert.deepEqual(answer.unidentified, [{ id: other.id, name: "", reason: "invalid" }]);
});

test("setting the same server again changes nothing about the stored identities", async (t) => {
  // Confirming the address that is already in use must not blank out tokens
  // that were identified earlier and are still good.
  const { service } = choosingService(t, async () => ({ ok: true, account: "Home", user: "admin", role: "admin" }), { baseUrl: "http://10.0.0.7:1933" });
  await service.save({ name: "", token: "vk-a", account: "Home", user: "admin", role: "admin" });
  const answer = await service.setServer("http://10.0.0.7:1933/");
  assert.deepEqual(answer.unidentified, []);
  assert.deepEqual((await service.list()).map((token) => token.account), ["Home"]);
});

test("a name is saved with the token, and one of only whitespace is saved as none", async (t) => {
  const { service } = choosingService(t);
  const named = await service.save({ name: " 家 ", token: "vk-a", account: "Home", user: "admin", role: "" });
  assert.equal(named.name, "家");
  const blank = await service.save({ name: "   ", token: "vk-b", account: "Home", user: "admin", role: "" });
  assert.equal(blank.name, "");
});

test("choosing a server rewrites the tokens in ONE write, never a mix of old and new identities", async (t) => {
  // The address is stored first, then every token is asked. If the tokens
  // were then written back one by one, anyone reading the file between two
  // writes would see the NEW address beside tokens that still carry the
  // identity the OLD server reported — and offer them as accounts there.
  const writes = [];
  const store = createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json"));
  // record every write, and what the file holds at that moment
  const watched = Object.create(store);
  for (const method of ["save", "upsert", "replaceAll", "remove", "setBaseUrl"]) {
    watched[method] = (...args) => { const answer = store[method](...args); writes.push({ method, state: { baseUrl: store.baseUrl(), tokens: store.all().map((record) => record.account) } }); return answer; };
  }
  const service = createRemoteService({ store: watched, probe: async () => ({ ok: true, account: "New", user: "u", role: "" }), baseUrl: () => watched.baseUrl(), log: () => {} });
  await service.save({ name: "a", token: "vk-a", account: "Old-A", user: "x", role: "" });
  await service.save({ name: "b", token: "vk-b", account: "Old-B", user: "x", role: "" });
  writes.length = 0;
  await service.setServer("http://10.0.0.9:1933");
  const tokenWrites = writes.filter((write) => write.method !== "setBaseUrl");
  assert.equal(tokenWrites.length, 1, "the tokens were written in more than one go: " + JSON.stringify(tokenWrites));
  // and that one write left every token with the identity the new server reported
  assert.deepEqual(tokenWrites[0].state, { baseUrl: "http://10.0.0.9:1933", tokens: ["New", "New"] });
});

test("choosing a server tells the plugin that its tokens changed, and only after the server", async (t) => {
  // Re-identifying changes every account's identity, and each account's proxy
  // is started with that identity on a server. So the proxies must be brought
  // in step once the server is known — in that order, or they are started
  // again on the old server.
  const told = [];
  const store = createTokenStore(join(tempDirFor(t, "ovsu-remote-"), "tokens.json"));
  const service = createRemoteService({
    store,
    probe: async () => ({ ok: true, account: "Home", user: "admin", role: "" }),
    baseUrl: () => store.baseUrl(),
    onServerChosen: async () => { told.push("server"); },
    onTokensChanged: async () => { told.push("tokens"); },
    log: () => {},
  });
  await service.save({ name: "", token: "vk-a", account: "Old", user: "x", role: "" });
  assert.deepEqual(told, ["tokens"], "saving a token did not tell the plugin");
  told.length = 0;
  await service.setServer("http://10.0.0.9:1933");
  assert.deepEqual(told, ["server", "tokens"], "choosing a server must tell the server first, then the tokens");
  told.length = 0;
  service.remove((await service.list())[0].id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(told, ["tokens"], "removing a token did not tell the plugin");
});
