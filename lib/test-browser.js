import { readFileSync } from "node:fs";
import { createRenderer } from "./test-react.js";

/**
 * Load the browser entry the way DSH's module loader does and mount it against
 * a stand-in for the gateway, so a test can reach the host face through the
 * same path the real browser half uses.
 *
 * The real gateway's browser side does two things this reproduces:
 *   - `remote.$mount(contribution)` installs one namespace service per
 *     contribution, reachable as the service `remote.<namespace>`;
 *   - each of its methods forwards the named parameters to the host.
 */

/** Where the browser entry lives. */
const ENTRY = new URL("./client.js", import.meta.url);

/**
 * Build the browser entry's module.
 *
 * @param React - the React the components will use.
 * @param Prm - stand-ins for the primitives the entry requires.
 * @returns the entry's exports.
 */
export function loadEntry(React, Prm) {
  const source = readFileSync(ENTRY, "utf8");
  let registered;
  const window = { __ModuleLoader__: { load(definition) { registered = definition; } } };
  const document = { createElement: () => ({ dataset: {} }), head: { appendChild() {}, removeChild() {} } };
  new Function("window", "document", "require", source)(window, document, (name) => (name === "react" ? React : Prm));
  return registered.factory((name) => (name === "react" ? React : Prm));
}

/**
 * Names a namespace service keeps for itself. The real gateway refuses to
 * mount a contribution whose method takes one of these (see
 * `RemoteNamespaceService` in dsh-api-gateway's browser bundle).
 */
const NAMESPACE_RESERVED = new Set([
  "ctx", "empty", "invokeRemote", "namespace", // fields
  "assertMethodAvailable", "has", "install", "installDirect", "installScoped", "remove", // prototype methods
]);

/**
 * The gateway's own `$mount`, as a function a test can call late or wrap.
 *
 * Two things every installed method does the way the real gateway does
 * (dsh-api-gateway client.browser.js):
 *
 *  - `prepareInvocation`: the arguments are taken BY POSITION, in the order
 *    the descriptor lists its parameters, and each is sent under that
 *    parameter's wire name. A single object argument is one value, not a set
 *    of named ones.
 *  - `invoke`: it never throws, and answers `{ ok: true, value }` with the
 *    host's result or `{ ok: false, error }` for a failure.
 *
 * A stand-in that differed on either point let the plugin call the host the
 * wrong way, and the tests stayed green while nothing worked on a real page.
 *
 * @param namespaces - the table of mounted namespaces to install into.
 * @param record - wraps a host method so calls are recorded.
 * @returns the `$mount` implementation.
 */
function gatewayMount(namespaces, record) {
  return async (contribution) => {
    const methods = {};
    for (const descriptor of contribution.descriptors) {
      if (NAMESPACE_RESERVED.has(descriptor.method)) {
        throw new Error(`client api: Remote method "${descriptor.namespace}/${descriptor.method}" conflicts with its namespace service`);
      }
      const method = record(descriptor.method);
      methods[descriptor.method] = async (...values) => {
        const expected = descriptor.parameters.length;
        if (values.length !== expected) {
          // prepareInvocation's own contract error
          return { ok: false, error: { code: "gateway/internal", message: `client api: ${descriptor.namespace}/${descriptor.method} expected ${expected} argument(s), got ${values.length}`, data: {} } };
        }
        // positional, as prepareInvocation builds `args`: wire name -> value
        const args = Object.create(null);
        descriptor.parameters.forEach((parameter, index) => { if (values[index] !== undefined) args[parameter.wire] = values[index]; });
        const forwarded = descriptor.parameters.map((parameter) => args[parameter.wire]);
        try {
          return { ok: true, value: await method(...forwarded) };
        } catch (error) {
          // the gateway rebuilds the host's failure; its `message` is what a page can show
          return { ok: false, error: { code: error?.code ?? "gateway/internal", message: String(error?.message ?? error), data: {} } };
        }
      };
    }
    namespaces.set(contribution.package, methods);
  };
}

/**
 * A `$mount` the test holds back until it says so.
 *
 * This keeps a test off the clock: the host stays "not connected" for as long
 * as the test wants, and connects at a moment the test chooses.
 *
 * @param mount - the `$mount` to hold back.
 * @returns the holding `$mount`, with `release()` to let the next call through.
 */
function heldMount(mount) {
  let released = false;
  const held = async (contribution) => {
    while (!released) await new Promise((resolve) => setTimeout(resolve, 10));
    return mount(contribution);
  };
  held.release = () => { released = true; };
  return held;
}

/**
 * A context for the entry, standing in for the plugin's Cordis context.
 *
 * @param options - `host` is the host half's methods; `sessions` is the
 *   session service; `mount` replaces the gateway's `$mount`, for a test of a
 *   refused contribution; `mountDelay` holds the standard mount back for that
 *   many milliseconds; `holdMount` keeps it back until `releaseMount()` is
 *   called, for a test that must not depend on timing.
 * @param React - the React the components will use.
 * @param Prm - stand-ins for the primitives.
 * @returns the context, the registered slot components, what reached the host,
 *   the entry's timings, and `releaseMount()` when `holdMount` was set.
 */
