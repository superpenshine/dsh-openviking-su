// Read the tail of a session's messages.jsonl given its FULL path: on this
// machine Node's existsSync does not see directories the shell lists under
// ~/.openviking, so the path is handed over resolved instead of rebuilt.
//
// usage: node read-session-tail.mjs <full path to messages.jsonl> [more paths]
import { readFileSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";

const toLocal = (v) => {
  const n = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return Number.isFinite(n) ? new Date(n).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai", hour12: false }).replace("T", " ") : String(v);
};
const timeOf = (m) => {
  for (const k of ["create_time", "created_at", "time", "timestamp", "meta.create_time"]) {
    const v = k.split(".").reduce((o, p) => (o == null ? undefined : o[p]), m);
    if (v !== undefined && v !== null) return v;
  }
  return null;
};
const roleOf = (m) => m.role ?? m.meta?.role ?? "?";
const textOf = (m) => {
  const c = m.content ?? "";
  const t = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p.text ?? "")).join(" ") : JSON.stringify(c);
  return t.replace(/\s+/g, " ").slice(0, 110);
};

for (const file of process.argv.slice(2)) {
  const account = dirname(dirname(dirname(dirname(dirname(file))))).split(/[\\/]/).slice(-3).join("/");
  console.log(`\n=== ${account}  (${basename(dirname(file))}) ===`);
  let text;
  try { text = readFileSync(file, "utf8"); } catch (error) { console.log(`  cannot read: ${error.code}`); continue; }
  const rows = text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  console.log(`  file last written: ${toLocal(statSync(file).mtimeMs)}   messages: ${rows.length}`);
  if (rows.length) console.log(`  keys on a message: ${Object.keys(rows.at(-1)).join(", ")}`);
  console.log("  last 6, oldest first:");
  for (const m of rows.slice(-6)) console.log(`    ${toLocal(timeOf(m)).padEnd(20)} ${String(roleOf(m)).padEnd(10)} ${textOf(m)}`);
}
