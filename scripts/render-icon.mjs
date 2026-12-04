// Render icon.svg at the sizes it is actually shown at, on a light and a dark
// ground, so that it can be looked at before it ships. Uses the Edge/Chrome
// that is already on the machine through a headless screenshot.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const root = join(import.meta.dirname, "..");
const icon = join(root, "icon.svg");
if (!existsSync(icon)) { console.error("no icon.svg at the repository root"); process.exit(1); }
const svg = readFileSync(icon, "utf8");
const out = join(process.env.TEMP, "ovsu-icon-preview");
mkdirSync(out, { recursive: true });

const page = (bg, scale, name) => {
  const html = `<!doctype html><html><body style="margin:0;background:${bg};width:${24 * scale}px;height:${24 * scale}px">
  <div style="width:${24 * scale}px;height:${24 * scale}px;color-scheme:${bg === "#fff" ? "light" : "dark"}">${svg.replace(/<\?xml[^>]*>/, "")}</div>
  </body></html>`;
  const f = join(out, `${name}.html`);
  writeFileSync(f, html);
  return f;
};
const browser = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find(existsSync);
if (!browser) { console.error("no Edge/Chrome found to render with"); process.exit(1); }
for (const [bg, tone] of [["#ffffff", "light"], ["#1e1e1e", "dark"]]) {
  for (const scale of [1, 4, 8]) {
    const html = page(bg, scale, `${tone}-${scale}`);
    const png = join(out, `${tone}-${scale}x.png`);
    try {
      execFileSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--screenshot=${png}`, `--window-size=${24 * scale},${24 * scale}`, "--default-background-color=00000000", `file:///${html.replaceAll("\\", "/")}`], { stdio: "ignore", timeout: 30000 });
      console.log(`rendered ${tone} ${scale}x -> ${png}`);
    } catch (e) { console.log(`could not render ${tone} ${scale}x: ${e.message.split("\n")[0]}`); }
  }
}
