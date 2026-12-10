import { test } from "node:test";
import assert from "node:assert/strict";
import { createRenderer, textOf } from "./test-react.js";
import { mountPlugin, primitivesFor, browserSession } from "./test-browser.js";
import { PROJECTION_KEY, COMMAND_NAME } from "./selection.js";

/**
 * Behaviour of the composer selector, rendered with the test React stand-in
 * against the gateway stand-in, so the token list arrives through the same
 * mounted host face the real browser half uses.
 *
 * The composer slot gives its components `sessionId` (part of DSH's session
 * standard props) but NOT the session service: that is reached through the
 * plugin's context. These tests pin both halves of that contract.
 */

const TOKENS = [{ id: "t_b", name: "工作", account: "team-b", user: "shen" }];
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** The default fake host: lists `tokens`, records commands in `commands`. */
function hostWith(tokens) {
  return {
    // a copy each time, as a real host answer is: a test that later pushes into
    // `tokens` must not be editing the component's own state through the same
    // array, which would make a stale selector look up to date
    list: async () => tokens.map((token) => ({ ...token })),
    probe: async () => ({ ok: false }),
    save: async (record) => record,
    rename: async () => ({}),
    remove: () => {},
  };
}

/**
 * Mount the plugin with a selector showing `tokens`, on a conversation the
 * host has already stated a choice for.
 *
 * The session is shaped as the real one is (see `browserSession`): a choice
 * reaches the selector only as a projection value.
 *
 * @param options - `tokens`, `projected` (the token id the host states, or ""
 *   for the default), `commandResult`.
 * @returns the rendered tree, the menu's props, the commands run, the session,
 *   and `open()`, which clicks the selector's trigger the way a user does.
 */
async function mountSelector(options = {}) {
  const renderer = createRenderer();
  const menu = { props: null };
  const commands = [];
  const live = browserSession({
    command: async (line) => { commands.push(line); return options.commandResult ?? { ok: true, matched: true }; },
  });
  if (options.projected !== undefined) {
    live.seed(PROJECTION_KEY, { currentValue: options.projected });
  }
  const session = live.session;
  const plugin = mountPlugin({
    host: hostWith(options.tokens ?? TOKENS),
    sessions: { binding: () => ({ session }) },
    React: renderer.React,
    Prm: primitivesFor(renderer, menu),
  });
  await plugin.ready();
  const view = renderer.mount(plugin.component("conversation.input.right"), { sessionId: "s-1" });
  await settle();
  /** The selector's trigger button, which opens the menu. */
  const trigger = () => findNode(renderer.tree(), (node) => node.type === "button" && String(node.props?.className ?? "").includes("ovsu-trigger"));
  return {
    tree: renderer.tree(), menu, commands, session,
    // re-render on demand, so a test can read the tree after an update
    view,
    /** Click the trigger: once opens the menu, again closes it. */
    open: () => { trigger()?.props.onClick(); return renderer.tree(); },
  };
}

/** The first node in the tree that satisfies `predicate`. */
function findNode(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) { const found = findNode(item, predicate); if (found) return found; }
    return null;
  }
  if (node.text === undefined && predicate(node)) return node;
  return findNode(node.children, predicate);
}

test("the selector stays hidden while no token is stored", async () => {
  const { tree } = await mountSelector({ tokens: [] });
  assert.equal(tree, null);
});

test("the selector lists the default account first, and the tokens through the mounted host face", async () => {
  const { tree, menu } = await mountSelector();
  assert.ok(tree, "the selector did not render");
  assert.equal(textOf(tree), "默认");
  assert.deepEqual(menu.props.items.map((item) => item.label), ["默认", "工作"]);
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b"]);
});

test("choosing a token runs /ov-su with that token in this conversation", async () => {
  const { menu, commands } = await mountSelector();
  menu.props.onSelect("t_b");
  await settle();
  assert.deepEqual(commands, ["/ov-su t_b"]);
});

test("switching back to the default account runs /ov-su with no argument", async () => {
  // the conversation is on another account, so choosing the default is a change
  const { menu, commands } = await mountSelector({ projected: "t_b" });
  menu.props.onSelect("");
  await settle();
  assert.deepEqual(commands, ["/ov-su "]);
});

