import { test } from "node:test";
import assert from "node:assert/strict";
import { createRenderer, findByClass, textOf } from "./test-react.js";
import { mountPlugin, primitivesFor } from "./test-browser.js";

/**
 * Behaviour of the settings section, rendered with the test React stand-in
 * against the gateway stand-in, so every call reaches the host through the
 * same mounted host face the real browser half uses.
 *
 * Every way a probe can fail must end up visible on the row, because a row
 * stuck on "checking" with no explanation is indistinguishable from a hang.
 */

/** The quiet period the entry waits after the last keystroke. */
const PROBE_WAIT_MS = 600;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A fake host: records calls and answers as the test directs.
 *
 * @param overrides - `list`, `probe` or `save` replacements.
 * @returns the host methods and the calls that reached them.
 */
function fakeHost({ list = async () => [], probe = async () => ({ ok: true, account: "Home", user: "admin", role: "admin" }), save = async (record) => ({ ...record, id: "t_1", tokenMask: "SG9***OQ" }) } = {}) {
  const calls = { probe: [], save: [] };
  return {
    list, rename: async () => ({}), remove: () => {},
    probe: (token) => { calls.probe.push(token); return probe(token); },
    save: (record) => { calls.save.push(record); return save(record); },
    calls,
  };
}

/** Every element in the tree that carries the given aria-label. */
function labelled(tree, label) {
  const found = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.props?.["aria-label"] === label) found.push(node);
    walk(node.children);
  })(tree);
  return found;
}

/** Click the button whose visible text is `text`. */
function clickButton(view, text) {
  const buttons = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === "button") buttons.push(node);
    walk(node.children);
  })(view.tree());
  const button = buttons.find((candidate) => textOf(candidate) === text);
  assert.ok(button, `no button reading "${text}" on the page; found: ${buttons.map(textOf).join(", ") || "(none)"}`);
  button.props.onClick();
}

/** Bring the section up, with the host face mounted. */
async function mountSection(host) {
  const renderer = createRenderer();
  const plugin = mountPlugin({ host, sessions: {}, React: renderer.React, Prm: primitivesFor(renderer) });
  await plugin.ready();
  renderer.mount(plugin.component("settings.section"), plugin.propsOf("settings.section"));
  await wait(0);
  return { renderer, tree: () => renderer.tree() };
}

/** Bring the section up with one empty row, ready for a token. */
async function sectionWithRow(host) {
  const view = await mountSection(host);
  clickButton(view, "添加 token");
  return view;
}

/** Type into the newest row's token box: the one a person would type into. */
function typeToken(view, value) {
  const boxes = labelled(view.tree(), "token");
  const input = boxes.at(-1);
  assert.ok(input, "no token box on the page; add a row first");
  input.props.onChange({ target: { value } });
}

/** The state of the last row: the one the user is working in. */
const states = (view) => {
  const found = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (String(node.props?.className ?? "").split(/\s+/).includes("ovsu-state")) found.push(textOf(node));
    walk(node.children);
  })(view.tree());
  return found;
};
const stateText = (view) => states(view).at(-1) ?? "";

test("an added row shows nothing until a token is typed, then checks it", async () => {
  const host = fakeHost();
  const view = await sectionWithRow(host);
  assert.equal(stateText(view), "", "an empty row must not claim a state");
  typeToken(view, "SG9tZQ.token.value");
  assert.equal(stateText(view), "校验中…");
  assert.deepEqual(host.calls.probe, [], "the probe must wait for the typing to settle");
});

test("a valid token is saved and the row shows the identity the server reported", async () => {
  const host = fakeHost();
  const view = await sectionWithRow(host);
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  assert.deepEqual(host.calls.probe, ["SG9tZQ.token.value"]);
  assert.deepEqual(host.calls.save, [{ name: "", token: "SG9tZQ.token.value", account: "Home", user: "admin", role: "admin" }]);
  assert.equal(stateText(view), "Home / admin");
});

