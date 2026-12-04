// Does a queued write, replayed when a conversation starts, go out as that
// conversation's account on dmp 1.0? On dmp 0.5 the drainer replayed with the
// one global client, so a write queued by any conversation went as the default
// account. dmp 1.0 replays inside sessionStart, through the ctx.fetchJSON the
// flow built for the conversation being started — so it should carry that
// conversation's account. Checked with the real flow, real host object, and
// the real stored tokens, against a recorder.
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import http from "node:http";
import { tmpdir } from "node:os";
import { loadDmpHost, loadDmpConfig } from "../lib/dmp-host.js";
import { installFetchRouter } from "../lib/fetch-router.js";
import { readSelection } from "../lib/selection.js";

const profilePackage = join(process.env.USERPROFILE, ".dsh", "profiles", "desktop", "package.json");
const fromProfile = (specifier) => pathToFileURL(createRequire(profilePackage).resolve(specifier)).href;
import { registerHooks } from "node:module";
registerHooks({ resolve(s, c, next) {
  return s === "@deepseek-ai/dsh-llm"
    ? { url: "data:text/javascript," + encodeURIComponent("export function createUserMessage(){return {}};export function boundContextSummary(t){return t;}export class BlockAssembler{constructor(){this.blocks=()=>[];}push(){}}"), shortCircuit: true }
    : next(s, c);
} });

// the pending queue is read from OPENVIKING_PENDING_DIR: a private one, so the
// real queue on this machine is neither read nor drained
const pendingDir = mkdtempSync(join(tmpdir(), "ovsu-pending-"));
process.env.OPENVIKING_PENDING_DIR = pendingDir;

// ---- a recorder that is DOWN first, then up ---------------------------------
let up = false;
const seen = [];
const server = http.createServer((req, res) => {
  if (!up) { req.socket.destroy(); return; }
  seen.push({ path: req.url, as: (req.headers.authorization ?? "").replace("Bearer ", "") });
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ result: { pending_tokens: 0 } }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

// ---- the real pieces ---------------------------------------------------------
const dmpConfig = await loadDmpConfig(fromProfile);
const host = await loadDmpHost(fromProfile);
const flow = await import(new URL("./shared/flow/index.mjs", fromProfile("@openviking/dsh-memory-plugin/package.json")).href);
const { enqueue } = await import(new URL("./shared/pending-queue.mjs", fromProfile("@openviking/dsh-memory-plugin/package.json")).href);
const saved = JSON.parse(readFileSync(join(process.env.USERPROFILE, ".dsh", "dsh-openviking-su", "tokens.json"), "utf8")).tokens;
const byId = new Map(saved.map((t) => [t.id, t]));
const other = saved.find((t) => t.token !== dmpConfig.apiKey);

const sessions = new Map();
const router = installFetchRouter(host, {
  selectionOf: (session) => readSelection(session, "ov-token"),
  tokensOf: (id) => byId.get(id),
  sessionOf: (id) => sessions.get(String(id).replace(/^dsh-/, "")),
  dmpBaseUrl: baseUrl,
  log: () => {},
});
const cfg = { ...dmpConfig, baseUrl, timeoutMs: 3000, enabled: true, configured: true, captureEnabled: true, sendIdentityHeaders: true };
const who = (token) => (token === dmpConfig.apiKey ? "dmp's own" : (saved.find((t) => t.token === token) ?? {}).account ?? "?");

// a conversation that has chosen the other account, starting up
const S = "conv-replay";
const session = { id: S, header: { cwd: tmpdir() }, events: [{ type: "command/run", data: { name: "ov-token", args: other.id } }] };
sessions.set(S, session);

// 1. the server is down: the conversation captures a message, which is parked
up = false;
const say = (text) => ({ type: "user/message", data: { role: "user", content: [{ type: "text", text }] } });
await new Promise((resolve, reject) => setImmediate(() => flow.runStage(host, "session/event", { session_id: S, cwd: session.header.cwd, event: say("written while the server was down") }, { cfg }).then(resolve, reject)));
const { listPending } = await import(new URL("./shared/pending-queue.mjs", fromProfile("@openviking/dsh-memory-plugin/package.json")).href);
const queued = await listPending();
console.log(`while down: ${queued.length} write(s) parked on disk`);

// 2. the server comes up and the conversation starts: dmp replays through ctx.fetchJSON
up = true; seen.length = 0;
await new Promise((resolve, reject) => setImmediate(() => flow.runStage(host, "agent/created", { session_id: S, cwd: session.header.cwd, resumed: "", idle: true }, { cfg }).then(resolve, reject)));
const left = (await listPending()).length;
console.log(`after its start: ${left} left in the queue; requests it sent:`);
for (const r of seen) console.log(`   ${r.path.replace("/api/v1/sessions/", "").split("/")[0].padEnd(22)} ${r.path.split("/").slice(-1)[0].padEnd(16)} as ${who(r.as)}`);

router.uninstall(); server.close();
try { rmSync(pendingDir, { recursive: true, force: true }); } catch { /* best effort */ }
const wrong = seen.filter((r) => r.as !== other.token && r.as !== dmpConfig.apiKey);
const replayedAsOther = seen.some((r) => /messages$/.test(r.path) && r.as === other.token);
console.log(replayedAsOther && !wrong.length ? "\nreplay went as the conversation's account" : `\nNOT settled: ${JSON.stringify(seen.map((r) => [r.path, who(r.as)]))}`);