test("choosing the account that is already current sends no command", async () => {
  const current = await mountSelector({ projected: "t_b" });
  current.menu.props.onSelect("t_b");
  await settle();
  assert.deepEqual(current.commands, []);
  const fallback = await mountSelector();
  fallback.menu.props.onSelect("");
  await settle();
  assert.deepEqual(fallback.commands, []);
});

test("a refused command leaves the previous choice standing", async () => {
  // The conversation is on t_b and the host refuses a switch to another
  // account. The trigger must not move: it shows only what the host states,
  // and the host stated nothing new.
  const { menu, commands, tree } = await mountSelector({ projected: "t_b", tokens: TOKENS.concat([{ id: "t_c", name: "C", account: "team-c", user: "yi" }]), commandResult: { ok: false, error: { code: "X", message: "refused" } } });
  assert.equal(textOf(tree), "工作");
  menu.props.onSelect("t_c");
  await settle();
  assert.deepEqual(commands, ["/ov-su t_c"]);
  // the host refused, so the trigger still shows the account the host states
  assert.equal(textOf(tree), "工作");
});

test("a token added after the selector is already on screen is offered the next time it is opened", async () => {
  // The composer's selector is mounted for as long as the conversation is.
  // A token added in Settings meanwhile must be in the menu the user opens
  // next, without leaving the conversation: on a real page it only showed up
  // after switching to another conversation and back, which remounts.
  const stored = [{ id: "t_b", name: "工作", account: "team-b", user: "shen" }];
  const { menu, open } = await mountSelector({ tokens: stored });
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b"]);

  // a token is added in Settings while this conversation stays open
  stored.push({ id: "t_new", name: "新加的", account: "team-new", user: "shen" });

  // the user opens the menu: what it offers is read now, not at mount time
  open();
  await settle();
  assert.ok(menu.props.open, "the menu did not open");
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b", "t_new"], "the menu still offers the list from when it was mounted");
  assert.deepEqual(menu.props.items.map((item) => item.label), ["默认", "工作", "新加的"]);
});

test("the menu never opens on a stale list: it waits for the fresh one", async () => {
  // Opening reads the list again. If that read is still on its way, the menu
  // must stay closed rather than open on the old list and change under the
  // user's pointer. It opens as soon as the fresh list has arrived.
  const stored = [{ id: "t_b", name: "工作", account: "team-b", user: "shen" }];
  let answerList;
  let listsAnswered = 0;
  const renderer = createRenderer();
  const menu = { props: null };
  const plugin = mountPlugin({
    host: {
      ...hostWith(stored),
      // the first answer is immediate; later ones wait until the test says so
      list: () => {
        const next = stored.map((token) => ({ ...token }));
        return listsAnswered++ === 0 ? Promise.resolve(next) : new Promise((resolve) => { answerList = () => resolve(next); });
      },
    },
    sessions: { binding: () => ({ session: browserSession().session }) },
    React: renderer.React,
    Prm: primitivesFor(renderer, menu),
  });
  await plugin.ready();
  const view = renderer.mount(plugin.component("conversation.input.right"), { sessionId: "s-1" });
  await settle();
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b"]);

  stored.push({ id: "t_new", name: "新加的", account: "team-new", user: "shen" });
  const trigger = () => findNode(renderer.tree(), (node) => node.type === "button" && String(node.props?.className ?? "").includes("ovsu-trigger"));
  trigger().props.onClick();
  // the read is on its way: the menu is not open yet, and still shows the old list
  assert.equal(menu.props.open, false, "the menu opened before the fresh list arrived");
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b"]);

  answerList();
  await settle();
  // the fresh list has arrived: now it opens, offering the new token
  assert.equal(menu.props.open, true, "the menu did not open once the fresh list arrived");
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_b", "t_new"]);
  void view;
});

test("a conversation the host states as cleared shows the default account", async () => {
  const { tree } = await mountSelector({ projected: "" });
  assert.equal(textOf(tree), "默认");
});

test("the token list is requested from the host, never assumed", async () => {
  // the host lists one token; the selector shows exactly that one
  const { menu } = await mountSelector({ tokens: [{ id: "t_only", name: "唯一", account: "a", user: "u" }] });
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_only"]);
});

// ---- the choice as the real browser Session carries it -----------------------
// These run the selector against a Session shaped as the real one is: no
// `events`, no `ownEvents()`, and the choice arriving as a projection value the
// host computes from the whole log. That is how the official pickers read a
// per-conversation choice (dsh-client-ui-permission-presets reads
// `projections.faceOf("permissions")`), and the only member a real page has.

