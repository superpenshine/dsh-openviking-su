import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDirFor } from "./test-helpers.js";
import { createTokenStore } from "./store.js";

const newFile = (t) => join(tempDirFor(t, "ovsu-store-"), "tokens.json");

test("a missing file loads as an empty list", (t) => {
  const store = createTokenStore(newFile(t));
  assert.deepEqual(store.all(), []);
});

test("an upserted record is read back by a fresh store", (t) => {
  const file = newFile(t);
  createTokenStore(file).upsert({ id: "t_1", name: "工作", token: "vk-a", account: "team-a", user: "shen" });
  const store = createTokenStore(file);
  assert.deepEqual(store.get("t_1"), { id: "t_1", name: "工作", token: "vk-a", account: "team-a", user: "shen" });
  assert.equal(store.all().length, 1);
});

test("upserting the same id replaces the record and keeps its position", (t) => {
  const store = createTokenStore(newFile(t));
  store.upsert({ id: "t_1", name: "a", token: "vk-a" });
  store.upsert({ id: "t_2", name: "b", token: "vk-b" });
  store.upsert({ id: "t_1", name: "a2", token: "vk-a2" });
  assert.deepEqual(store.all().map((record) => [record.id, record.name]), [["t_1", "a2"], ["t_2", "b"]]);
});

test("a removed record is not read back", (t) => {
  const file = newFile(t);
  const store = createTokenStore(file);
  store.upsert({ id: "t_1", name: "a", token: "vk-a" });
  store.remove("t_1");
  assert.deepEqual(createTokenStore(file).all(), []);
  store.remove("t_1"); // removing twice is harmless
});

test("a corrupted file is moved aside and the store starts empty", (t) => {
  const file = newFile(t);
  writeFileSync(file, "{ not json");
  const store = createTokenStore(file);
  assert.deepEqual(store.all(), []);
  const backups = readdirSync(join(file, "..")).filter((name) => name.includes(".bak-"));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(join(file, ".."), backups[0]), "utf8"), "{ not json");
});

test("save writes through a temporary file and leaves no leftovers", (t) => {
  const dir = tempDirFor(t, "ovsu-store-");
  const file = join(dir, "tokens.json");
  createTokenStore(file).upsert({ id: "t_1", name: "a", token: "vk-a" });
  assert.deepEqual(readdirSync(dir), ["tokens.json"]);
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(written.version, 2, "the file format version; raise it when a field is added, and keep the reader able to read the version before");
  assert.equal(written.baseUrl, null, "a file that never had an address follows dmp");
});

// ---- the OpenViking server the tokens were verified against -------------------
// A token is only good for the server that issued it, so the address the
// tokens belong to is stored with them. A user may point the plugin at another
// server from Settings; that choice has to survive a restart.

test("the server address is stored with the tokens and read back by a fresh store", (t) => {
  const file = newFile(t);
  createTokenStore(file).setBaseUrl("http://10.0.0.7:1933");
  assert.equal(createTokenStore(file).baseUrl(), "http://10.0.0.7:1933");
});

test("with no address chosen the store follows dmp: a new file, and a missing one", (t) => {
  // null means "wherever dsh is configured to talk to"; it is not the same as
  // an address, because dmp's may change and this one follows it.
  const store = createTokenStore(newFile(t));
  assert.equal(store.baseUrl(), null);
  store.upsert({ id: "t_1", name: "a", token: "vk-a" });
  assert.equal(createTokenStore(newFile(t)).baseUrl(), null);
});

test("a file written before addresses were stored is upgraded in place, following dmp", (t) => {
  // Every installation has a version-1 file already. Its tokens must come
  // through untouched, and the address is "follow dmp" until the user says
  // otherwise.
  const file = newFile(t);
  writeFileSync(file, JSON.stringify({ version: 1, tokens: [{ id: "t_1", name: "a", token: "vk-a", account: "team-a", user: "shen", role: "user" }] }));
  const store = createTokenStore(file);
  assert.equal(store.baseUrl(), null);
  assert.deepEqual(store.get("t_1"), { id: "t_1", name: "a", token: "vk-a", account: "team-a", user: "shen", role: "user" });
  // and the next write brings the file up to the current format
  store.setBaseUrl("http://10.0.0.7:1933");
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(written.version, 2);
  assert.equal(written.baseUrl, "http://10.0.0.7:1933");
  assert.equal(written.tokens.length, 1);
});

test("setting the address back to following dmp is stored too", (t) => {
  const file = newFile(t);
  const store = createTokenStore(file);
  store.setBaseUrl("http://10.0.0.7:1933");
  store.setBaseUrl(null);
  assert.equal(createTokenStore(file).baseUrl(), null);
});

test("a token edit keeps the address, and an address change keeps the tokens", (t) => {
  // Both live in one file, written whole. Neither edit may lose the other.
  const file = newFile(t);
  const store = createTokenStore(file);
  store.setBaseUrl("http://10.0.0.7:1933");
  store.upsert({ id: "t_1", name: "a", token: "vk-a" });
  assert.equal(store.baseUrl(), "http://10.0.0.7:1933");
  store.setBaseUrl("http://10.0.0.9:1933");
  assert.deepEqual(store.all().map((record) => record.id), ["t_1"]);
});

test("an address is trimmed and stored without a trailing slash", (t) => {
  // The address is compared against request URLs and handed to a proxy; one
  // spelling of it keeps those comparisons honest.
  const file = newFile(t);
  createTokenStore(file).setBaseUrl("  http://10.0.0.7:1933/  ");
  assert.equal(createTokenStore(file).baseUrl(), "http://10.0.0.7:1933");
});

test("an address that is only whitespace follows dmp rather than being stored as blank", (t) => {
  const file = newFile(t);
  createTokenStore(file).setBaseUrl("   ");
  assert.equal(createTokenStore(file).baseUrl(), null);
});

test("every record of a file with an address keeps its identity fields", (t) => {
  // The re-identification that follows an address change writes records whose
  // account and user are empty. They must round-trip as empty, not vanish.
  const file = newFile(t);
  const store = createTokenStore(file);
  store.upsert({ id: "t_1", name: "a", token: "vk-a", account: "", user: "", role: "" });
  assert.deepEqual(createTokenStore(file).get("t_1"), { id: "t_1", name: "a", token: "vk-a", account: "", user: "", role: "" });
});
