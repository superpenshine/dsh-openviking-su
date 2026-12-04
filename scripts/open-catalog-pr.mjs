// Open the catalog pull request for dsh-openviking-su, through the GitHub API.
//
// One entry is the whole submission: data/plugins/<owner>__<repo>.yml on a
// branch of the fork, then a pull request to the catalog's main. Done over
// the API so that a 686 MB fork is never cloned: the branch is created from
// the catalog's current main head, the one file is committed onto it, and
// nothing else on the fork is touched.
//
// usage: node open-catalog-pr.mjs <github token>
//        the token is read from argv and never printed
import { readFileSync } from "node:fs";
import { join } from "node:path";

const token = process.argv[2];
if (!token) { console.error("no token given"); process.exit(2); }
const API = "https://api.github.com";
const H = { Authorization: `Bearer ${token}`, "User-Agent": "dsh-openviking-su", Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
const call = async (method, path, body) => {
  const res = await fetch(`${API}${path}`, { method, headers: { ...H, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${(json?.message ?? text).split("\n")[0]}`);
  return json;
};

const OWNER = "superpenshine", FORK = `${OWNER}/awesome-dsh-plugin`, UPSTREAM = "awesome-dsh-plugin/awesome-dsh-plugin";
const ENTRY = "data/plugins/superpenshine__dsh-openviking-su.yml";
const BRANCH = "add-dsh-openviking-su";
const content = readFileSync(join(import.meta.dirname, "..", "catalog", "superpenshine__dsh-openviking-su.yml"), "utf8");

console.log("1. the catalog's current main head");
const head = await call("GET", `/repos/${UPSTREAM}/git/ref/heads/main`);
console.log(`   ${head.object.sha}  (the branch is cut from here, so the PR is up to date with main)`);

console.log("2. a branch on the fork");
const existing = await call("GET", `/repos/${FORK}/git/ref/heads/${BRANCH}`).catch(() => null);
if (existing) { console.log(`   already there at ${existing.object.sha}; it is reused`); }
else { await call("POST", `/repos/${FORK}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: head.object.sha }); console.log("   created"); }

console.log("3. the entry, and only the entry");
const committed = await call("PUT", `/repos/${FORK}/contents/${ENTRY}`, {
  message: `Add superpenshine/dsh-openviking-su\n\nSeveral OpenViking accounts for dsh-memory-plugin, one per conversation.`,
  content: Buffer.from(content, "utf8").toString("base64"),
  branch: BRANCH,
});
console.log(`   committed ${ENTRY} at ${committed.commit.sha}`);

console.log("4. the pull request");
const title = "Add superpenshine/dsh-openviking-su";
const body = [
  "Adds one entry: `data/plugins/superpenshine__dsh-openviking-su.yml`.",
  "",
  "**What it is.** A DeepSeek Harness plugin for use with [`@openviking/dsh-memory-plugin`](https://www.npmjs.com/package/@openviking/dsh-memory-plugin) 1.0, which speaks as a single OpenViking account. This plugin keeps several tokens in Settings and lets each conversation choose one from a dropdown under the composer, so its messages are filed, and its memory recalled, under that account.",
  "",
  "**Where to look.**",
  "- The Settings page and the composer dropdown: `lib/client.js`.",
  "- A conversation's requests sent as its account: `lib/fetch-router.js`, reached from `lib/index.js`.",
  "- One MCP proxy per stored token, and only that account's tools shown to the conversation: `lib/mcp.js`, `lib/index.js`.",
  "",
  "**Install.** `dsh plugin add dsh-openviking-su` — on npm as [`dsh-openviking-su@0.2.0`](https://www.npmjs.com/package/dsh-openviking-su/v/0.2.0); it declares `@openviking/dsh-memory-plugin` as a peer, `>=1.0.0 <2.0.0-0`.",
  "",
  "**Category.** `memory`.",
  "",
  "The repository is under a day old; I understand the age check will go green on its own once it is.",
].join("\n");
const pr = await call("POST", `/repos/${UPSTREAM}/pulls`, { title, head: `${OWNER}:${BRANCH}`, base: "main", body, maintainer_can_modify: true });
console.log(`   #${pr.number}  ${pr.html_url}`);
console.log(`   changed files: ${pr.changed_files}   additions: ${pr.additions}   deletions: ${pr.deletions}`);
