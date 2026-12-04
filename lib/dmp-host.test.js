import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { join } from "node:path";
import { dmpHostUrl } from "./dmp-host.js";

/**
 * Reaching dmp's host object, checked against the real installation: this is
 * the one import the whole adaptation hangs on, and it fails silently if the
 * URL is even one character from dmp's own — the plugin would then wrap a
 * copy dmp never calls, and every conversation would quietly go as dmp.
 *
 * dmp's host.mjs imports DSH's own `@deepseek-ai/dsh-llm`, which resolves only
 * inside DSH. The two helpers it takes from there are used only when dmp emits
 * a message to the model, which loading the object never does, so a stand-in
 * with just those two names lets the real host.mjs be loaded here. The
 * installing of it is a resolve hook: it has to be in place before the first
 * import, so it is registered at the top of this file when the test runs
 * outside DSH.
 */

const fromDsh = Boolean(process.env.OVSU_TYPERT_DIR);
if (fromDsh) {
  // stand-ins for what host.mjs names off dsh-llm
  const standIn = "data:text/javascript," + encodeURIComponent(
    "export function createUserMessage(){return {}};export function boundContextSummary(t){return t;}export class BlockAssembler{constructor(){this.blocks=()=>[];}push(){}}",
  );
  const { registerHooks } = await import("node:module");
  registerHooks({ resolve(specifier, context, next) { return specifier === "@deepseek-ai/dsh-llm" ? { url: standIn, shortCircuit: true } : next(specifier, context); } });
}

const profilePackage = join(process.env.USERPROFILE, ".dsh", "profiles", "desktop", "package.json");
/** Resolves bare specifiers from the profile, as a plugin installed there does. */
const fromProfile = (specifier) => pathToFileURL(createRequire(profilePackage).resolve(specifier)).href;

test("dmpHostUrl is dmp's own host.mjs, resolved the way dmp's import resolves it", (t) => {
  let url;
  try { url = dmpHostUrl(fromProfile); } catch (error) {
    if (/not installed/.test(error.message)) { t.skip("dsh-memory-plugin is not installed in the desktop profile"); return; }
    throw error;
  }
  assert.match(url, /@openviking[/\\]dsh-memory-plugin[/\\]host\.mjs$/, "not dmp's host.mjs");
  assert.equal(new URL(url).search, "", "a query string would make it a second module instance");
  // and it is what dmp's own `import host from "./host.mjs"` resolves to:
  // the same file its package.json sits next to
  const pkg = pathToFileURL(createRequire(profilePackage).resolve("@openviking/dsh-memory-plugin/package.json"));
  assert.equal(new URL("./host.mjs", pkg).href, url);
});

test("loadDmpHost returns the object dmp runs its events through", async (t) => {
  if (!fromDsh) { t.skip("set OVSU_TYPERT_DIR to load dmp's host.mjs, which imports DSH's own dsh-llm"); return; }
  const { loadDmpHost } = await import("./dmp-host.js");
  let host;
  try { host = await loadDmpHost(fromProfile); } catch (error) {
    if (/not installed|needs dmp 1.0/.test(error.message)) { t.skip(error.message); return; }
    throw error;
  }
  assert.equal(host.id, "dsh");
  assert.equal(typeof host.read, "function", "runStage calls host.read; without it there is nothing to wrap");
  assert.ok(host.events && "session/event" in host.events, "the session/event mapping dmp's listeners run on");
});

test("the same object comes back on a second load: one instance per URL", async (t) => {
  if (!fromDsh) { t.skip("set OVSU_TYPERT_DIR to load dmp's host.mjs"); return; }
  const { loadDmpHost } = await import("./dmp-host.js");
  const [a, b] = await Promise.all([loadDmpHost(fromProfile), loadDmpHost(fromProfile)]);
  assert.equal(a, b, "two loads gave two objects; the plugin must only ever wrap the one dmp uses");
});

test("says so plainly when dmp is not installed", () => {
  const none = () => { throw Object.assign(new Error("Cannot find package"), { code: "ERR_MODULE_NOT_FOUND" }); };
  assert.throws(() => dmpHostUrl(none), /dsh-memory-plugin is not installed \(ERR_MODULE_NOT_FOUND\)/);
});

test("loadDmpConfig is dmp's own resolved config: the account its proxy speaks as", async (t) => {
  // dmp 1.0 keeps its identity in a closure; this is the one honest way to
  // learn it, and it needs no DSH-only package, so it runs here for real.
  const { loadDmpConfig } = await import("./dmp-host.js");
  let config;
  try { config = await loadDmpConfig(fromProfile); } catch (error) {
    if (/not installed|needs dmp 1.0/.test(error.message)) { t.skip(error.message); return; }
    throw error;
  }
  assert.match(config.baseUrl, /^https?:\/\//, "the server dmp talks to");
  assert.equal(typeof config.apiKey, "string", "the key dmp sends");
  assert.equal(typeof config.account, "string");
  assert.equal(typeof config.user, "string");
});