/** Bring the selector up on a real-shaped Session; `seed` lands a projection value as a control frame does. */
async function mountLive(options = {}) {
  const renderer = createRenderer();
  const menu = { props: null };
  // every command the selector sends, as the real Session would run it
  const commands = [];
  const live = browserSession({ command: async (line) => { commands.push(line); return options.command ? options.command(line) : { ok: true, value: { matched: true } }; } });
  const plugin = mountPlugin({
    host: hostWith(options.tokens ?? TOKENS),
    sessions: { binding: () => ({ session: live.session }) },
    React: renderer.React,
    Prm: primitivesFor(renderer, menu),
  });
  await plugin.ready();
  const view = renderer.mount(plugin.component("conversation.input.right"), { sessionId: "s-1" });
  await settle();
  return { menu, view, live, commands, tree: () => renderer.tree() };
}

test("a choice the host projects from the conversation's log is what the trigger shows", async () => {
  // The browser half does not hold the host's log. A reopened conversation's
  // choice reaches it only as the host's projection, so that is what the
  // selector reads. Reading the log off the Session itself found nothing on a
  // real page, and every conversation showed the default account.
  const { tree, live } = await mountLive();
  assert.equal(textOf(tree()), "默认");
  live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  assert.equal(textOf(tree()), "工作", "a projected choice did not reach the trigger");
});

test("switching away and back lands the choice again, and the trigger follows", async () => {
  // The composer remounts when a conversation is switched to. The Session the
  // new selector finds already carries the projected choice, so it shows it at
  // once rather than the default.
  const first = await mountLive();
  first.live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  assert.equal(textOf(first.tree()), "工作");
  // back on this conversation: a fresh mount on the same resident Session
  const again = await mountLive();
  again.live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  assert.equal(textOf(again.tree()), "工作");
});

test("a choice made in this conversation shows once the host has projected it", async () => {
  // On a real page the command resolves before the control frame carrying the
  // projection lands. The trigger must not claim the choice ahead of the host,
  // and must follow once the host states it.
  const { menu, live, tree } = await mountLive();
  menu.props.onSelect("t_b");
  await settle();
  // the host has not said so yet: the trigger still shows what it last stated
  assert.equal(textOf(tree()), "默认");
  live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  assert.equal(textOf(tree()), "工作");
});

test("the menu's selected row is the projected choice", async () => {
  const { menu, live } = await mountLive();
  live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  assert.equal(menu.props.selectedId, "t_b");
});

test("the browser half subscribes to the key the host registers its projection under", () => {
  // The two halves are loaded separately and share no module, so the key is
  // written twice. Under two different names the host would publish a choice
  // nobody reads, every conversation would show the default account, and no
  // test that seeds the key it reads itself would notice.
  const renderer = createRenderer();
  const entry = mountPlugin({ host: hostWith(TOKENS), sessions: {}, React: renderer.React, Prm: primitivesFor(renderer) });
  assert.equal(entry.keyOfProjection, PROJECTION_KEY);
});

test("the browser half sends the choice as the command the host reads it back as", () => {
  // The command's name is what a conversation stores its choice under. Sent
  // under another name than the host reads, every choice would be logged but
  // never found: the dropdown would offer accounts and none would ever take.
  // The behaviour tests below send the real command and so catch a rename of
  // both halves at once; this one names the mismatch when only one moved.
  const renderer = createRenderer();
  const entry = mountPlugin({ host: hostWith(TOKENS), sessions: {}, React: renderer.React, Prm: primitivesFor(renderer) });
  assert.equal(entry.commandName, COMMAND_NAME);
});

// ---- what the dropdown and the card call an account -----------------------------

test("an unnamed token is shown by its identity, a named one by its name alone", async () => {
  // The user named a token to tell it apart at a glance, so the name stands
  // alone; a token without a name is known only by who it is.
  const tokens = [
    { id: "t_named", name: "家", account: "Home", user: "admin" },
    { id: "t_plain", name: "", account: "team-b", user: "shen" },
    { id: "t_nouser", name: "   ", account: "team-c", user: "" },
  ];
  const { menu } = await mountSelector({ tokens });
  assert.deepEqual(menu.props.items.map((item) => item.label), ["默认", "家", "team-b / shen", "team-c"]);
});

