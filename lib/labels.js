/** Label of the entry that stands for the account in `ovcli.conf`. */
const DEFAULT_LABEL = "默认";

/**
 * What a settings row should say about its token.
 *
 * A token that was just typed is "pending" until the server has answered,
 * even if the row still shows an identity probed for an earlier token.
 *
 * @param row - the row as the form holds it: the token, the identity saved
 *   with it, and the result of the latest probe if any.
 * @returns the state to render.
 */
export function probeState(row) {
  // a notice row stands for the page, not for a token, so it always shows its message
  if (row.notice === true && row.error) return { kind: "error", error: row.error };
  if (typeof row.token !== "string" || row.token.trim() === "") return { kind: "idle" };
  if (row.probe === "error") return { kind: "error", error: row.error ?? "未知错误" };
  if (row.probe === "invalid") return { kind: "invalid" };
  if (row.probe === "unreachable") return { kind: "unreachable" };
  if (row.probe === "valid" && typeof row.account === "string" && row.account !== "") {
    return { kind: "valid", account: row.account, user: row.user ?? "" };
  }
  // A row loaded from the store carries the identity probed when it was saved.
  if (row.probe === undefined && typeof row.account === "string" && row.account !== "") {
    return { kind: "valid", account: row.account, user: row.user ?? "" };
  }
  return { kind: "pending" };
}

/**
 * The entries of the per-conversation selector.
 *
 * @param tokens - the stored tokens, as the browser receives them.
 * @returns the default account first, then every token whose identity is known.
 */
export function selectOptions(tokens) {
  const usable = (tokens ?? []).filter((token) => typeof token.account === "string" && token.account !== "");
  return [
    { id: undefined, label: DEFAULT_LABEL, account: "", user: "" },
    ...usable.map((token) => ({
      id: token.id,
      label: selectLabel(token),
      name: token.name ?? "",
      account: token.account,
      user: token.user ?? "",
    })),
  ];
}

/**
 * One selector entry's text: the name the user gave, then the identity, so
 * two tokens of the same account are still told apart. A token without a name
 * shows its identity alone, and an identity without a user shows just the
 * account, so nothing is repeated and no separator is left dangling.
 *
 * @param token - a token as the browser receives it.
 * @returns the label.
 */
export function selectLabel(token) {
  const account = token.account ?? "";
  const user = token.user ?? "";
  const identity = user === "" ? account : `${account} / ${user}`;
  const name = token.name?.trim() ?? "";
  return name === "" || name === identity || name === account ? identity : `${name} · ${identity}`;
}
