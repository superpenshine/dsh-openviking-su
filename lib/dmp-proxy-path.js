/**
 * Where dmp's MCP proxy script is.
 *
 * In its own module because it needs nothing that exists only inside DSH: the
 * package.json dmp exports, and the file system. So it can be imported, and
 * checked on a real installation, from plain Node. mcp-dsh.js imports DSH's MCP
 * bridge on top of it, which resolves only inside DSH.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** The one file of dmp this plugin launches. */
const DMP_PROXY = "servers/mcp-proxy.mjs";

/** What dmp exports that lets another package locate it: its package.json. */
const DMP_PACKAGE = "@openviking/dsh-memory-plugin/package.json";

/**
 * The absolute path of dmp's proxy script.
 *
 * Resolved from dmp's package root, which dmp exposes by exporting its
 * package.json, so nothing else about dmp's file layout is assumed.
 *
 * It is resolved FROM THE PROFILE's package.json, not from this file. A plugin
 * linked into the profile from elsewhere (a `link:` install, as during
 * development) has its real path outside the profile, and Node walks up from
 * the importing file to find node_modules: from the real path that never
 * reaches the profile's. The profile is where dmp is installed.
 *
 * @param profilePackage - absolute path of the profile's package.json.
 * @returns the proxy script's absolute path.
 * @throws when dmp is not installed, or has no proxy script.
 */
export function dmpProxyPath(profilePackage) {
  if (typeof profilePackage !== "string" || profilePackage === "") {
    throw new Error("the profile directory is unknown, so dsh-memory-plugin cannot be located");
  }
  const resolve = createRequire(profilePackage);
  let packageJson;
  try {
    packageJson = resolve.resolve(DMP_PACKAGE);
  } catch (error) {
    throw new Error(`dsh-memory-plugin is not installed in ${dirname(profilePackage)} (${error?.code ?? error?.message ?? error})`);
  }
  const dmpRoot = dirname(packageJson);
  const proxy = join(dmpRoot, ...DMP_PROXY.split("/"));
  if (!existsSync(proxy)) {
    throw new Error(`dsh-memory-plugin has no ${DMP_PROXY} (looked in ${dmpRoot})`);
  }
  return proxy;
}
