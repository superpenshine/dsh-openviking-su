// Check the catalog entry against the automatic rules in awesome-dsh-plugin's
// contributing.md, and each claim in its description against the plugin's code.
import { readFileSync, existsSync, readdirSync } from "node:fs";

const root = "D:/project/setup/solutions/dsh-openviking-su";
const entry = readdirSync(`${root}/catalog`)[0];
const text = readFileSync(`${root}/catalog/${entry}`, "utf8");
const pkg = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
const src = (f) => readFileSync(`${root}/lib/${f}`, "utf8");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "OK " : "NO "} ${label}${detail ? "  (" + detail + ")" : ""}`); };

console.log("automatic checks (a red X, no reviewer involved):");
const url = text.match(/^url:\s*(\S+)/m)?.[1];
check("url is https://github.com/owner/repo", /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(url ?? ""), url);
check("filename equals the url's slug", entry === url?.replace("https://github.com/", "").replace("/", "__") + ".yml", entry);
const name = text.match(/^name:\s*(\S+)/m)?.[1];
check("name is owner/repo", name === url?.replace("https://github.com/", ""), name);
const category = text.match(/^category:\s*(\S+)/m)?.[1];
check("category is an allowed value", "agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun".split(" ").includes(category ?? ""), category);
const en = text.match(/^  en:\s*(.+?)\s*$/m)?.[1] ?? "";
const zh = text.match(/^  zh:\s*(.+?)\s*$/m)?.[1] ?? "";
check("description.en present, one line, ends with a period", en.length > 0 && en.endsWith("."), `${en.length} chars`);
check("description.zh present", zh.length > 0, `${zh.length} chars`);
check("no unquoted ': ' inside a value (YAML would nest it)", !/^\s+(en|zh): [^'"][^:]*: /.test(text));
check("no comments in the file", !text.includes("#"));
check("no npm: key (rejected; the mapping is picked up from the registry)", !/^npm:/m.test(text));

console.log("each claim, against the code:");
check("several accounts kept in Settings", src("client.js").includes("settings.section"));
check("one per conversation, chosen from a dropdown under the composer", src("client.js").includes("conversation.input.right"));
check("messages follow the conversation's account", src("fetch-router.js").includes("export function installFetchRouter") && src("index.js").includes("installFetchRouter(host"));
check("the model's memory tools follow the account", src("mcp.js").includes("tools.restrict({ deny })") && src("index.js").includes("gate.showOnly(") && src("mcp.js").includes("export function installProxies"));
check("works with dsh-memory-plugin (stated in package.json)", /dsh-memory-plugin/.test(pkg.description));
check("dsh.bundle declared (CI fetches it from the repo's package.json)", Boolean(pkg.dsh?.bundle?.patch) && existsSync(`${root}/${pkg.dsh.bundle.patch}`));
check("official packages are peerDependencies, not dependencies", !pkg.dependencies || !Object.keys(pkg.dependencies).some((k) => k.startsWith("@deepseek-ai/")));
check("npm package's repository points back at the listed repo", pkg.repository?.url === `git+${url}.git`);

console.log(bad ? `\n${bad} PROBLEM(S)` : "\nentry is in order");
process.exit(bad ? 1 : 0);