test("after a token is saved the row stays saved and shows its identity", async () => {
  // The real host lists a token once it has been saved. The page must settle
  // on that: the row shows the identity it was verified for, and nothing that
  // happens afterwards on the page takes that away.
  const stored = new Map();
  let nextId = 0;
  const host = fakeHost({
    list: async () => [...stored.values()],
    save: async (record) => {
      const saved = { ...record, id: `t_${++nextId}`, tokenMask: "SG9***OQ" };
      stored.set(saved.id, saved);
      return saved;
    },
  });
  const view = await sectionWithRow(host);
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  assert.equal(stateText(view), "Home / admin");
  assert.equal(stored.size, 1, "the token was not saved");

  // the page keeps running afterwards; the row must not change
  for (const pause of [200, 1000, 2000]) {
    await wait(pause);
    assert.deepEqual(states(view), ["Home / admin"], `after ${pause}ms more the row reads differently`);
  }
  const boxes = labelled(view.tree(), "token").map((box) => box.props.value);
  assert.deepEqual(boxes, ["SG9***OQ"], "the saved row no longer shows its mask");
  assert.ok(!JSON.stringify(view.tree()).includes("SG9tZQ.token.value"), "the page carries the token text after saving");
});

test("a rejected token says so instead of staying on checking", async () => {
  const view = await sectionWithRow(fakeHost({ probe: async () => ({ ok: false, reason: "invalid" }), save: async () => { throw new Error("must not be saved"); } }));
  typeToken(view, "bad-token");
  await wait(PROBE_WAIT_MS + 80);
  assert.equal(stateText(view), "无效");
});

test("an unreachable server says so instead of staying on checking", async () => {
  const view = await sectionWithRow(fakeHost({ probe: async () => ({ ok: false, reason: "unreachable" }) }));
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  assert.equal(stateText(view), "无法连接");
});

test("a failing probe call is reported on the row, not swallowed", async () => {
  const view = await sectionWithRow(fakeHost({ probe: async () => { throw new Error("remote method not found: openvikingSu/probe"); } }));
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  const text = stateText(view);
  assert.notEqual(text, "校验中…", "the row is stuck on checking");
  assert.match(text, /probe/, "the row does not say what failed");
});

test("a probe that never answers does not stay silent forever", async () => {
  const view = await sectionWithRow(fakeHost({ probe: () => new Promise(() => {}) }));
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  assert.equal(stateText(view), "校验中…", "still checking right after the request");
  await wait(12000);
  assert.notEqual(stateText(view), "校验中…", "the row is still on checking long after the request");
});

test("a save that fails is reported on the row", async () => {
  const view = await sectionWithRow(fakeHost({ save: async () => { throw new Error("EACCES: permission denied, open tokens.json"); } }));
  typeToken(view, "SG9tZQ.token.value");
  await wait(PROBE_WAIT_MS + 80);
  const text = stateText(view);
  assert.match(text, /EACCES|permission|保存/, "the row does not say that saving failed");
});

test("tokens stored earlier are listed by their mask and identity, never by the token text", async () => {
  const view = await mountSection(fakeHost({ list: async () => [{ id: "t_1", name: "家庭", account: "Home", user: "admin", role: "admin", tokenMask: "SG9***OQ" }] }));
  assert.match(textOf(view.tree()), /Home \/ admin/);
  // the name is the value of the row's name box
  const nameBox = labelled(view.tree(), "名称")[0];
  assert.ok(nameBox, "the saved row has no name box");
  assert.equal(nameBox.props.value, "家庭");
  assert.equal(labelled(view.tree(), "token")[0].props.value, "SG9***OQ");
  assert.ok(!JSON.stringify(view.tree()).includes("SG9tZQ.token.value"), "the page carries the token text");
});

/** The page-level message: a sentence of its own, never a row to type into. */
const noticeText = (view) => textOf(findByClass(view.tree(), "ovsu-notice"));

test("a failure to list the stored tokens is shown, not replaced by an empty page", async () => {
  const view = await mountSection(fakeHost({ list: async () => { throw new Error("gateway: no active host connection"); } }));
  await wait(20);
  const text = noticeText(view);
  assert.match(text, /读取已保存的 token 失败/, "the page does not say that listing failed");
  assert.match(text, /no active host connection/);
  // a message is a message: it offers no box to type a token into
  assert.equal(labelled(view.tree(), "token").length, 0, "the failure message offers a token box");
});

