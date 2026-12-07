import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { selectionProjection } from "./projection.js";
import { PROJECTION_KEY } from "./selection.js";

/**
 * This plugin's projection inside DSH's REAL session-projection registry.
 *
 * The unit tests fold the definition by hand; this one hands it to the code
 * that will drive it on a real page — the registry's own eager drive, change
 * feed, snapshot and release — so a definition the registry would refuse, or
 * that would publish a frame per event, fails here rather than in DSH.
 *
 * The registry needs DSH's own packages, which only exist inside DSH. When
 * OVSU_TYPERT_DIR names a directory holding the extracted @deepseek-ai
 * packages, this test runs them for real.
 */

const extracted = process.env.OVSU_TYPERT_DIR;
const at = (...parts) => pathToFileURL(join(extracted, "node_modules", ...parts)).href;

// the test is skipped wholesale anywhere else, so the imports stay lazy
const skip = !extracted;

/** Let Cordis start the services and the microtasks land. */
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test("the real registry folds the choice, publishes only a change, and releases with the plugin", { skip }, async () => {
  const { Context } = await import(at("@deepseek-ai", "cordis", "lib", "index.js"));
  const { SessionProjectionRegistry } = await import(at("@deepseek-ai", "dsh-session-projection", "lib", "index.js"));
  const { z } = createRequire(import.meta.url)(join(extracted, "node_modules", "zod"));

  const root = new Context();
  root.plugin(SessionProjectionRegistry);
  await tick();
  // read through the context's reflect member, which needs no inject
  const registry = root.get("sessionProjections");
  assert.ok(registry, "the registry did not start");

  // The plugin's own effect holds the registration, exactly as publishProjection
  // does: the plugin's context injects the service, and the effect returns what
  // `register()` answered. That answer is a function — Cordis collects it as
  // the disposer — which is also a thenable of the ready handle.
  const fiber = root.plugin((ctx) => {
    ctx.inject(["sessionProjections"], (service) => {
      service.effect(() => service.sessionProjections.register(selectionProjection(z)), "dsh-openviking-su: choice projection");
    });
  }, "dsh-openviking-su");
  await tick(60);
  assert.equal(registry.registrations.get(PROJECTION_KEY)?.refs, 1, "the registry did not take the unit");
  // a summary key is listed for every conversation: so this plugin's is, once it is live
  assert.ok(registry.summaryKeys().has(PROJECTION_KEY), "the key is not a summary key");

  const run = (args, seq) => ({ type: "command/run", seq, data: { commandId: `cmd-${seq}`, name: "ov-su", args, source: { kind: "user" } } });
  /** A Session as the registry reads it: its header, its cursor, and its events. */
  const sessionOf = (events) => ({
    id: "s-1", header: {}, seq: events.length, inheritedEventCount: 0,
    snapshotEvents: () => events,
    eventAt: (seq) => events[seq],
  });

  // snapshot folds a whole log at once: a reopened conversation's choice is whole too
  assert.deepEqual(registry.snapshot(sessionOf([run(" t_b", 1), run(" t_c", 2)])).values, { [PROJECTION_KEY]: { currentValue: "t_c" } });
  assert.deepEqual(registry.snapshot(sessionOf([])).values, { [PROJECTION_KEY]: { currentValue: "" } });

  // the live drive, with the change feed the control stream broadcasts
  const frames = [];
  root.effect(() => registry.onEventChanged((session, changes, seq) => frames.push([changes.map((c) => c.val), seq])));
  // Cordis runs an effect's body on a microtask: the listener is on only after it
  await tick();
  // a Session being written to. The registry reads its events back by seq, and
  // a late-built cell folds the prefix BEFORE the driving event, so the range
  // arguments of snapshotEvents are honoured as the real Session honours them.
  const log = [];
  const live = {
    id: "s-1", header: {}, seq: 0, inheritedEventCount: 0,
    snapshotEvents: (from = 0, to = log.length) => log.slice(from, to),
    eventAt: (seq) => log[seq],
  };
  const append = (event) => { log.push(event); root.emit("session/event", live, event); live.seq = event.seq + 1; };
  append(run(" t_b", 0));
  append({ type: "user/message", seq: 1, data: {} });
  append({ type: "command/run", seq: 2, data: { commandId: "c2", name: "permission", args: " read-only", source: { kind: "user" } } });
  // choosing the account that is already chosen is not a change
  append(run(" t_b", 3));
  append(run(" ", 4));
  // a frame for each change of the choice, and none for the events in between
  assert.deepEqual(frames, [[[{ currentValue: "t_b" }], 0], [[{ currentValue: "" }], 4]]);

  // unload: the registration goes with the plugin, and exactly once
  await fiber.dispose();
  await tick();
  assert.equal(registry.registrations.get(PROJECTION_KEY)?.refs, 0, "the unit outlived the plugin");
  assert.equal(registry.summaryKeys().has(PROJECTION_KEY), false, "a released key is still a summary key");
  // and a released unit is no longer served
  assert.deepEqual(registry.snapshot(sessionOf([run(" t_b", 1)])).values, {});
});
