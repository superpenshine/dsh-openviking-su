// Check icon.svg against DSH's own rules for a plugin icon, the ones in
// dsh-app-boot's iconOf: a relative path inside the manifest's directory, a
// type it knows, no more than 256 KiB, and a regular file it can read into a
// data: URL. The limits are not re-typed from memory: they are read out of
// DSH's source, so that if DSH changes them this check changes with it.
//
// usage: node scripts/check-icon-with-dsh.mjs <dir with the extracted dsh-app-boot>
import { readFileSync, statSync, realpathSync, existsSync } from "node:fs";
import { isAbsolute, relative, resolve, dirname, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { win32 } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("pass the directory holding the extracted dsh-app-boot"); process.exit(2); }
const source = readFileSync(join(dir, "node_modules", "@deepseek-ai", "dsh-app-boot", "lib", "index.js"), "utf8");

// DSH's limits, read from its source
const maxBytes = Number(source.match(/MAX_ICON_BYTES = (\d+) \* (\d+)/).slice(1).reduce((a, b) => a * b));
const mediaBlock = source.match(/ICON_MEDIA_TYPES = new Map\(\[([\s\S]*?)\]\)/)[1];
const media = new Map([...mediaBlock.matchAll(/\["(\.\w+)", "([^"]+)"\]/g)].map((m) => [m[1], m[2]]));

const manifestPath = realpathSync(join(import.meta.dirname, "..", "package.json"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const results = [];
const check = (label, ok, detail = "") => { results.push(ok); console.log(`  ${ok ? "OK " : "NO "} ${label}${detail ? "   (" + detail + ")" : ""}`); };

console.log(`DSH's limits as read from its source: ${[...media.keys()].join(" ")}, up to ${maxBytes} bytes\n`);
check("the manifest declares an icon", typeof manifest.icon === "string" && manifest.icon !== "", manifest.icon);
const icon = manifest.icon;
check("it is a relative path", !(isAbsolute(icon) || win32.isAbsolute(icon) || /^[A-Za-z][A-Za-z\d+.-]*:/.test(icon)));
const root = realpathSync(dirname(manifestPath));
const target = resolve(root, icon);
const local = relative(root, target);
check("it stays inside the manifest's directory", !(local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)));
check("the file exists", existsSync(target));
const mediaType = media.get(extname(target).toLowerCase());
check("its type is one DSH accepts", mediaType !== undefined, mediaType ?? extname(target));
const stat = statSync(target);
check("it is a regular file", stat.isFile());
check("it is within the size limit", stat.size <= maxBytes, `${stat.size} bytes`);
const bytes = readFileSync(target);
const dataUrl = `data:${mediaType};base64,${bytes.toString("base64")}`;
check("it reads into a data: URL", dataUrl.startsWith("data:image/svg+xml;base64,") && dataUrl.length > 60, `${dataUrl.length} chars`);
check("the package ships it (files is an allow-list)", Array.isArray(manifest.files) && manifest.files.includes(icon.replace(/^\.\//, "")));

const ok = results.every(Boolean);
console.log(ok ? "\nDSH would read this icon" : "\nDSH would NOT read this icon: the list would show the default one, silently");
process.exit(ok ? 0 : 1);
void pathToFileURL;
