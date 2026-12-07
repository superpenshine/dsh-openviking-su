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
