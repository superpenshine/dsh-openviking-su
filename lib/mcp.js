import { createHash } from "node:crypto";

/** The dmp proxy dmp itself starts, and the serverName it uses. */
export const DEFAULT_SERVER_NAME = "openviking";

/** Public tool name prefix of one MCP server, as DSH publishes it. */
const toolPrefix = (serverName) => `mcp__${serverName}__`;

/** serverName rule enforced by dsh-mcp-client. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * The serverName of the MCP proxy that speaks as one token.
 *
 * The id is part of the name, so two tokens never share a proxy. Characters
 * the rule forbids, and over-long ids, are folded into a short stable hash, so
 * distinct ids still get distinct names.
 *
 * @param id - token id.
 * @returns a serverName that satisfies the mcp-client rule.
 */
export function serverNameFor(id) {
  const safe = String(id).replace(/[^A-Za-z0-9_-]/g, "_");
  if (safe === id && safe.length <= 32 - DEFAULT_SERVER_NAME.length - 1) return `${DEFAULT_SERVER_NAME}_${safe}`;
  const digest = createHash("sha256").update(String(id)).digest("hex").slice(0, 12);
  return `${DEFAULT_SERVER_NAME}_${digest}`;
}

/**
 * Build the dsh-mcp-client config that starts one proxy speaking as a token.
 *
 * Everything but the identity comes from dmp's own proxy config, so both
 * proxies reach the same server the same way.
 *
 * @param token - the token record.
 * @param dmpConfig - the mcp-client config dmp started its own proxy with.
 * @param baseUrl - the server the account's token was verified on, when the
 *   user chose one other than dmp's. A proxy reads its server from
 *   OPENVIKING_URL in its environment at start, so this is the only moment to
 *   tell it. Left out, it talks to dmp's server as dmp's own proxy does.
 * @returns the config for this token's proxy.
 */
export function proxyConfigFor(token, dmpConfig, baseUrl) {
  const server = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : "";
  const env = {
    ...(dmpConfig.env ?? {}),
    OPENVIKING_CREDENTIAL_SOURCE: "env",
    OPENVIKING_API_KEY: token.token,
    OPENVIKING_ACCOUNT: token.account ?? "",
    OPENVIKING_USER: token.user ?? "",
  };
  if (server) env.OPENVIKING_URL = server;
  return {
    transport: "stdio",
    serverName: serverNameFor(token.id),
    command: dmpConfig.command,
    args: [...(dmpConfig.args ?? [])],
    env,
    ...(dmpConfig.cwd ? { cwd: dmpConfig.cwd } : {}),
    toolCallTimeoutMs: dmpConfig.toolCallTimeoutMs,
  };
}

/**
 * Every account's proxy except the current one.
 *
 * @param current - the serverName the conversation uses.
 * @param serverNames - every serverName that is running.
 * @returns the serverNames whose tools the conversation must not see.
 */
export function foreignServerNames(current, serverNames) {
  return serverNames.filter((name) => name !== current);
}

/**
 * Decide which tools a conversation may use, per account.
 *
 * DSH's `tools.restrict` names concrete tools and must be called through the
 * conversation's own context. It returns a lifter, so switching accounts is
 * "lift the old restriction, add the new one". Tools that are not registered
 * yet cannot be named; the caller re-applies the gate when they appear.
 */
export function createToolGate(tools, listToolNames = () => []) {
  let current;
  let lift;

  const apply = (serverNames) => {
    const names = listToolNames();
    const deny = serverNames.flatMap((server) => names.filter((name) => name.startsWith(toolPrefix(server))));
    lift?.();
    lift = undefined;
    if (deny.length === 0) return;
    lift = tools.restrict({ deny });
  };

  return {
    /**
     * Show only the current account's OpenViking tools.
     *
     * @param serverName - the account the conversation uses.
     * @param allServerNames - every account's serverName, the default account's first.
     * @param options - `force` recomputes the hidden tools for an unchanged
     *   account, for after another account's proxy finished registering.
     * @returns whether anything is hidden now.
     */
    showOnly(serverName, allServerNames, { force = false } = {}) {
      if (serverName === current && !force) return lift !== undefined;
      current = serverName;
      apply(foreignServerNames(serverName, allServerNames));
      return lift !== undefined;
    },

    /** Lift the restriction, leaving every tool visible. */
    reset() {
      current = undefined;
      lift?.();
      lift = undefined;
    },
  };
}

