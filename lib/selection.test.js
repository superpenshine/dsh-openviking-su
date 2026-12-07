import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCommandArgs, readSelection } from "./selection.js";

const run = (name, args, seq) => ({ type: "command/run", seq, data: { commandId: `cmd-${seq}`, name, args, source: { kind: "user" } } });

test("the last /ov-su command in the log wins", () => {
  const session = { events: [run("ov-su", "t_1", 1), run("ov-su", "t_2", 2)] };
  assert.equal(readSelection(session, "ov-su"), "t_2");
});

test("a session without the command has no selection", () => {
  const session = { events: [run("permission", "read-only", 1), { type: "user/message", seq: 2, data: {} }] };
  assert.equal(readSelection(session, "ov-su"), undefined);
  assert.equal(readSelection({ events: [] }, "ov-su"), undefined);
});

test("other commands are ignored even when their name contains the command name", () => {
  const session = { events: [run("ov-su-list", "t_1", 1), run("xov-su", "t_1", 2)] };
  assert.equal(readSelection(session, "ov-su"), undefined);
});

test("ownEvents is preferred over the raw event list when the session offers it", () => {
  const session = {
    events: [run("ov-su", "t_old", 1)],
    ownEvents: () => [run("ov-su", "t_new", 2)],
  };
  assert.equal(readSelection(session, "ov-su"), "t_new");
});

test("the command argument is trimmed and an empty argument clears the selection", () => {
  const session = { events: [run("ov-su", "  t_9 \n", 1)] };
  assert.equal(readSelection(session, "ov-su"), "t_9");
  assert.equal(readSelection({ events: [run("ov-su", "   ", 1)] }, "ov-su"), undefined);
});

test("normalizeCommandArgs keeps inner whitespace and drops the outer whitespace", () => {
  assert.equal(normalizeCommandArgs("  a b  "), "a b");
  assert.equal(normalizeCommandArgs(undefined), "");
});
