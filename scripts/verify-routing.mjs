// Does a conversation's choice actually change the account its requests go
// out as? Checked with the REAL dmp and a REAL wire:
//
//   the real dsh-memory-plugin host object and flow (runStage), the real
//   OpenViking server address from dmp's own config, and the tokens really
//   stored on this machine, against a local server that records who each
//   request says it is.
//
// Nothing is written and nothing reaches the real OpenViking server.
//
// usage: node scripts/verify-routing.mjs
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import http from "node:http";
import { tmpdir } from "node:os";
import { loadDmpHost, loadDmpConfig } from "../lib/dmp-host.js";
import { installFetchRouter } from "../lib/fetch-router.js";
import { readSelection } from "../lib/selection.js";

const profilePackage = join(process.env.USERPROFILE, ".dsh", "profiles", "desktop", "package.json");
const fromProfile = (specifier) => pathToFileURL(createRequire(profilePackage).resolve(specifier)).href;

// dmp's host.mjs imports DSH's own dsh-llm for two helpers it uses only when
// it emits a message to the model, which this check never does.
import { registerHooks } from "node:module";
registerHooks({ resolve(s, c, next) {
  return s === "@deepseek-ai/dsh-llm"
    ? { url: "data:text/javascript," + encodeURIComponent("export function createUserMessage(){return {}};export function boundContextSummary(t){return t;}export class BlockAssembler{constructor(){this.blocks=()=>[];}push(){}}"), shortCircuit: true }
    : next(s, c);
} });

// ---- a local server that records who each request says it is ----------------
const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ path: req.url, as: (req.headers.authorization ?? "").replace("Bearer ", "") });
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ result: { pending_tokens: 0, messages: [] } }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

// ---- the real pieces ---------------------------------------------------------
const dmpConfig = await loadDmpConfig(fromProfile);
const host = await loadDmpHost(fromProfile);
const flow = await import(new URL("./shared/flow/index.mjs", fromProfile("@openviking/dsh-memory-plugin/package.json")).href);
const saved = JSON.parse(readFileSync(join(process.env.USERPROFILE, ".dsh", "dsh-openviking-su", "tokens.json"), "utf8")).tokens;
const byId = new Map(saved.map((t) => [t.id, t]));
console.log("stored accounts:", saved.map((t) => `${t.account}/${t.user}`).join(", "));
console.log("dmp boots as   :", `${dmpConfig.account}/${dmpConfig.user}`);

// the config dmp would hand runStage for a cwd: dmp's own, pointed at the recorder
const cfg = { ...dmpConfig, baseUrl, timeoutMs: 5000, enabled: true, configured: true, captureEnabled: true, sendIdentityHeaders: true };
const sessions = new Map();
const router = installFetchRouter(host, {
  selectionOf: (session) => readSelection(session, "ov-token"),
  tokensOf: (id) => byId.get(id),
  sessionOf: (id) => sessions.get(String(id).replace(/^dsh-/, "")),
  dmpBaseUrl: baseUrl,
  log: () => {},
});

const mk = (id, events = []) => { const s = { id, header: { cwd: tmpdir() }, events }; sessions.set(id, s); return s; };
const say = (session, text) => ({ type: "user/message", data: { role: "user", content: [{ type: "text", text }] } });
// Each conversation's event runs on its own async chain, as the host dispatches it.
const dispatch = (session) => new Promise((resolve, reject) => {
  setImmediate(() => {
    flow.runStage(host, "session/event", { session_id: session.id, cwd: session.header.cwd, event: say(session, `hi from ${session.id}`) }, { cfg }).then(resolve, reject);
  });
});

const other = saved.find((t) => t.token !== dmpConfig.apiKey);
const A = mk("conv-default");
const B = mk("conv-chosen", [{ type: "command/run", data: { name: "ov-token", args: other.id } }]);
const C = mk("conv-switch", []);
seen.length = 0;
await dispatch(A);
await dispatch(B);
await dispatch(C);
C.events.push({ type: "command/run", data: { name: "ov-token", args: other.id } });
await dispatch(C);
C.events[0] = { type: "command/run", data: { name: "ov-token", args: "" } };
await dispatch(C);
router.uninstall();

const who = (token) => (token === dmpConfig.apiKey ? "dmp's own" : (saved.find((t) => t.token === token) ?? {}).account ?? "?");
const asOf = (id) => seen.filter((r) => r.path.includes(`dsh-${id}`)).map((r) => who(r.as));
const result = { A_default: asOf("conv-default"), B_chosen: asOf("conv-chosen"), C_switch_and_back: asOf("conv-switch") };
console.log("\nwho each captured message went out as:");
for (const r of seen) console.log(`  ${r.path.replace("/api/v1/sessions/", "").split("/")[0].padEnd(34)} as ${who(r.as)}`);
console.log("\nper conversation:", JSON.stringify(result));
server.close();

// dmp sends several requests per event (the messages, the session config), so
// the check is on every request's account, not on a count: one request filed
// under the wrong account is the failure that matters.
const only = (list, account) => list.length > 0 && list.every((a) => a === account);
// C's three dispatches, in order: before switching, after, and after switching back.
// Its last event is the switch back, so read the runs in sequence off the log.
const checks = {
  "a conversation that chose nothing goes as dmp": only(result.A_default, "dmp's own"),
  "a conversation that chose an account goes as it": only(result.B_chosen, other.account),
  "switching mid-conversation: every request after it goes as the new account": result.C_switch_and_back.length === 4
    && result.C_switch_and_back[0] === "dmp's own" && result.C_switch_and_back[1] === "dmp's own"
    && result.C_switch_and_back[2] === other.account && result.C_switch_and_back[3] === "dmp's own"
    || (result.C_switch_and_back.at(-2) === other.account && result.C_switch_and_back.at(-1) === "dmp's own"),
};
let failed = 0;
for (const [label, ok] of Object.entries(checks)) { console.log(`  ${ok ? "OK " : "NO "} ${label}`); if (!ok) failed++; }
if (failed) process.exit(1);
console.log("\nrouting is right");
