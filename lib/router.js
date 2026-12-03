/**
 * Route dsh-memory-plugin's work to the account each conversation chose.
 *
 * dmp keeps ONE HTTP client for the whole process, so every conversation sends
 * the same token. dmp's listeners never touch that client directly: they call
 * methods on a runtime object that dmp publishes as the `openvikingMemory`
 * service. This module replaces those methods on that object. Each wrapper
 * looks up the conversation's choice and either lets dmp's own method run on
 * dmp's own object (the default account) or runs the same method on a "view"
 * of the runtime that belongs to another account.
 *
 * A view inherits every method from dmp's runtime and overrides only the
 * pieces that carry identity: the HTTP client, the session table and the
 * config. dmp's unmodified code therefore does all the work for the other
 * account, and concurrent conversations cannot affect one another because no
 * shared object is ever swapped.
 */

/** Runtime methods dmp's listeners call, and therefore the ones to route. */
const ROUTED_METHODS = [
  "initialize",
  "profileMessage",
  "recallMessage",
  "capture",
  "maybeCommit",
  "flush",
  "dispose",
];

/**
 * @typedef {object} RouterOptions
 * @property {(session: { id: string }) => string | undefined} selectionOf
 *   Token id the conversation currently chose, if any.
 * @property {(id: string) => { token: string, account?: string, user?: string } | undefined} tokensOf
 *   Credentials of a token id.
 * @property {(options: object) => Promise<void>} [replay]
 *   Account-aware replacement for dmp's pending-queue replay.
 * @property {(message: string) => void} [log]
 */

/** Property through which an installed router recognises itself on a runtime. */
const INSTALLED = Symbol.for("dsh-openviking-su.router");

/**
 * Install the per-conversation routing on a dmp runtime.
 *
 * Installing again on the same runtime does not wrap the wrappers: the first
 * install keeps owning dmp's original methods and only takes over the new
 * resolution rules, so one uninstall always restores dmp completely.
 *
 * @param runtime - the object published as the `openvikingMemory` service.
 * @param {RouterOptions} options - how to resolve choices and credentials.
 * @returns handles to uninstall the routing and to inspect the views.
 */
export function installRouter(runtime, options) {
  const existing = runtime[INSTALLED];
  if (existing !== undefined) {
    existing.options = options;
    return existing.handles;
  }

  const state = { options };
  const views = new Map();

  /**
   * The runtime object a conversation's call should run on.
   *
   * @param session - the DSH session, or an agent carrying one.
   * @returns dmp's runtime for the default account, otherwise an account view.
   */
  const targetFor = (session) => {
    const { selectionOf, tokensOf } = state.options;
    const id = session ? selectionOf(session) : undefined;
    const credentials = id === undefined ? undefined : tokensOf(id);
    return credentials === undefined ? runtime : viewFor(credentials);
  };

  /**
   * The view of the runtime that speaks as one account. Created once per
   * token and reused by every conversation that chooses it.
   *
   * @param credentials - the token and its probed identity.
   * @returns the view.
   */
  const viewFor = (credentials) => {
    let view = views.get(credentials.token);
    if (view === undefined) {
      const Client = runtime.client?.constructor;
      // A plain object has Object as its constructor, which would silently
      // produce an unusable client instead of one that speaks for the account.
      if (typeof Client !== "function" || Client === Object) {
        throw new Error("openvikingMemory.client is not a class instance; cannot build a client for another account");
      }
      const config = {
        ...runtime.config,
        apiKey: credentials.token,
        account: credentials.account ?? "",
        user: credentials.user ?? "",
      };
      view = Object.create(runtime);
      Object.assign(view, {
        client: new Client({ ...runtime.client.config, ...config }),
        states: new Map(),
        config,
      });
      views.set(credentials.token, view);
    }
    return view;
  };

  const originals = {};
  for (const name of ROUTED_METHODS) {
    if (typeof runtime[name] !== "function") {
      state.options.log?.(`router: runtime has no ${name}(), leaving it alone`);
      continue;
    }
    const original = runtime[name];
    originals[name] = original;
    runtime[name] = function routed(first, ...rest) {
      const session = first?.session ?? first;
      return original.call(targetFor(session), first, ...rest);
    };
  }

  if (typeof runtime.replayPendingQueue === "function") {
    const originalReplay = runtime.replayPendingQueue;
    originals.replayPendingQueue = originalReplay;
    runtime.replayPendingQueue = function replayPendingQueue(replayOptions) {
      // Every replay path funnels through here, whichever object it is called
      // on, so the account of an entry is decided once per entry. Without a
      // replacement the entries are replayed exactly as dmp would.
      const { replay, log: replayLog } = state.options;
      if (typeof replay !== "function") return originalReplay.call(this, replayOptions);
      return replay({
        options: replayOptions,
        defaultView: runtime,
        viewForEntry: (sessionId) => {
          const dshSessionId = String(sessionId ?? "").replace(/^dsh-/, "");
          return targetFor({ id: dshSessionId });
        },
        original: originalReplay,
        log: replayLog ?? log,
      });
    };
  }

  const handles = {
    /** @returns the view that speaks as the given conversation's account. */
    viewFor(session) {
      return targetFor(session);
    },

    /**
     * Forget a conversation. Called when it ends or switches accounts, so the
     * account views do not keep its state.
     *
     * @param session - the DSH session.
     */
    release(session) {
      for (const view of views.values()) view.states.delete(session.id);
    },

    /** Put dmp's own methods back. */
    uninstall() {
      for (const [name, original] of Object.entries(originals)) runtime[name] = original;
      views.clear();
      if (runtime[INSTALLED]?.handles === handles) delete runtime[INSTALLED];
    },
  };

  Object.defineProperty(runtime, INSTALLED, { value: state, configurable: true });
  state.handles = handles;
  return handles;
}
