// Solve the icon's layout instead of guessing at it: find the mark's scale and
// offset, and the letters' size and position, so that
//   - each letter's cap height is half the triangle's height,
//   - the letters sit a fixed gap to the right of the mark,
//   - the two are vertically centred on each other,
//   - and the whole thing is centred inside 24 x 24 with a margin.
// The numbers come out of the mark's own path, read from dmp's icon.
const d = "M20.5 84H31L70 16.45H67ZM37 84 76 16.45V84Z";
const nums = (s) => s.match(/-?\d+(\.\d+)?/g).map(Number);
// Parse by command letters: H and V take ONE number, M and L a pair. Pairing
// the numbers up in order slips by one from the first H on, and the mark then
// measures wider and shorter than it is.
function pointsOf(path) {
  const pts = [];
  let x = 0, y = 0;
  for (const [, cmd, args] of path.matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
    const n = nums(args);
    if (cmd === "M" || cmd === "L") { for (let i = 0; i + 1 < n.length; i += 2) { x = n[i]; y = n[i + 1]; pts.push([x, y]); } }
    else if (cmd === "H") { for (const v of n) { x = v; pts.push([x, y]); } }
    else if (cmd === "V") { for (const v of n) { y = v; pts.push([x, y]); } }
  }
  return pts;
}
const shapes = d.split(/Z/).filter((s) => s.trim()).map(pointsOf);
const allX = shapes.flat().map((p) => p[0]), allY = shapes.flat().map((p) => p[1]);
// The mark's own box in its path's units. Its x does not start at 0 (the path
// begins at x 20.5), so after `scale(s) translate(tx)` its left edge is at
// tx + minX * s, not at tx: the translate is where the path's ORIGIN goes,
// not where the mark's edge goes. Laying out from tx alone put the mark 3.7
// to the right of where it was meant to be, under the letters.
const minX = Math.min(...allX), maxX = Math.max(...allX);
const minY = Math.min(...allY), maxY = Math.max(...allY);
const markW = maxX - minX;
const markH = maxY - minY;
// the triangle is the second shape; its height is the mark's, both slope to the same lines
const triY = shapes[1].map((p) => p[1]);
const triH = Math.max(...triY) - Math.min(...triY);

const CAP = 0.72;                                   // bold Helvetica cap height / font-size
const ADV = { S: 0.667, U: 0.722 };                 // bold Helvetica cap advance, in em
const GAP = 0.9, MARGIN = 0.6;                      // in the 24-unit canvas

// letters' cap height = triH * s / 2, and the letters' width follows from the font size
const lettersWidth = (capH) => (ADV.S + ADV.U) * (capH / CAP);
// total width = mark's width at scale s + gap + letters' width; solve for s so it fills 24 - 2*margin
let s = 1;
for (let i = 0; i < 60; i++) {
  const capH = (triH * s) / 2;
  const total = markW * s + GAP + lettersWidth(capH);
  s *= (24 - 2 * MARGIN) / total;
}
const capH = (triH * s) / 2;
const fontSize = capH / CAP;
const total = markW * s + GAP + lettersWidth(capH);
// where the mark's EDGE has to end up, then the translate that puts it there
const markLeftEdge = (24 - total) / 2;
const markTopEdge = (24 - markH * s) / 2;
const tx = markLeftEdge - minX * s;
const ty = markTopEdge - minY * s;
const textX = markLeftEdge + markW * s + GAP;
const markMiddle = markTopEdge + (markH * s) / 2;
const baseline = markMiddle + capH / 2;               // <text y> is the baseline

console.log(`mark: scale ${s.toFixed(3)}, translate (${tx.toFixed(2)}, ${ty.toFixed(2)})`);
console.log(`      spans x ${markLeftEdge.toFixed(2)} .. ${(markLeftEdge + markW * s).toFixed(2)}, y ${markTopEdge.toFixed(2)} .. ${(markTopEdge + markH * s).toFixed(2)}`);
console.log(`      triangle height ${(triH * s).toFixed(2)}`);
console.log(`letters: font-size ${fontSize.toFixed(2)}, x ${textX.toFixed(2)}, baseline y ${baseline.toFixed(2)}`);
console.log(`      cap height ${capH.toFixed(2)}  (= half the triangle: ${(triH * s / 2).toFixed(2)})`);
console.log(`      span x ${textX.toFixed(2)} .. ${(textX + lettersWidth(capH)).toFixed(2)}   (must be <= ${24 - MARGIN})`);
console.log(`      middle y ${(baseline - capH / 2).toFixed(2)} vs the mark's middle ${markMiddle.toFixed(2)}`);
console.log(`\nSVG lines:`);
console.log(`  <path class="openviking-mark" transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(3)})" d="${d}"/>`);
console.log(`  <text class="su-letters" x="${textX.toFixed(2)}" y="${baseline.toFixed(2)}" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="${fontSize.toFixed(2)}">SU</text>`);
