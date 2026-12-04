// Check icon.svg's geometry numerically, since the picture cannot be looked at
// here: is each letter half the height of the triangle beside it, do the mark
// and the letters stay clear of each other, and is everything inside 24x24?
//
// The mark's path is parsed by its command letters. H and V take ONE number
// (x, or y), M and L take a pair; a parser that just pairs numbers up in
// order slips by one from the first H on, and every coordinate after it is
// wrong. That slip is why the first version of this check disagreed with the
// layout it was checking.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const nums = (s) => s.match(/-?\d+(\.\d+)?/g).map(Number);

/** Expand an SVG path of M/L/H/V/Z, straight lines only, into its points. */
function pointsOf(d) {
  const pts = [];
  let x = 0, y = 0;
  for (const [, cmd, args] of d.matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
    const n = nums(args);
    if (cmd === "M" || cmd === "L") { for (let i = 0; i + 1 < n.length; i += 2) { x = n[i]; y = n[i + 1]; pts.push([x, y]); } }
    else if (cmd === "H") { for (const v of n) { x = v; pts.push([x, y]); } }
    else if (cmd === "V") { for (const v of n) { y = v; pts.push([x, y]); } }
    // Z closes the shape; the closing edge adds no new point
  }
  return pts;
}

const svg = readFileSync(join(import.meta.dirname, "..", "icon.svg"), "utf8");
const markMatch = svg.match(/class="openviking-mark"[^>]*transform="([^"]+)"[^>]*d="([^"]+)"/);
const t = markMatch[1].match(/translate\(([-\d.]+)\s+([-\d.]+)\)\s*scale\(([-\d.]+)\)/);
const [tx, ty, S] = [+t[1], +t[2], +t[3]];
// transform="translate(..) scale(..)": scale is applied to the point first
const xf = ([x, y]) => [x * S + tx, y * S + ty];
const shapes = markMatch[2].split(/Z/).filter((s) => s.trim()).map(pointsOf);
const all = shapes.flat().map(xf);
const tri = shapes[1].map(xf);
const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
const markLeft = Math.min(...xs), markRight = Math.max(...xs);
const markTop = Math.min(...ys), markBottom = Math.max(...ys);
const triTop = Math.min(...tri.map((p) => p[1])), triBottom = Math.max(...tri.map((p) => p[1]));
const triHeight = triBottom - triTop;

const text = svg.match(/<text[^>]*x="([-\d.]+)"[^>]*y="([-\d.]+)"[^>]*font-size="([-\d.]+)"[^>]*>([^<]*)</);
const [lx, baseline, fontSize] = [+text[1], +text[2], +text[3]];
const capHeight = fontSize * 0.72;                   // bold Helvetica caps
const lettersWidth = (0.667 + 0.722) * fontSize;     // S and U advance, in em
const lettersRight = lx + lettersWidth;

const checks = {
  "each letter is half the height of the triangle": Math.abs(capHeight / triHeight - 0.5) < 0.01,
  "the letters clear the mark": lx >= markRight,
  "everything is inside 24 x 24": markLeft >= 0 && markTop >= 0 && lettersRight <= 24 && markBottom <= 24 && baseline <= 24,
  "the letters are centred on the mark": Math.abs((baseline - capHeight / 2) - (markTop + markBottom) / 2) < 0.05,
};
console.log(`the mark  : x ${markLeft.toFixed(2)} .. ${markRight.toFixed(2)}, y ${markTop.toFixed(2)} .. ${markBottom.toFixed(2)}   triangle height ${triHeight.toFixed(2)}`);
console.log(`the letters: x ${lx.toFixed(2)} .. ${lettersRight.toFixed(2)}, cap height ${capHeight.toFixed(2)}, middle y ${(baseline - capHeight / 2).toFixed(2)}`);
console.log(`gap       : ${(lx - markRight).toFixed(2)}`);
let bad = 0;
for (const [label, ok] of Object.entries(checks)) { console.log(`  ${ok ? "OK " : "NO "} ${label}`); if (!ok) bad++; }
process.exit(bad ? 1 : 0);
