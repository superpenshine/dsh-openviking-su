import { normalizeCommandArgs, COMMAND_NAME, PROJECTION_KEY } from "./selection.js";

/**
 * The session projection through which a conversation's account choice reaches
 * the browser half.
 *
 * The browser half holds no session log, so it cannot read the `/ov-su`
 * command back for itself. The host folds the log into this unit instead, and
 * the page subscribes to `session.projections.faceOf(PROJECTION_KEY)` — the
 * way DSH's own permission picker learns the current preset.
 *
 * The unit is registered with `ctx.sessionProjections`, which drives `apply`
 * over every committed event of every conversation and computes the view only
 * when the state reference changes.
 */

/** State of a conversation that has chosen nothing: the default account. */
const NOTHING_CHOSEN = Object.freeze({ tokenId: "" });

/**
 * The state for a conversation's empty log.
 *
 * @returns the state that means "the default account".
 */
export function initSelection() {
  return NOTHING_CHOSEN;
}

/**
 * One event's effect on a conversation's account choice.
 *
 * DSH appends `command/run` to the log before it runs a command handler, so the
 * most recent `/ov-su` in the log is the conversation's current choice. An
 * argument of only whitespace means the default account. Anything else returns
 * the same reference, which is the registry's gate: an unchanged state
 * publishes nothing to the page.
 *
 * The state carries only the token id, never the token: the browser half
 * already lists the tokens, with their text masked.
 *
 * @param state - the choice before `event`.
 * @param event - one committed session event.
 * @returns the next state, or `state` itself when the event is not a choice.
 */
export function applySelectionEvent(state, event) {
  if (event.type !== "command/run" || event.data?.name !== COMMAND_NAME) return state;
  const tokenId = normalizeCommandArgs(event.data.args);
  return tokenId === state.tokenId ? state : { tokenId };
}

/**
 * The value the browser half reads, shaped as the official pickers' are.
 *
 * @param state - the folded choice.
 * @returns `{ currentValue }`: the chosen token id, or "" for the default.
 */
export function viewSelection(state) {
  return { currentValue: state.tokenId };
}

/**
 * The projection definition as `ctx.sessionProjections.register` takes it.
 *
 * `z` is DSH's own schema library, handed in rather than imported: a plugin
 * resolves only the packages it declares as peers from where DSH keeps them.
 *
 * @param z - the schema builder.
 * @returns the definition of this plugin's projection unit.
 */
export function selectionProjection(z) {
  return {
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema: z.object({ tokenId: z.string() }),
    init: initSelection,
    apply: applySelectionEvent,
    wire: {
      viewSchema: z.object({ currentValue: z.string() }),
      view: viewSelection,
    },
  };
}
