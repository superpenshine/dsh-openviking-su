import { test } from "node:test";
import assert from "node:assert/strict";
import { probeState, selectLabel, selectOptions } from "./labels.js";

test("probeState: an untouched row shows nothing", () => {
  assert.deepEqual(probeState({ token: "" }), { kind: "idle" });
});

test("probeState: a saved token shows the identity probed when it was saved", () => {
  assert.deepEqual(probeState({ token: "vk-a", account: "team-a", user: "shen" }), { kind: "valid", account: "team-a", user: "shen" });
});

test("probeState: a token typed but not probed yet is pending", () => {
  assert.deepEqual(probeState({ token: "vk-typed" }), { kind: "pending" });
  assert.deepEqual(probeState({ token: "vk-typed", account: "stale", probe: "running" }), { kind: "pending" });
});

test("probeState: the probe result wins over an identity saved earlier", () => {
  assert.deepEqual(probeState({ token: "vk-a", account: "team-a", user: "shen", probe: "invalid" }), { kind: "invalid" });
  assert.deepEqual(probeState({ token: "vk-a", account: "team-a", user: "shen", probe: "unreachable" }), { kind: "unreachable" });
});

test("probeState: an empty token is not reported as anything", () => {
  assert.deepEqual(probeState({ token: "   ", probe: "invalid" }), { kind: "idle" });
});

test("selectOptions: the default account always comes first", () => {
  const options = selectOptions([{ id: "t_b", name: "工作", account: "team-b", user: "shen" }]);
  assert.deepEqual(options.map((option) => option.id), [undefined, "t_b"]);
  assert.equal(options[0].label, "默认");
});

test("selectOptions: a named token shows its name, an unnamed one its account", () => {
  const [, named, unnamed] = selectOptions([
    { id: "t_b", name: "工作", account: "team-b", user: "shen" },
    { id: "t_c", name: "", account: "team-c", user: "shen" },
  ]);
  // a name stands alone: the user named it to tell it apart at a glance
  assert.equal(named.label, "工作");
  // an unnamed token shows its identity once, with no repeated account
  assert.equal(unnamed.label, "team-c / shen");
});

test("selectOptions: a token whose identity is missing is left out", () => {
  assert.deepEqual(selectOptions([{ id: "t_x", name: "x" }]), [{ id: undefined, label: "默认", account: "", user: "" }]);
});
test("the default entry reads just 默认, with no trailing separator", () => {
  const [fallback] = selectOptions([]);
  assert.equal(fallback.label, "默认");
});

test("a token without a user shows the account alone", () => {
  const [, token] = selectOptions([{ id: "t_b", name: "", account: "team-b", user: "" }]);
  assert.equal(token.label, "team-b");
});
test("probeState: a failed probe step is reported with its message", () => {
  assert.deepEqual(probeState({ token: "vk-a", probe: "error", error: "remote method not found" }), { kind: "error", error: "remote method not found" });
  // an error without a message still reads as an error, never as "checking"
  assert.deepEqual(probeState({ token: "vk-a", probe: "error" }), { kind: "error", error: "未知错误" });
  // a stale error must not survive a new token
  assert.deepEqual(probeState({ token: "vk-a", probe: "running", error: "old" }), { kind: "pending" });
});
test("probeState: a notice row shows its message even though it has no token", () => {
  // the page-level notices (connecting, listing failed) are rows without a token
  const notice = { notice: true, token: "", probe: "error", error: "正在连接宿主端…" };
  assert.deepEqual(probeState(notice), { kind: "error", error: "正在连接宿主端…" });
  // an ordinary empty row is still silent
  assert.deepEqual(probeState({ token: "", probe: "error", error: "x" }), { kind: "idle" });
});

// ---- a token the server in use does not know -----------------------------------
// After the user points the plugin at another server, a token issued elsewhere
// is kept (its text is still the user's) but names no account there.

test("probeState: a saved token with no identity is unidentifiable, not pending", () => {
  // It must not read as "checking": nothing is checking it, and it will not
  // resolve until the user moves the plugin back to its server.
  assert.deepEqual(probeState({ token: "SG9***OQ", saved: true, account: "", user: "", role: "" }), { kind: "unidentified" });
});

test("probeState: a token typed but not yet probed is still pending, not unidentifiable", () => {
  // The token text was just typed: it has no identity YET, and that is a
  // different thing from having none.
  assert.deepEqual(probeState({ token: "vk-typed", probe: "running", account: "" }), { kind: "pending" });
});

// ---- what the dropdown and the card call an account -----------------------------

test("selectLabel: a named token is shown by its name alone", () => {
  // The user named it to tell it apart at a glance; the identity is in Settings.
  assert.equal(selectLabel({ id: "t_1", name: "家", account: "Home", user: "admin" }), "家");
  // a name of only whitespace is no name
  assert.equal(selectLabel({ id: "t_1", name: "  ", account: "Home", user: "admin" }), "Home / admin");
  // without a user the identity is the account alone
  assert.equal(selectLabel({ id: "t_1", name: "", account: "team-b", user: "" }), "team-b");
});
