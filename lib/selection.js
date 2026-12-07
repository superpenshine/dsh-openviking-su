/**
 * Trim the argument of a slash command without touching its inner whitespace.
 *
 * @param rawInput - the text after the command name, as DSH records it.
 * @returns the trimmed argument, or an empty string.
 */
export function normalizeCommandArgs(rawInput) {
  return typeof rawInput === "string" ? rawInput.trim() : "";
}

/**
 * The slash command through which a conversation chooses its account.
 *
 * This name is part of what a conversation stores: DSH writes the command into
 * the conversation's log under this name, and the choice is read back as the
 * last command of this name in that log. Renaming it orphans every choice
 * already written — such conversations fall back to the default account — so
 * the browser half sends the same name (held together by a test).
 */
export const COMMAND_NAME = "ov-su";

/**
 * Key of the session projection through which a conversation's choice reaches
 * the browser half, as `session.projections.faceOf(key)`.
 *
 * Named by this plugin, so it cannot collide with DSH's own (`permissions`,
 * `modelSelection`, …). It lives only in memory: renaming it costs nothing.
 */
export const PROJECTION_KEY = "openvikingSu";

/**
 * Read which token a conversation last chose.
 *
 * DSH appends a `command/run` event to the conversation's log before it runs a
 * command handler, so the most recent `/ov-su <id>` in the log is the
 * conversation's current choice, and it survives reopening the conversation.
 *
 * @param session - the DSH session.
 * @param commandName - the command to look for, without the slash.
 * @returns the token id, or undefined when the conversation chose none.
 */
export function readSelection(session, commandName) {
  const header = session?.header;
  const events = typeof session?.ownEvents === "function"
    ? session.ownEvents()
    : (session?.events ?? []).slice(header?.seedLength ?? 0);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "command/run" || event.data?.name !== commandName) continue;
    const id = normalizeCommandArgs(event.data.args);
    return id === "" ? undefined : id;
  }
  return undefined;
}
