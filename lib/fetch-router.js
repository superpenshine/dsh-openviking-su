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
 *   `sessionOf(sessionId)`, `dmpBaseUrl`, `targetBaseUrl`, `log`.
 * @param options.dmpBaseUrl - where dmp SENDS: the server it is configured
 *   for. It is what tells a dmp request apart from any other, and it does not
 *   change when the user chooses another server for the accounts.
 * @param options.targetBaseUrl - where a conversation that chose an account has
 *   its request SENT INSTEAD. The server its token was verified on; when it is
 *   dmp's own, or absent, the request keeps its address and only its identity
 *   is replaced.
 * @returns handles to inspect and uninstall.
 */
export function installFetchRouter(host, options) {
  const scope = new AsyncLocalStorage();
  const state = { ...options };

  /**
   * The stored token a conversation chose, or undefined.
   *
   * A token that names no account is as good as none. That is what a token
   * becomes when the user points the plugin at a server that does not know
   * it: the conversation's log still holds the choice, but sending that
   * token's text to that server would only be refused. The conversation goes
   * on as the default account until the user chooses one that is good there.
   *
   * @param sessionId - the conversation's id as dmp passes it.
   */
  const tokenFor = (sessionId) => {
    const { selectionOf, tokensOf, sessionOf } = state;
    const session = sessionOf?.(sessionId);
    if (!session) return undefined;
    const id = selectionOf(session);
    if (id === undefined) return undefined;
    const token = tokensOf(id);
    return token && token.account ? token : undefined;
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
  const strip = (value) => String(value ?? "").replace(/\/+$/, "");
  const dmpBaseUrl = () => strip(state.dmpBaseUrl);
  /** The server a chosen account's requests are sent to instead: dmp's unless the user chose one. */
  const targetBaseUrl = () => strip(state.targetBaseUrl) || dmpBaseUrl();

  /**
   * The request as it is sent for a chosen account: the same path and query,
   * on the server the account belongs to.
   *
   * dmp always addresses ITS OWN server. The account's token was verified on
   * another one, so it is the address that has to change: re-labelling the
   * request alone would send a foreign token to dmp's server, which answers
   * 401. Only the origin is replaced; the path and query are dmp's own.
   *
   * @param input - the request as dmp made it.
   * @returns the same request on the chosen server.
   */
  const redirected = (input) => {
    const base = dmpBaseUrl();
    const full = typeof input === "string" ? input : input?.url ?? "";
    return `${targetBaseUrl()}${full.slice(base.length)}`;
  };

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
      input = redirected(input);
    }
    return originalFetch.call(this, input, init);
  };
  globalThis.fetch = routedFetch;

  return {
    /** The token the current async context is sending as, if any. */
    current: () => scope.getStore() ?? undefined,
    /** @returns the OpenViking server whose session requests are routed. */
    serverUrl: () => dmpBaseUrl(),
    /** @returns the server a chosen account's requests are sent to. */
    targetUrl: () => targetBaseUrl(),
    /** @returns whether the request would have its identity replaced. */
    wouldRoute: (url) => isDmpRequest(url),
    /** @returns the request as it is sent for a chosen account. */
    redirected,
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
