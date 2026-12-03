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
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 1);
});
