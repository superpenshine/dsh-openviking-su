/**
 * The pieces needed to start one OpenViking MCP proxy per account inside DSH.
 *
 * Two of them exist only inside DSH:
 *
 *  - `@deepseek-ai/dsh-mcp-client`, the in-box MCP bridge. This plugin declares
 *    it as a peer dependency, the way dsh does, and DSH supplies it from its
 *    installation. Importing it by bare name is the supported route.
 *  - dmp's proxy script, `servers/mcp-proxy.mjs`. It is located from dmp's
 *    package root, which dmp exposes by exporting its package.json, so nothing
 *    else about dmp's file layout is assumed.
 *
 * A proxy takes its identity from OPENVIKING_* in its environment (see
 * proxyConfigFor) and everything else from the OpenViking server, so no part of
 * dmp's own proxy configuration is needed here.
 */
import { join } from "node:path";
import * as mcpClient from "@deepseek-ai/dsh-mcp-client";
import { dmpProxyPath } from "./dmp-proxy-path.js";

/**
 * The mcp-client plugin and the config template the per-account proxies
 * derive from.
 *
 * @param defaultIdentity - the identity dmp's own proxy speaks as, from dmp's
 *   runtime config: `{ apiKey, account, user }`. It goes into the template's
 *   `env` only so that `isDefaultAccount` can tell the default account's
 *   token from the others; a proxy's own env is built per token by
 *   `proxyConfigFor` and never inherits these values.
 * @param profileDir - the plugin profile's directory, where dmp is installed.
 * @returns `mcpClient` to mount, and `dmpConfig` describing how the proxy is
 *   launched. The identity is filled in per token by `proxyConfigFor`.
 * @throws when dmp is not installed, or has no proxy script.
 */
export function mcpPieces(defaultIdentity, profileDir) {
  return {
    mcpClient,
    dmpConfig: {
      transport: "stdio",
      command: process.execPath,
      args: [dmpProxyPath(join(profileDir, "package.json"))],
      env: {
        // In DSH Desktop, process.execPath is Electron's own executable: this
        // makes it run the proxy script as Node rather than start a second
        // Desktop instance. The same as dmp does for its proxy.
        ELECTRON_RUN_AS_NODE: "1",
        // the default identity, for isDefaultAccount (see above)
        OPENVIKING_API_KEY: defaultIdentity?.apiKey ?? "",
        OPENVIKING_ACCOUNT: defaultIdentity?.account ?? "",
        OPENVIKING_USER: defaultIdentity?.user ?? "",
      },
    },
  };
}