test("the trigger shows the chosen token's name alone", async () => {
  const { tree, live } = await mountLive({ tokens: [{ id: "t_home", name: "家", account: "Home", user: "admin" }] });
  live.seed(PROJECTION_KEY, { currentValue: "t_home" });
  assert.equal(textOf(tree()), "家");
});

test("a token the server would not name is not offered, even though it is stored", async () => {
  // After the user points the plugin at another server, a token issued
  // elsewhere is kept but names no account there. It must not be a choice: a
  // conversation switched to it would send a token the server refuses.
  const { menu, tree } = await mountSelector({ tokens: [
    { id: "t_home", name: "家", account: "Home", user: "admin" },
    { id: "t_old", name: "旧的", account: "", user: "", role: "" },
  ] });
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_home"]);
  assert.equal(textOf(tree), "默认");
});

test("when the chosen token can no longer be identified, the dropdown reads as the default account all round", async () => {
  // The conversation chose a token, and the user then pointed the plugin at a
  // server that does not know it. The host sends that conversation as the
  // DEFAULT account (a token that names no account is no choice). The dropdown
  // must say the same thing everywhere: the trigger, and the tick in the open
  // menu — not a trigger reading "默认" beside a menu with nothing ticked.
  const { tree, menu, live } = await mountLive({ tokens: [
    { id: "t_home", name: "家", account: "Home", user: "admin" },
    { id: "t_old", name: "旧的", account: "", user: "", role: "" },
  ] });
  live.seed(PROJECTION_KEY, { currentValue: "t_old" });
  assert.equal(textOf(tree()), "默认");
  assert.equal(menu.props.selectedId, "", "the menu still marks the token that names no account as selected");
  assert.deepEqual(menu.props.items.map((item) => item.id), ["", "t_home"]);
});

test("when the chosen token has been removed, the dropdown reads as the default account all round", async () => {
  const { tree, menu, live } = await mountLive();
  live.seed(PROJECTION_KEY, { currentValue: "t_gone" });
  assert.equal(textOf(tree()), "默认");
  assert.equal(menu.props.selectedId, "");
});

test("while the token list has not arrived, the trigger does not claim the conversation is on the default", async () => {
  // The host is already sending this conversation as the account it chose.
  // For the moment before the list lands, the trigger must not read "默认":
  // that is a different account, and it is the one the user would think they
  // are speaking as.
  const stored = [{ id: "t_b", name: "工作", account: "team-b", user: "shen" }];
  let answerList;
  const renderer = createRenderer();
  const menu = { props: null };
  const live = browserSession();
  live.seed(PROJECTION_KEY, { currentValue: "t_b" });
  const plugin = mountPlugin({
    host: { ...hostWith(stored), list: () => new Promise((resolve) => { answerList = () => resolve(stored.map((token) => ({ ...token }))); }) },
    sessions: { binding: () => ({ session: live.session }) },
    React: renderer.React,
    Prm: primitivesFor(renderer, menu),
  });
  await plugin.ready();
  renderer.mount(plugin.component("conversation.input.right"), { sessionId: "s-1" });
  await settle();
  // nothing is listed yet, and the conversation HAS chosen an account
  assert.ok(!textOf(renderer.tree()).includes("默认"), "the trigger claims the default account before it knows");
  answerList();
  await settle();
  assert.equal(textOf(renderer.tree()), "工作");
});

test("choosing the default while the conversation is on a token that names no account makes that choice explicit", async () => {
  // The trigger reads "默认", so the user believes this conversation is on
  // the default account. Choosing "默认" must record exactly that. Sending
  // nothing would leave the dead token in the conversation's log, and the
  // conversation would quietly switch back to it the moment the user points
  // the plugin at the server that issued it.
  const { menu, commands, live } = await mountLive({ tokens: [
    { id: "t_home", name: "家", account: "Home", user: "admin" },
    { id: "t_old", name: "旧的", account: "", user: "", role: "" },
  ] });
  live.seed(PROJECTION_KEY, { currentValue: "t_old" });
  menu.props.onSelect("");
  await settle();
  assert.deepEqual(commands, ["/ov-su "]);
});

test("choosing the default while already on it sends nothing", async () => {
  // A conversation that genuinely never chose is another matter: there is
  // nothing to clear, and a command would only add a line to its log.
  const { menu, commands } = await mountLive();
  menu.props.onSelect("");
  await settle();
  assert.deepEqual(commands, []);
});
