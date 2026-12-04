/**
 * Send each conversation's OpenViking traffic as the account it chose.
 *
 * For dsh-memory-plugin 1.0 and later.
 *
 * dmp 1.0 no longer publishes a runtime object a plugin could take over: every
 * event is one call to `runStage(host, event, payload, { cfg })`, where `cfg`
 * — the only place the identity lives — is resolved inside dmp's own closure,
 * and a fresh HTTP client is built from it for each event.
 *
 * Two things are still reachable, and they are enough:
 *
 *  - `host`, the object dmp's host.mjs exports. `runStage` calls
 *    `host.read(event, payload)` at the top of every event, with the
 *    conversation's id in the payload.
 *  - `fetch`, the global every request finally goes through. dmp builds its
 *    headers from `cfg` and then spreads `init.headers` over them.
 *
 * So: the wrapped `read` notes which account the conversation chose, in an
 * AsyncLocalStorage bound to the current async context — the very context the
 * rest of that runStage runs in — and the wrapped `fetch` sends that account's
 * identity instead of dmp's. It is set on EVERY read, `null` when the
 * conversation chose nothing, so a conversation can never inherit the account
 * of one that ran before it.
 *
 * What still goes as dmp: the MCP tools (one proxy per account, a separate
 * path), and the replay of writes queued while the server was down — that
 * runs in dmp's drainer, outside any conversation's context.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Header dmp puts the key in, and the two it puts the identity in. */
const IDENTITY_HEADERS = ["Authorization", "X-OpenViking-Account", "X-OpenViking-User"];

/** Every OpenViking API route lives under this prefix of the server's URL. */
const API_PREFIX = "/api/v1/";

/**
 * Install the routing.
 *
 * @param host - dmp's host object (the default export of its host.mjs).
 * @param options - `selectionOf(session)`, `tokensOf(id)`,
 *   `sessionOf(sessionId)`, `dmpBaseUrl`, `log`.
 * @returns handles to inspect and uninstall.
 */
export function installFetchRouter(host, options) {
  const scope = new AsyncLocalStorage();
  const state = { ...options };

  /**
   * The stored token a conversation chose, or undefined.
   *
   * @param sessionId - the conversation's id as dmp passes it.
   */
  const tokenFor = (sessionId) => {
    const { selectionOf, tokensOf, sessionOf } = state;
    const session = sessionOf?.(sessionId);
    if (!session) return undefined;
    const id = selectionOf(session);
    return id === undefined ? undefined : tokensOf(id);
  };

  const originalRead = host.read;
  // named as variables, not as function expressions: `uninstall` has to compare
  // against them, and a named function expression's name is only visible inside
  // its own body
  const routedRead = function (event, payload, extra) {
    const token = tokenFor(payload?.session_id);
    scope.enterWith(token ?? null);
    return originalRead.call(this, event, payload, extra);
  };
  host.read = routedRead;

  const originalFetch = globalThis.fetch;
  const dmpBaseUrl = () => String(state.dmpBaseUrl ?? "").replace(/\/+$/, "");

  /**
   * Whether a request is one of dmp's to the OpenViking server: same origin
   * as dmp's base URL, and under its API. Anything else — another plugin,
   * another host — is left exactly as it is.
   *
   * The whole API, not only the session routes. dmp writes a conversation's
   * messages under /api/v1/sessions/…, but it RECALLS under /api/v1/search,
   * /api/v1/content and /api/v1/fs; matching the writes alone left every
   * conversation reading the default account's memory while filing its own
   * messages under the account it chose.
   */
  const isDmpRequest = (url) => {
    const base = dmpBaseUrl();
    if (!base) return false;
    const full = typeof url === "string" ? url : url?.url ?? "";
    return full.startsWith(base) && full.slice(base.length).startsWith(API_PREFIX);
  };

  const routedFetch = async function (input, init = {}) {
    const token = scope.getStore();
    if (token && isDmpRequest(input)) {
      const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set("Authorization", `Bearer ${token.token}`);
      if (token.account) headers.set("X-OpenViking-Account", token.account);
      if (token.user) headers.set("X-OpenViking-User", token.user);
      init = { ...init, headers };
    }
    return originalFetch.call(this, input, init);
  };
  globalThis.fetch = routedFetch;

  return {
    /** The token the current async context is sending as, if any. */
    current: () => scope.getStore() ?? undefined,
    /** @returns the OpenViking server whose session requests are routed. */
    serverUrl: () => dmpBaseUrl(),
    /** @returns whether the request would have its identity replaced. */
    wouldRoute: (url) => isDmpRequest(url),
    /** Re-point at a new token list or session lookup without re-wrapping. */
    update(next) { Object.assign(state, next); },
    /** Put dmp's `read` and the global `fetch` back. */
    uninstall() {
      if (host.read === routedRead) host.read = originalRead;
      if (globalThis.fetch === routedFetch) globalThis.fetch = originalFetch;
    },
  };
}

/** Header names replaced on a routed request; exported for the tests. */
export { IDENTITY_HEADERS };