test("a host face the gateway refuses is reported once, instead of an endless connecting", async () => {
  // the real gateway refuses a contribution whose method takes a name it keeps for itself
  const renderer = createRenderer();
  const plugin = mountPlugin({
    host: fakeHost(),
    sessions: {},
    React: renderer.React,
    Prm: primitivesFor(renderer),
    mount: async () => { throw new Error('client api: Remote method "openvikingSu/remove" conflicts with its namespace service'); },
  });
  await plugin.ready();
  await wait(1200);
  renderer.mount(plugin.component("settings.section"), plugin.propsOf("settings.section"));
  await wait(0);
  const text = noticeText({ tree: () => renderer.tree() });
  assert.match(text, /无法连接宿主端/, "the page does not say the mount failed");
  assert.match(text, /conflicts with its namespace service/);
  assert.ok(!text.includes("正在连接"), "the page is still claiming to connect");
});
test("renaming the second of two tokens leaves the first name alone", async () => {
  // Two tokens are added one after the other and both are saved. Renaming the
  // second must change only the second name box, and tell the host so.
  const renderer = createRenderer();
  // the real host gives every saved token its own id
  let nextId = 0;
  const stored = new Map();
  const renames = [];
  const host = fakeHost({
    list: async () => [...stored.values()],
    save: async (record) => {
      const id = `t_${++nextId}`;
      const saved = { ...record, id, tokenMask: "SG9***OQ" };
      stored.set(id, saved);
      return saved;
    },
  });
  const plugin = mountPlugin({ host, sessions: {}, React: renderer.React, Prm: primitivesFor(renderer) });
  await plugin.ready();
  const view = { tree: () => renderer.tree() };
  renderer.mount(plugin.component("settings.section"), plugin.propsOf("settings.section"));
  await wait(0);

  clickButton(view, "添加 token");
  typeToken(view, "SG9tZQ.first");
  await wait(plugin.timings.probeWaitMs + 80);
  clickButton(view, "添加 token");
  typeToken(view, "SG9tZQ.second");
  await wait(plugin.timings.probeWaitMs + 80);
  // both are saved, each under its own id
  assert.deepEqual([...stored.keys()], ["t_1", "t_2"]);
  assert.deepEqual(labelled(view.tree(), "token").map((box) => box.props.value), ["SG9***OQ", "SG9***OQ"]);

  // the host's rename answers with the renamed record, as the real one does
  host.rename = async (id, name) => {
    renames.push([id, name]);
    const renamed = { ...stored.get(id), name };
    stored.set(id, renamed);
    return renamed;
  };
  const nameBoxes = () => labelled(view.tree(), "名称");
  assert.equal(nameBoxes().length, 2, "two saved tokens should have two name boxes");
  assert.equal(nameBoxes()[0].props.disabled, false, "a saved token's name should be editable");
  nameBoxes()[1].props.onChange({ target: { value: "第二个" } });
  await wait(0);

  // the first name is untouched, and the rename went to the second token
  assert.deepEqual(nameBoxes().map((box) => box.props.value), ["", "第二个"]);
  assert.deepEqual(renames, [["t_2", "第二个"]]);
});
test("while the page is still connecting, a token can be added and typed without being wiped", async () => {
  // The connecting message used to be rendered as a row of its own, complete
  // with a token box. The user typed into that box, and every retry replaced
  // the message, clearing what they had typed and leaving no way to type again.
  //
  // The message is now a sentence of its own. So on a page that is still
  // connecting: one sentence, no box of its own, and a row the user adds keeps
  // what they type.
  const renderer = createRenderer();
  // the host never connects during this test
  const plugin = mountPlugin({ host: fakeHost(), sessions: {}, React: renderer.React, Prm: primitivesFor(renderer), mount: () => new Promise(() => {}) });
  const view = { tree: () => renderer.tree() };
  renderer.mount(plugin.component("settings.section"), plugin.propsOf("settings.section"));
  await wait(0);
  assert.match(noticeText(view), /正在连接宿主端/);
  // the message offers nothing to type into
  assert.equal(labelled(view.tree(), "token").length, 0, "the connecting message offers a token box");
  assert.equal(labelled(view.tree(), "名称").length, 0, "the connecting message offers a name box");

  clickButton(view, "添加 token");
  assert.equal(labelled(view.tree(), "token").length, 1, "adding a token did not give exactly one box");
  typeToken(view, "SG9tZQ.typing");
  assert.equal(labelled(view.tree(), "token")[0].props.value, "SG9tZQ.typing");

  // the page keeps looking for the host; none of that may touch the row
  await wait(plugin.timings.connectRetryMs * 3);
  assert.equal(labelled(view.tree(), "token").length, 1, "a retry added or removed a box");
  assert.equal(labelled(view.tree(), "token")[0].props.value, "SG9tZQ.typing", "a retry cleared what was typed");
  assert.match(noticeText(view), /正在连接宿主端/, "the page stopped saying it is connecting");
});
