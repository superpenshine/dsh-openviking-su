// Start ONE separate dsh-desktop-host with exactly the arguments the Desktop
// main process passes, keep its stderr, let it settle, then stop it. Read-only
// on the profile; safe next to a running DSH (random port, IPC optional).
//
// usage: node capture-host.mjs <outDir>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";

const outDir = process.argv[2];
mkdirSync(outDir, { recursive: true });
const exe = "D:\\DeepSeekHarness\\DeepSeek Harness.exe";
const args = [
  "--expose-internals",
  "D:\\DeepSeekHarness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js",
  "D:\\DeepSeekHarness\\resources\\app.asar\\dsh",
  "C:\\Users\\super\\.dsh\\profiles\\desktop",
  "D:\\DeepSeekHarness\\resources\\runtime\\primary-runtime",
  "D:\\DeepSeekHarness\\resources\\runtime\\primary-runtime\\dependencies\\pnpm\\bin\\pnpm.mjs",
  "D:\\DeepSeekHarness\\resources\\runtime\\bin",
];

// Keep the trace the real DSH wrote: this run appends its own lines after a marker.
const trace = join(process.env.USERPROFILE, ".dsh", "dsh-openviking-su", "trace.log");
const before = existsSync(trace) ? readFileSync(trace, "utf8") : "";
writeFileSync(join(outDir, "trace-before.log"), before, "utf8");

const child = spawn(exe, args, {
  cwd: "C:\\Users\\super\\.dsh\\profiles\\desktop",
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => { stderr += chunk; });
console.log(`started a separate host instance, pid ${child.pid}; the running DSH is untouched`);

const SECONDS = Number(process.argv[3] ?? 30);
const timer = setTimeout(() => { console.log(`still up after ${SECONDS}s: stopping it`); child.kill(); }, SECONDS * 1000);
child.on("exit", (code, signal) => {
  clearTimeout(timer);
  console.log(`host exited: code=${code} signal=${signal}`);
  setTimeout(() => {
    writeFileSync(join(outDir, "stderr.txt"), stderr, "utf8");
    const after = existsSync(trace) ? readFileSync(trace, "utf8") : "";
    writeFileSync(join(outDir, "trace-new.log"), after.startsWith(before) ? after.slice(before.length) : after, "utf8");
    console.log(`stderr chars: ${stderr.length}`);
    process.exit(0);
  }, 500);
});
child.on("error", (error) => { console.log("spawn failed:", error.message); process.exit(1); });
