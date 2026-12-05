// How long do merged pull requests in this catalog wait between their CI
// going green and a maintainer merging them? Answered from the repository's
// own records: the recently merged pull requests, each with the time its
// "Submission gate" last succeeded and the time it was merged.
//
// usage: node measure-catalog-merge.mjs <github token> [how many merged PRs to read, default 40]
const token = process.argv[2];
const count = Number(process.argv[3] ?? 40);
if (!token) { console.error("no token given"); process.exit(2); }
const API = "https://api.github.com/repos/awesome-dsh-plugin/awesome-dsh-plugin";
const H = { Authorization: `Bearer ${token}`, "User-Agent": "dsh-openviking-su", Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
const get = async (path) => {
  const res = await fetch(`${API}${path}`, { headers: H });
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${(await res.text()).split("\n")[0]}`);
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (remaining !== null && Number(remaining) < 30) throw new Error(`rate limit nearly spent (${remaining} left)`);
  return res.json();
};

console.log(`reading the ${count} most recently merged pull requests…`);
const merged = [];
for (let page = 1; merged.length < count && page <= 5; page++) {
  const batch = await get(`/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
  for (const pr of batch) if (pr.merged_at) merged.push(pr);
  if (batch.length < 100) break;
}
const sample = merged.slice(0, count);

const rows = [];
for (const pr of sample) {
  const runs = await get(`/commits/${pr.head.sha}/check-runs?per_page=50`);
  const gate = runs.check_runs.find((c) => c.name === "Submission gate");
  const check = runs.check_runs.find((c) => c.name === "check");
  const greenAt = gate?.conclusion === "success" ? Date.parse(gate.completed_at) : NaN;
  const created = Date.parse(pr.created_at), mergedAt = Date.parse(pr.merged_at);
  rows.push({
    number: pr.number,
    created, greenAt, mergedAt,
    gate: gate?.conclusion ?? "(none)",
    check: check?.conclusion ?? "(none)",
    comments: pr.comments + pr.review_comments,
    waitGreenToMerge: greenAt ? (mergedAt - greenAt) / 3600e3 : NaN,
    waitCreateToMerge: (mergedAt - created) / 3600e3,
  });
}

const fmt = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const h = (x) => (Number.isFinite(x) ? x.toFixed(1) : "  -  ");
console.log("\n   PR    created          CI green         merged           green->merge(h)  open->merge(h)  comments");
for (const r of rows) console.log(`  #${String(r.number).padEnd(6)} ${fmt(r.created)}  ${Number.isFinite(r.greenAt) ? fmt(r.greenAt) : "(no green gate)"}  ${fmt(r.mergedAt)}   ${h(r.waitGreenToMerge).padStart(8)}       ${h(r.waitCreateToMerge).padStart(8)}       ${r.comments}`);

const stat = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return "(none measurable)";
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return `min ${s[0].toFixed(1)}h  median ${q(0.5).toFixed(1)}h  75% ${q(0.75).toFixed(1)}h  max ${s[s.length - 1].toFixed(1)}h   (n=${s.length})`;
};
console.log(`\nCI green -> merged : ${stat(rows.map((r) => r.waitGreenToMerge))}`);
console.log(`opened   -> merged : ${stat(rows.map((r) => r.waitCreateToMerge))}`);
const noGreen = rows.filter((r) => !Number.isFinite(r.greenAt));
if (noGreen.length) console.log(`\n${noGreen.length} merged PR(s) had no green "Submission gate" on their final commit (gate conclusion: ${[...new Set(noGreen.map((r) => r.gate))].join(", ")}; check: ${[...new Set(noGreen.map((r) => r.check))].join(", ")}) — merged by a maintainer regardless.`);
const newest = rows.map((r) => r.mergedAt).sort((a, b) => b - a)[0];
console.log(`most recent merge in the sample: ${fmt(newest)} UTC`);
