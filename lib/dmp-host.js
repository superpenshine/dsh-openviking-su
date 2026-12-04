/**
 * dmp's host object, the one its own code uses.
 *
 * dsh-memory-plugin 1.0 runs every event through `runStage(host, …)`, where
 * `host` is the default export of its `host.mjs`. A plugin that wants to see
 * those events has to wrap that very object — and to get the very object, not
 * a second copy of it, the import must resolve to the URL dmp's own
 * `import host from "./host.mjs"` resolves to. ESM keeps one module instance
 * per resolved URL: one character off (a query string, an unresolved symlink,
 * another separator) and the plugin is wrapping something dmp never calls.
 *
 * dmp's `exports` names only its entry, package.json and locale, so
 * `@openviking/dsh-memory-plugin/host.mjs` cannot be imported by name. What is
 * exported is the package.json, and dmp's own relative import resolves against
 * exactly that file's URL — so resolving `./host.mjs` from the package.json's
 * URL yields the one true URL, whichever directory dmp is really installed in
 * (pnpm links it elsewhere) and however the plugin itself was installed.
 */

/** What dmp exports that locates it. */
const DMP_PACKAGE = "@openviking/dsh-memory-plugin/package.json";

/**
 * The URL of dmp's host.mjs, as dmp's own import resolves it.
 *
 * @param resolvePackage - resolves a bare package specifier to a URL;
 *   `import.meta.resolve` from the plugin, or a `createRequire(...).resolve`
 *   wrapped in `pathToFileURL` when the plugin is linked in from elsewhere
 *   and must resolve from the profile instead.
 * @returns the absolute URL of host.mjs.
 * @throws when dmp is not installed.
 */
export function dmpHostUrl(resolvePackage) {
  let packageUrl;
  try {
    packageUrl = resolvePackage(DMP_PACKAGE);
  } catch (error) {
    throw new Error(`dsh-memory-plugin is not installed (${error?.code ?? error?.message ?? error})`);
  }
  // the same resolution dsh's own "./host.mjs" performs, from the same file
  return new URL("./host.mjs", packageUrl).href;
}

/**
 * Import dmp's host object — the instance dmp itself uses.
 *
 * @param resolvePackage - as for {@link dmpHostUrl}.
 * @returns dmp's host object (the default export of its host.mjs).
 */
export async function loadDmpHost(resolvePackage) {
  const url = dmpHostUrl(resolvePackage);
  const module = await import(url);
  if (module.default === undefined || typeof module.default?.read !== "function") {
    throw new Error(`dsh-memory-plugin's host.mjs at ${url} has no host object; this plugin needs dmp 1.0 or later`);
  }
  return module.default;
}

/**
 * dmp's own configuration, resolved by dmp's own resolver.
 *
 * dmp 1.0 resolves its identity inside its closure and exports nothing that
 * reveals it. But `config.mjs`, which holds `resolveConfig`, sits next to the
 * package.json dmp does export, and is loaded the same way host.mjs is. What
 * comes back is exactly what dmp boots with — the account its own proxy speaks
 * as, and the server it talks to — without this plugin re-reading ovcli.conf
 * and possibly reading it differently.
 *
 * Unlike host.mjs this module imports nothing that exists only inside DSH, so
 * it loads anywhere dmp is installed.
 *
 * @param resolvePackage - as for {@link dmpHostUrl}.
 * @returns dmp's config: `{ baseUrl, apiKey, account, user, … }`.
 * @throws when dmp is not installed, or has no resolver.
 */
export async function loadDmpConfig(resolvePackage) {
  const url = new URL("./config.mjs", dmpHostUrl(resolvePackage)).href;
  const module = await import(url);
  if (typeof module.resolveConfig !== "function") {
    throw new Error(`dsh-memory-plugin's config.mjs at ${url} has no resolveConfig(); this plugin needs dmp 1.0 or later`);
  }
  return module.resolveConfig({});
}