export function mountPlugin({ host, sessions, mount, mountDelay = 0, holdMount = false, React, Prm }) {
  const namespaces = new Map();
  const sections = [];
  const calls = [];
  // the published deleteToken forwards to the host's own remove
  const record = (method) => (...args) => { calls.push([method, ...args]); return host[method === "deleteToken" ? "remove" : method](...args); };
  const standardMount = gatewayMount(namespaces, record);
  const delayedMount = async (contribution) => {
    await new Promise((resolve) => setTimeout(resolve, mountDelay));
    return standardMount(contribution);
  };
  const held = holdMount ? heldMount(delayedMount) : null;
  const ctx = {
    slots: {
      inject: (slot, register) => register(),
      register: (meta, component) => { sections.push({ ...meta, slot: meta.name, component }); return () => {}; },
    },
    // the gateway's browser side
    remote: { $mount: mount ?? (held ?? delayedMount) },
    // a mounted namespace is the service named "remote.<namespace>"
    get: (name) => (name.startsWith("remote.") ? namespaces.get(name.slice("remote.".length)) : undefined),
    sessions,
    locale: { register: () => () => {}, bind: () => (key) => key },
    effect: (run) => run(),
    inject: (deps, callback) => callback(ctx),
  };
  const entry = loadEntry(React, Prm);
  entry.apply(ctx);
  /** The entry's own timings, so a test waits in terms of them rather than guessing. */
  const timings = entry.__helpers.timings;
  /** Wait for the host face to be mounted. */
  const ready = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** The props the slot system hands a component. */
  const propsOf = (slot) => {
    const section = sections.find((entry) => entry.slot === slot);
    return section?.inject ? section.inject() : {};
  };
  return {
    ctx, sections, calls, timings, ready, propsOf,
    component: (slot) => sections.find((entry) => entry.slot === slot)?.component,
    /** The key of the session projection the browser half subscribes to. */
    keyOfProjection: entry.__helpers.projectionKey,
    /** The command the browser half sends a choice as. */
    commandName: entry.__helpers.commandName,
    /** Let a held host connect; only present when `holdMount` was set. */
    releaseMount: held ? () => held.release() : undefined,
    /**
     * Take the host face away and bring it back, as a reconnect does.
     *
     * A component that is waiting for the face picks it up on its next look,
     * so whatever it does when the face returns runs again.
     */
    remountHostFace: async () => {
      namespaces.clear();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await (mount ?? standardMount)(entry.__contribution);
    },
  };
}

/**
 * A browser-side Session shaped as the real one is (dsh-api-session-controller's
 * `Session`), for a test of a composer component.
 *
 * What a real Session offers a component is what is listed here, and nothing
 * else. In particular it holds NO `events` array and NO `ownEvents()`: the log
 * lives in its private `eventSource`, as `{ event, type }` entries, and a
 * per-conversation value reaches a component only as a projection. A stand-in
 * that also answered `events` let the account selector read a choice off a
 * member the real page does not have: the suite was green, and every
 * conversation showed the default account.
 *
 * `projections` is a plain store with the two members a component uses
 * (`faceOf(key)` returning `{ getSnapshot, subscribe }`), as
 * ProjectionValueStore has. A face is created once per key and is the same
 * object on every read — "identity-stable per key", as the real store's
 * contract says and as a React subscription relies on.
 *
 * @param options - `command`, the Session's `command(line)`.
 * @returns the session, plus `seed(key, value)` to land a projection value
 *   the way a control frame does, and `log(event)` to append to the window.
 */
export function browserSession({ command = async () => ({ ok: true, value: { matched: true } }) } = {}) {
  const faces = new Map();
  const listeners = new Set();
  const window = [];
  let revision = 0;
  const changed = () => listeners.forEach((listener) => listener());
  return {
    session: {
      sessionId: "s-1",
      command,
      projections: {
        faceOf(key) {
          if (!faces.has(key)) {
            const subscribers = new Set();
            // the face is built once, and its functions with it
            const face = {
              value: undefined,
              subscribers,
              getSnapshot: () => face.value,
              subscribe: (listener) => { subscribers.add(listener); return () => subscribers.delete(listener); },
            };
            faces.set(key, face);
          }
          return faces.get(key);
        },
      },
      eventSource: {
        getSnapshot: () => ({ entries: window, hasMore: false, revision }),
        subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      },
      subscribe: (listener) => listeners.add(listener),
      getSnapshot: () => ({ sessionId: "s-1", openState: "open", blank: false }),
    },
    /** Land a projection value, as the control stream does, and tell the face's subscribers. */
    seed(key, value) {
      const face = this.session.projections.faceOf(key);
      face.value = value;
      face.subscribers.forEach((listener) => listener());
    },
    /** Append one event to the window, as a live journal frame does. */
    log(event) {
      window.push({ event: { seq: window.length, ...event }, type: "durable" });
      revision += 1;
      changed();
    },
  };
}

/**
 * The primitives the entry requires, as renderable stand-ins.
 *
 * `Menu` is a plain element that keeps its props for the test and shows only
 * its anchor; `Button` renders the text it wraps, as DSH's does.
 *
 * @param renderer - the test renderer, whose createElement the stand-ins use.
 * @param menu - an object the Menu's latest props are written to.
 * @returns the primitives.
 */
export function primitivesFor(renderer, menu = { props: null }) {
  return {
    Menu: (props) => { menu.props = props; return props.anchor; },
    Button: ({ children, onClick }) => renderer.React.createElement("button", { onClick }, children),
    IconChevronDownOutlineRegular: () => null,
  };
}
