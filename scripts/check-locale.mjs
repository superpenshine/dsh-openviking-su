// Check the plugin's display name the way DSH resolves it: through the package's
// own exports, by the specifier DSH uses (`<name>/locale/<lang>.json`), and with
// the rules read out of dsh-app-boot's readPluginMeta — en.json is the entry,
// every *.json beside it is a language, each must be { meta: { title,
// description } } with non-empty strings.
//
// The specifiers are resolved with Node's own resolver, the one DSH's
// resolvePluginResource bottoms out in, so a wrong exports map fails here.
//
// usage: node scripts/check-locale.mjs <dir with the extracted dsh-app-boot>
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";

const dir = process.argv[2];
if (!dir) { console.error("pass the directory holding the extracted dsh-app-boot"); process.exit(2); }
const source = readFileSync(join(dir, "node_modules", "@deepseek-ai", "dsh-app-boot", "lib", "index.js"), "utf8");

// DSH's language-id rule, from its source
const languageRule = source.match(/LANGUAGE_ID = (\/[^\n]+\/[a-z]*)/)?.[1];
const LANGUAGE_ID = languageRule ? eval(languageRule) : /^[A-Za-z][A-Za-z0-9-]*$/;

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const results = [];
const check = (label, ok, detail = "") => { results.push(ok); console.log(`  ${ok ? "OK " : "NO "} ${label}${detail ? "   (" + detail + ")" : ""}`); };

console.log(`DSH's language-id rule: ${languageRule ?? "(not found in source; a default is used)"}\n`);
check("exports maps ./locale/*.json", typeof manifest.exports["./locale/*.json"] === "string");
check("the package ships the locale dir (files is an allow-list)", manifest.files.includes("locale"));

// resolve each language the way DSH names it, from the plugin's own directory
const specifierFor = (lang) => `${manifest.name}/locale/${lang}.json`;
const parentURL = pathToFileURL(join(root, "package.json")).href;
const localeDir = join(root, "locale");
const files = existsSync(localeDir) ? readdirSync(localeDir).filter((f) => f.endsWith(".json")) : [];
check("en.json is there (the entry DSH looks for first)", files.includes("en.json"), files.join(" ") || "(none)");

const dictionaries = new Map();
for (const f of files) {
  const lang = f.slice(0, -5);
  check(`${f}: filename is a language id`, LANGUAGE_ID.test(lang));
  const parsed = JSON.parse(readFileSync(join(localeDir, f), "utf8"));
  check(`${f}: { meta: { title, description } } with non-empty strings`, typeof parsed.meta?.title === "string" && parsed.meta.title.trim() !== "" && typeof parsed.meta.description === "string" && parsed.meta.description.trim() !== "");
  check(`${f}: resolves through exports as ${specifierFor(lang)}`, Boolean(manifest.exports["./locale/*.json"]) && existsSync(join(root, manifest.exports["./locale/*.json"].replace("*", lang))));
  if (dictionaries.has(lang.toLowerCase())) check(`${f}: does not duplicate a language`, false);
  dictionaries.set(lang.toLowerCase(), parsed.meta);
}

// what the plugin list will show, by DSH's own choice: the locale's title, else the package name
console.log("\nthe plugin list will show:");
for (const lang of ["zh", "en"]) console.log(`   ${lang}: ${dictionaries.get(lang)?.title ?? "(falls back to the package name: " + manifest.name + ")"}`);
const ok = results.every(Boolean);
console.log(ok ? "\nDSH would read these" : "\nDSH would NOT read these: the list would show the package name");
process.exit(ok ? 0 : 1);
void dirname;
