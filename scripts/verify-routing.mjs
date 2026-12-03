// Does a conversation's choice actually change the account its requests go
// out as? Verified with the REAL pieces and a REAL wire:
//
//   real dmp runtime  +  the plugin's real router/selection/index code
//   +  the real saved tokens  +  a local server that records every request's
//      identity, standing in for OpenViking
//
// Nothing is saved and nothing is sent to the real OpenViking server.
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import { randomBytes } from "node:crypto";

const lib = "D:/project/setup/solutions/dsh-openviking-su/lib";
const dmp = join(process.env.USERPROFILE, ".dsh", "profiles", "desktop", "node_modules", "@openviking", "dsh-memory-plugin");
const load = (rel, base = lib) => import(pathToFileURL(join(base, rel)).href);

// ---- a local server that records who each request says it is ----------------
const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, as: (req.headers.authorization ?? "").replace("Bearer ", "") });
  res.setHeader("content-type", "application/json");
  // a session that exists, with nothing pending
  res.end(JSON.stringify({ result: { pending_tokens: 0, messages: [] } }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

// ---- the real saved tokens ---------------------------------------------------
const saved = JSON.parse(readFileSync(join(process.env.USERPROFILE, ".dsh", "dsh-openviking-su", "tokens.json"), "utf8")).tokens;
const byAccount = Object.fromEntries(saved.map((t) => [t.account, t]));
console.log("stored accounts:", saved.map((t) => `${t.account}/${t.user}`).join(", "));

// ---- the real dmp runtime, the way index.mjs builds it ------------------------
// dmp's runtime imports DSH's own dsh-llm, which only resolves inside DSH; give
// it a stand-in for the two names it uses off that module. Nothing under test
// (routing, selection, the command) touches them.
const { registerHooks } = await import("node:module");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@deepseek-ai/dsh-llm") return { url: "data:text/javascript," + encodeURIComponent("export function createUserMessage(){return {}}; export function boundContextSummary(t){return t;} export class BlockAssembler{constructor(){this.blocks=()=>[];}push(){}}"), shortCircuit: true, format: "module" };
    return next(specifier, context);
  },
});
const { OpenVikingClient } = await load("client.mjs", dmp);
const { OpenVikingRuntime } = await load("runtime.mjs", dmp);
const { createTokenStore } = await load("store.js");
const { readSelection } = await load("selection.js");
const { installRouter } = await load("router.js");
const { createToolGate, DEFAULT_SERVER_NAME, serverNameFor } = await load("mcp.js");

// dmp boots with ovcli.conf's account: the default one
const defaultToken = saved.find((t) => t.account === "default") ?? saved[0];
const boot = { baseUrl, apiKey: defaultToken.token, account: defaultToken.account, user: defaultToken.user, peerId: "", requestTimeoutMs: 5000 };
const runtime = new OpenVikingRuntime(new OpenVikingClient(boot), boot, null, () => boot);

// ---- the plugin's host half, as index.js wires it (minus Cordis and the UI) --
const store = createTokenStore(join(mkdtempSync(join(tmpdir(), "ovsu-route-")), "tokens.json"));
for (const t of saved) store.upsert(t);
const tokensOf = (id) => store.get(id);
const selectionOf = (session) => readSelection(session, "ov-token");
const router = installRouter(runtime, { selectionOf, tokensOf, log: () => {} });

// a faithful stand-in for ctx.tools, on the real signatures just read from dsh-tools
const registered = new Set(["read", "write", `mcp__${DEFAULT_SERVER_NAME}__search`, ...saved.map((t) => `mcp__${serverNameFor(t.id)}__search`)]);
const tools = { view: (scope) => ({ restrictableNames: new Set(scope ? registered : []) }), restrict(filter) { if (!filter.allow && !filter.deny) throw new Error("no-op"); const unknown = [...(filter.deny ?? [])].filter((n) => !registered.has(n)); if (unknown.length) throw new Error(`unknown tool ${unknown[0]}`); return () => {}; } };
const gates = new Map();
const gateOn = (agent, tokenId) => {
  let gate = gates.get(agent.session.id);
  if (!gate) { gate = createToolGate(tools, () => [...tools.view(agent).restrictableNames]); gates.set(agent.session.id, gate); }
  gate.showOnly(tokenId === undefined ? DEFAULT_SERVER_NAME : serverNameFor(tokenId), [DEFAULT_SERVER_NAME, ...saved.map((t) => serverNameFor(t.id))], { force: true });
};
// the command handler's body, verbatim in effect (index.js 145-157)
const command = ({ agent, rawInput }) => {
  const id = rawInput.trim();
  if (id !== "" && tokensOf(id) === undefined) return { kind: "error", text: `unknown OpenViking token "${id}"` };
  gateOn(agent, id === "" ? undefined : id);
  if (id === "") router.release(agent.session);
  return { kind: "success" };
};

// ---- three conversations ------------------------------------------------------
const mk = (id) => ({ id, header: { cwd: tmpdir() } });
const A = mk("conv-default"), B = mk("conv-home"), C = mk("conv-then-back");
const home = saved.find((t) => t.account === "Home");
const say = (session, text) => ({ type: "user/message", time: Date.now(), data: { role: "user", content: [{ type: "text", text }], source: { kind: "user" } } });

// DSH appends the command to the log BEFORE it runs the handler (dsh-commands).
// Reproduce that order, since the router reads the choice from the log.
const run = (session, rawInput, agent = { session, ctx: { tools } }) => {
  session.events = [...(session.events ?? []), { type: "command/run", data: { name: "ov-token", args: rawInput } }];
  return command({ agent, rawInput });
};

seen.length = 0;
await runtime.capture(A, say(A, "hello from the default conversation"));
console.log("command on B:", JSON.stringify(run(B, home.id)));
await runtime.capture(B, say(B, "hello from the conversation that chose Home"));
await runtime.capture(C, say(C, "before switching"));
run(C, home.id);
await runtime.capture(C, say(C, "after switching"));
run(C, "");
await runtime.capture(C, say(C, "after switching back"));
await runtime.flush(A); await runtime.flush(B); await runtime.flush(C);

console.log("\nwho each captured message went out as:");
for (const r of seen.filter((r) => r.url.endsWith("/messages"))) {
  const t = saved.find((x) => x.token === r.as);
  console.log(`  ${r.url.replace("/api/v1/sessions/", "").replace("/messages", "").padEnd(34)} as ${t ? `${t.account}/${t.user}` : "(unknown token)"}`);
}
const asOf = (s) => seen.filter((r) => r.url.includes(`dsh-${s.id}`) && r.url.endsWith("/messages")).map((r) => (saved.find((t) => t.token === r.as) ?? {}).account);
console.log("\nper conversation:", JSON.stringify({ A_default: asOf(A), B_home: asOf(B), C_switch_and_back: asOf(C) }));
server.close();
