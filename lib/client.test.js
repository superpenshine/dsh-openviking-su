import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { probeState, selectOptions, selectLabel } from "./labels.js";
import { debounce } from "./debounce.js";

/**
 * The browser entry cannot import the ES modules next to it (DSH's module
 * loader hands it `require` only), so it carries its own copy of a few pure
 * helpers. This loads that copy the way the browser does and checks that it
 * behaves exactly like the tested modules.
 */
function browserHelpers() {
  const source = readFileSync(new URL("./client.js", import.meta.url), "utf8");
  let registered;
  const window = {
    __ModuleLoader__: {
      load(definition) { registered = definition; },
    },
  };
  const document = { createElement: () => ({ dataset: {} }), head: { appendChild() {} } };
  const require = (name) => {
    if (name === "react") return { createElement() {} };
    if (name === "@deepseek-ai/dsh-client-ui-primitives") return {};
    throw new Error(`unexpected require: ${name}`);
  };
  // eslint-disable-next-line no-new-func
  new Function("window", "document", "require", source)(window, document, require);
  return registered;
}

test("the browser entry registers itself with DSH's module loader", () => {
  const definition = browserHelpers();
  assert.equal(definition.id, "dsh-openviking-su");
  assert.equal(typeof definition.factory, "function");
});

test("the browser entry loads with only React and the primitives, and injects DSH services", () => {
  const definition = browserHelpers();
  const exports = definition.factory((name) => (name === "react" ? {} : {}));
  assert.equal(typeof exports.apply, "function");
  // every injected name is a service DSH itself provides; nothing is imported
  for (const service of ["slots", "locale", "remote", "sessions"]) {
    assert.ok(exports.inject.includes(service), `missing injected service ${service}`);
  }
  assert.deepEqual([...exports.inject].sort(), [...new Set(exports.inject)].sort(), "a service is injected twice");
});

test("the browser copy of the helpers matches the tested modules", () => {
  const { __helpers: copy } = browserHelpers().factory((name) => (name === "react" ? {} : {}));
  const rows = [
    { token: "" },
    { token: "vk-a", account: "team-a", user: "shen" },
    { token: "vk-typed" },
    { token: "vk-a", account: "team-a", user: "shen", probe: "invalid" },
    { token: "vk-a", probe: "unreachable" },
    { token: "  ", probe: "invalid" },
    { token: "vk-a", probe: "valid", account: "x", user: "y" },
    { token: "vk-a", account: "old", user: "o", probe: "running" },
    { token: "vk-a", probe: "error", error: "something failed" },
    { token: "vk-a", probe: "error" },
    { token: "vk-a", probe: "running", error: "stale" },
  ];
  for (const row of rows) assert.deepEqual(copy.probeState(row), probeState(row));

  const tokens = [
    { id: "t_b", name: "工作", account: "team-b", user: "shen" },
    { id: "t_c", name: "", account: "team-c", user: "shen" },
    { id: "t_x", name: "x" },
  ];
  assert.deepEqual(copy.selectOptions(tokens), selectOptions(tokens));
  assert.deepEqual(copy.selectOptions([]), selectOptions([]));
  assert.equal(copy.selectLabel(tokens[0]), selectLabel(tokens[0]));
});

test("the browser copy of debounce fires once per burst and honours cancel", async () => {
  const { __helpers: copy } = browserHelpers().factory((name) => (name === "react" ? {} : {}));
  let runs = 0;
  const debounced = copy.debounce(() => { runs += 1; }, 20);
  debounced();
  debounced();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(runs, 1);
  debounced();
  debounced.cancel();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(runs, 1);
});
test("apply registers the settings section with a menu label, and the composer selector", () => {
  const definition = browserHelpers();
  const React = {
    createElement: () => null,
    useState: () => [null, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn,
  };
  const Prm = { Menu: () => null, Button: () => null, IconChevronDownOutlineRegular: () => null };
  const exports = definition.factory((name) => (name === "react" ? React : Prm));
  const sections = [];
  const slots = {
    inject: (slot, register) => register(),
    register: (meta, component) => { sections.push({ ...meta, slot: meta.name, component }); return () => {}; },
  };
  const ctx = {
    slots,
    remote: {},
    locale: { register: (ns, dict) => ({ ns, dict }), bind: (ns) => (key) => `zh:${key}` },
    effect: (run) => run(),
    // this test has no remote service to mount on, so injected callbacks never run
    inject: () => () => {},
  };
  exports.apply(ctx);

  const section = sections.find((entry) => entry.slot === "settings.section");
  assert.ok(section, "the settings section was not registered");
  assert.equal(typeof section.label, "function", "the settings section has no menu label");
  assert.equal(section.label(), "zh:settings.nav");
  assert.equal(typeof section.locale, "string");

  const composer = sections.find((entry) => entry.slot === "conversation.input.right");
  assert.ok(composer, "the composer selector was not registered");
});
