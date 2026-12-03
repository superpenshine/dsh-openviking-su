// Extract packages from the DSH app.asar so tests and checks can run against
// the real DSH packages. Read-only on the archive.
//
// usage: node extract-dsh-packages.mjs <destDir> <pkg> [<pkg> ...]
//   <pkg> is "@deepseek-ai/<name>" for a scoped package, or "<name>" for a
//   bare one at dsh/node_modules/<name>.
//
// Header layout (chromium pickle): @0 tag, @4 payload size, @8 inner pickle
// size, @12 JSON string length, @16 JSON. The data area starts at the first
// 4-byte boundary after the JSON.
import { openSync, readSync, closeSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [dest, ...pkgs] = process.argv.slice(2);
const asar = process.env.DSH_APP_ASAR ?? "D:\\DeepSeekHarness\\resources\\app.asar";
process.on("uncaughtException", (error) => {
  console.error(`extract failed: ${String(error?.message ?? error).slice(0, 200)}`);
  process.exit(1);
});

const fd = openSync(asar, "r");
const head = Buffer.alloc(16);
readSync(fd, head, 0, 16, 0);
const strLen = head.readUInt32LE(12);
const jsonBuf = Buffer.alloc(strLen);
readSync(fd, jsonBuf, 0, strLen, 16);
const header = JSON.parse(jsonBuf.toString("utf8"));
const base = Math.floor((16 + strLen + 3) / 4) * 4;

const entry = (parts) => parts.reduce((node, p) => (node?.files ? node.files[p] : undefined), header);

let count = 0;
const walk = (node, rel, outDir) => {
  for (const [name, child] of Object.entries(node.files ?? {})) {
    const r = rel ? `${rel}/${name}` : name;
    if (child.files) {
      walk(child, r, outDir);
    } else if (!child.unpacked && typeof child.size === "number") {
      const out = join(outDir, ...r.split("/"));
      mkdirSync(dirname(out), { recursive: true });
      const buf = Buffer.alloc(child.size);
      readSync(fd, buf, 0, child.size, base + Number(child.offset));
      writeFileSync(out, buf);
      count += 1;
    }
  }
};

for (const pkg of pkgs) {
  const scoped = pkg.startsWith("@");
  const parts = scoped ? pkg.split("/") : [pkg];
  const root = entry(["dsh", "node_modules", ...parts]);
  if (!root) {
    console.log(`missing in asar: ${pkg}`);
    continue;
  }
  walk(root, "", join(dest, "node_modules", ...parts));
}
closeSync(fd);
console.log(JSON.stringify({ files: count }));
