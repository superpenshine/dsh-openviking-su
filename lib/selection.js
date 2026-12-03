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
 * Read which token a conversation last chose.
 *
 * DSH appends a `command/run` event to the conversation's log before it runs a
 * command handler, so the most recent `/ov-token <id>` in the log is the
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
