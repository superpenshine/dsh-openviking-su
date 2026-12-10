import { randomBytes } from "node:crypto";

/**
 * Token management as the browser half sees it.
 *
 * Every method here is reachable from the browser, so none of them ever
 * returns a full token: the list carries a mask, and the probe result carries
 * only the identity the server reported.
 *
 * @param options - the token store, the probe function, and the server base URL.
 * @param options.baseUrl - the address in use, or a function answering it
 *   (possibly a promise of it): null means "wherever dmp is configured to talk
 *   to". A function is asked each time, because dmp's configuration arrives
 *   some time after this plugin starts, and the user's choice may change.
 * @param options.onServerChosen - told when the user chooses a server, with
 *   the address as stored (null to follow dmp). What the plugin routes
 *   depends on it, so it cannot wait for the next probe to notice.
 * @param options.onTokensChanged - told after any change to the stored
 *   tokens: one saved, one removed, one renamed, or every one re-identified.
 *   Each account's proxy stands for as long as its token is stored and named,
 *   so the two have to move together.
 * @returns the service methods.
 */
export function createRemoteService({ store, probe, baseUrl, onServerChosen = () => {}, onTokensChanged = () => {}, log = () => {} }) {
  const publicView = (record) => ({
    id: record.id,
    name: record.name ?? "",
    account: record.account ?? "",
    user: record.user ?? "",
    role: record.role ?? "",
    tokenMask: maskToken(record.token),
  });
  /** The server to verify a token against, as it is right now. */
  const serverOf = () => (typeof baseUrl === "function" ? baseUrl() : baseUrl);

  return {
    /** @returns every stored token, without the token text. */
    async list() {
      return store.all().map(publicView);
    },

    /** @returns one full record, for the host side only. */
    get(id) {
      return store.get(id);
    },

    /**
     * The server tokens are verified against.
     *
     * @returns `{ baseUrl, effective }`: the user's choice (null while they
     *   have made none and the plugin follows dmp), and the address actually
     *   in use — so the page can show dmp's address as the starting point
     *   without asking the user to type it.
     */
    async getServer() {
      return { baseUrl: store.baseUrl(), effective: await serverOf() };
    },

    /**
     * Choose the server the stored tokens belong to, and ask that server who
     * each of them is.
     *
     * A token is only good for the server that issued it. One the new server
     * does not know — it was issued elsewhere — keeps its text (the user may
     * point the plugin back at the server that issued it) but carries no
     * identity from now on, so nothing offers it as an account.
     *
     * The tokens are asked in parallel and written back together, in one
     * write: a reader between two writes would otherwise see the new address
     * beside half old identities.
     *
     * @param next - the address to adopt; null follows dmp again.
     * @returns `{ baseUrl, tokens, unidentified }`: what is now in use, every
     *   token as the browser sees it, and the ones the server would not name.
     */
    async setServer(next) {
      const baseUrl = store.setBaseUrl(next);
      const tokens = store.all();
      const identified = await Promise.all(tokens.map(async (record) => {
        if (typeof record.token !== "string" || record.token.trim() === "") return { record, result: { ok: false, reason: "invalid" } };
        const result = await probe({ baseUrl: await serverOf(), token: record.token });
        log(`probe ${result.ok ? `ok account=${result.account}` : result.reason}`);
        return { record, result };
      }));
      const written = identified.map(({ record, result }) => (result.ok
        ? { ...record, account: result.account ?? "", user: result.user ?? "", role: result.role ?? "" }
        : { ...record, account: "", user: "", role: "" }));
      store.replaceAll(written);
      await onServerChosen(baseUrl);
      await onTokensChanged();
      return {
        baseUrl,
        tokens: written.map(publicView),
        unidentified: identified
          .filter(({ result }) => !result.ok)
          .map(({ record, result }) => ({ id: record.id, name: record.name ?? "", reason: result.reason ?? "invalid" })),
      };
    },

    /**
     * Ask the server which account a token belongs to.
     *
     * @param token - the token to check.
     * @returns the identity, or why the check failed.
     */
    async probe(token) {
      if (typeof token !== "string" || token.trim() === "") return { ok: false, reason: "invalid" };
      const result = await probe({ baseUrl: await serverOf(), token });
      log(`probe ${result.ok ? `ok account=${result.account}` : result.reason}`);
      return result;
    },

    /**
     * Store a record. A token may only be stored together with the identity the
     * server reported for it, and that identity must be re-probed whenever the
     * token text changes, so a changed token on an existing record is refused.
     *
     * @param record - name, token, and the probed account / user / role.
     * @returns the stored record as the browser sees it.
     */
    async save(record) {
      const token = typeof record.token === "string" ? record.token.trim() : "";
      if (token === "") throw new Error("token is required");
      if (typeof record.account !== "string" || record.account === "" || typeof record.user !== "string") {
        throw new Error("token must be verified against the server before it is saved");
      }
      const id = record.id ?? `t_${randomBytes(4).toString("hex")}`;
      const existing = store.get(id);
      if (existing && existing.token !== token) {
        throw new Error("the token text changed; remove this entry and add the new token again");
      }
      const stored = {
        id,
        name: typeof record.name === "string" ? record.name.trim() : "",
        token,
        account: record.account,
        user: record.user,
        role: typeof record.role === "string" ? record.role : "",
      };
      store.upsert(stored);
      await onTokensChanged();
      return publicView(stored);
    },

    /**
     * Change a record's name. The browser never holds the token text, so a
     * rename is the one edit it can make to a stored record by itself.
     *
     * @param id - record id.
     * @param name - the new name.
     * @returns the stored record as the browser sees it.
     */
    async rename(id, name) {
      const existing = store.get(String(id));
      if (existing === undefined) throw new Error(`unknown OpenViking token "${id}"`);
      const stored = { ...existing, name: typeof name === "string" ? name.trim() : "" };
      store.upsert(stored);
      return publicView(stored);
    },

    /**
     * Remove a record. Removing an unknown id does nothing.
     *
     * @param id - record id.
     */
    remove(id) {
      store.remove(String(id));
      return Promise.resolve(onTokensChanged());
    },
  };
}

/**
 * Keep the token's prefix and last characters so the user can tell entries
 * apart without the list ever carrying the secret.
 *
 * @param token - the token to mask.
 * @returns the masked token.
 */
function maskToken(token) {
  const text = String(token ?? "");
  if (text.length <= 6) return `${text.slice(0, 1)}***`;
  return `${text.slice(0, 3)}${"*".repeat(Math.min(12, text.length - 7))}${text.slice(-2)}`;
}
