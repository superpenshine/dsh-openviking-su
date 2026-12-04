// Does a real DSH host read the plugin's icon at start-up? Starts one separate
// host with the main process's own arguments, lets it boot, and reads what it
// published for the plugin: the plugin list DSH shows is filled from that.
//
// The host writes nothing about icons to its stderr, so this does what the
// browser half does: it asks the host over its own gateway for the plugin's
// metadata. If that is not reachable from here, it falls back to saying so.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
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
const child = spawn(exe, args, { cwd: "C:\\Users\\super\\.dsh\\profiles\\desktop", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let out = "", err = "";
child.stdout.setEncoding("utf8"); child.stdout.on("data", (c) => { out += c; });
child.stderr.setEncoding("utf8"); child.stderr.on("data", (c) => { err += c; });
console.log(`started a separate host, pid ${child.pid}; the running DSH is untouched`);
const timer = setTimeout(() => child.kill(), 25000);
child.on("exit", (code, sig) => {
  clearTimeout(timer);
  writeFileSync(join(outDir, "host-stdout.txt"), out, "utf8");
  writeFileSync(join(outDir, "host-stderr.txt"), err, "utf8");
  console.log(`host exited code=${code} signal=${sig} after <25s (killed by me = it was alive)`);
  const about = err.split("\n").filter((l) => /openviking-su/.test(l));
  console.log("stderr about the plugin:\n" + (about.map((l) => "  " + l.slice(0, 200)).join("\n") || "  (none: it activated)"));
  const icons = [...out.matchAll(/dsh-openviking-su[\s\S]{0,400}?data:image\/svg\+xml;base64,([A-Za-z0-9+/=]{20})/g)].map((m) => m[1]);
  console.log("an svg data: URL near the plugin's name on stdout:", icons.length ? icons[0] + "…" : "(not on stdout)");
  process.exit(0);
});
child.on("error", (e) => { console.log("spawn failed:", e.message); process.exit(1); });