/**
 * Whether a token is the one dmp's own proxy already speaks as.
 *
 * dmp starts the "openviking" proxy with the token from ovcli.conf. A stored
 * token equal to that one needs no proxy of its own: it would only be a
 * second process serving the same tools under the same identity, and the
 * default conversation uses dmp's.
 *
 * The comparison is by TOKEN, deliberately not by account name. Two tokens
 * can name the same account and still be different credentials, with
 * different roles; letting one ride on dmp's proxy would quietly send the
 * other. So a token for the default account that is not dmp's own token does
 * get its own proxy, and the tools are published under its own serverName.
 *
 * @param token - a stored token.
 * @param dmpConfig - the config template carrying dmp's identity in `env`.
 * @returns whether dmp's proxy already speaks as this exact token.
 */
export function isDefaultAccount(token, dmpConfig) {
  const own = dmpConfig?.env?.OPENVIKING_API_KEY;
  return typeof own === "string" && own !== "" && own === token?.token;
}

/**
 * Start one MCP proxy per token and keep the set in step with the token list.
 *
 * The default account's token is left to dmp's own proxy and never gets one
 * here (see {@link isDefaultAccount}).
 *
 * @param ctx - a context with a `plugin` method (Cordis), used to mount dsh-mcp-client.
 * @param dmpConfig - the mcp-client config dmp started its own proxy with.
 * @param mcpClient - the dsh-mcp-client plugin to mount.
 * @param serverOf - answers the server the accounts' tokens were verified on
 *   (dmp's when the user chose none). Read at each sync, because a proxy takes
 *   its server from its environment at start and cannot be moved afterwards.
 * @returns handles to reconcile and shut the proxies down.
 */
export function installProxies(ctx, dmpConfig, mcpClient, serverOf = () => undefined) {
  const running = new Map();
  /** The server the running proxies were started for; undefined before any. */
  let runningFor;

  return {
    /** @returns the serverNames currently running. */
    serverNames() {
      return [...running.keys()].map(serverNameFor);
    },

    /**
     * Start proxies for new tokens and stop the ones whose token is gone.
     * Tokens that are still listed keep their running proxy — unless the
     * server changed, when every proxy is started again on the new one: they
     * would otherwise go on querying the old server with the tokens.
     *
     * @param tokens - the current token list.
     * @param baseUrl - the server the tokens are verified on. Left out, the
     *   one `serverOf` answers is used.
     * @returns the running handles, by token id.
     */
    async sync(tokens, baseUrl = serverOf()) {
      const server = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") || undefined : baseUrl || undefined;
      const wanted = new Map(
        tokens
          .filter((token) => !isDefaultAccount(token, dmpConfig))
          .map((token) => [token.id, token]),
      );
      const moved = running.size > 0 && server !== runningFor;
      for (const [id, handle] of running) {
        if (!moved && wanted.has(id)) continue;
        running.delete(id);
        await handle.dispose?.();
      }
      for (const [id, token] of wanted) {
        if (running.has(id)) continue;
        const fiber = ctx.plugin(mcpClient, proxyConfigFor(token, dmpConfig, server));
        running.set(id, {
          dispose: async () => {
            running.delete(id);
            await fiber.dispose?.();
          },
        });
      }
      runningFor = server;
      return new Map(running);
    },

    /** Stop every proxy this module started. */
    async dispose() {
      for (const handle of running.values()) await handle.dispose?.();
      running.clear();
    },
  };
}
