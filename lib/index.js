import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { createRemoteService } from "./remote.js";
import { createTokenStore } from "./store.js";
import { probeToken } from "./identity.js";
import { readSelection, normalizeCommandArgs, COMMAND_NAME, PROJECTION_KEY } from "./selection.js";
import { installFetchRouter } from "./fetch-router.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { createToolGate, DEFAULT_SERVER_NAME, serverNameFor, installProxies } from "./mcp.js";
import { selectionProjection } from "./projection.js";
import { selectLabel } from "./labels.js";

/** Plugin identity, as the Cordis loader reports it. */
export const name = "dsh-openviking-su";

/**
 * Services this plugin reads off its context.
 *
 * Every one of them must be listed: Cordis refuses a read of a service that was
 * not injected (`cannot get property "agents" without inject`), and `?.` does
 * not help, because the context is a proxy that throws on the read itself.
 *
 *  - `commands`: the /ov-su command.
 *  - `agents`: regateAll walks the live conversations.
 *  - `tools`: the /ov-su handler falls back to it for a conversation whose
 *    own context carries none.
 *  - `sessions`: the router looks a conversation up by id to read its choice.
 *    This is DSH's own session service (`get(id)`); the browser half's
 *    `sessions` is a different service, with `binding(id)?.session`, and the
 *    two must not be confused.
 *  - `sessionProjections`: the browser half holds no log, so each
 *    conversation's choice reaches it as a projection this plugin registers
 *    here, the way DSH's own permission preset does.
 *
 * dmp is deliberately NOT listed. dmp 1.0 publishes no service to wait for (it
 * used to publish `openvikingMemory`), so listing it kept this plugin waiting
 * for a service that never came, and it never started. Whether dmp is installed
 * is checked where its host object is loaded instead.
 */
export const inject = ["commands", "agents", "tools", "sessions", "sessionProjections"];

/** Module that publishes the Remote service; loaded lazily so tests can skip it. */
const REMOTE_SERVICE_MODULE = "./remote-service.js";
/** Module that reaches the MCP bridge and dmp's proxy script; they resolve only inside DSH. */
const MCP_MODULE = "./mcp-dsh.js";
/** Module that reaches dmp's host object; it imports DSH's own packages, so it resolves only inside DSH. */
const DMP_HOST_MODULE = "./dmp-host.js";
/** Module that supplies the schema library a projection definition needs; it resolves only inside DSH. */
const SCHEMA_MODULE = "./schema-dsh.js";

/** The remote methods the browser half may call. */
export const REMOTE_METHODS = ["list", "probe", "save", "rename", "deleteToken", "getServer", "setServer"];

/** The slash command through which a conversation chooses its account. Defined in selection.js: the name is part of what a conversation stores. */
export { COMMAND_NAME };

/**
 * The OpenViking server used when neither this plugin nor dmp names one: the
 * address dsh-memory-plugin itself defaults to.
 */
const DEFAULT_BASE_URL = "http://127.0.0.1:1933";

/** The router this plugin installed, while it is loaded: what the tests look at. */
let routerHandle;

/**
 * The router this plugin installed, for tests to look at.
 *
 * @returns the router handles, or undefined when the plugin is not loaded.
 */
export function routerOf() {
  return routerHandle;
}

/**
 * Resolve a bare package specifier from the plugin profile's own package.json.
 *
 * This plugin may be linked into the profile from elsewhere, so a specifier
 * resolved from this file would not find what is installed in the profile. The
 * profile's directory is where DSH keeps it, and Cordis provides it.
 *
 * @param ctx - the plugin's Cordis context.
 * @returns a resolver, as `loadDmpHost` wants one.
 */
function resolveFromProfile(ctx) {
  const dir = ctx.get?.("profileContext")?.dir;
  if (!dir) return (specifier) => import.meta.resolve(specifier);
  const profilePackage = pathToFileURL(join(dir, "package.json")).href;
  const resolve = createRequire(profilePackage);
  return (specifier) => pathToFileURL(resolve.resolve(specifier)).href;
}

/** Root of the DSH user directory, where the token list lives. */
function dshHome() {
  const override = process.env.DSH_HOME;
  if (typeof override === "string" && override.trim() !== "") return override.trim();
  return `${process.env.USERPROFILE ?? process.env.HOME}/.dsh`;
}

/**
 * The remote methods a published service exposes.
 *
 * @param service - a live service instance.
 * @returns the method markers, as DSH's protocol reports them.
 */
export async function remoteMethodsOf(service) {
  return (await import(REMOTE_SERVICE_MODULE)).remoteMethodsOf(service);
}

/**
 * Plugin body: wire the token store, the per-conversation routing, the
 * `/ov-su` command and the per-account MCP proxies together.
 *
 * @param ctx - the plugin's Cordis context.
 * @param config - plugin config.
 * @param config.tokenFile - where the token list is stored.
 * @param config.baseUrl - OpenViking server used to verify tokens.
 * @param config.mcpModule - stand-in for the module that reaches DSH's MCP
 *   bridge; tests only. In DSH the real one is imported.
 */
export function apply(ctx, config = {}) {
  const info = (message) => ctx.logger?.info?.(`[dsh-openviking-su] ${message}`);
  const warn = (message) => ctx.logger?.warn?.(`[dsh-openviking-su] ${message}`);
  // A trace of what the host half did and when. DSH keeps its own logs where
  // the user has to look for them; this one is a plain file next to the tokens,
  // so a problem on a real page can be read off directly.
  const traceFile = (config.tokenFile ?? `${dshHome()}/dsh-openviking-su/tokens.json`).replace(/tokens\.json$/, "trace.log");
  const trace = (message) => {
    const line = `${new Date().toISOString()} ${message}\n`;
    try {
      // the directory does not exist until the first token is saved, and this
      // very line is wanted before that
      mkdirSync(dirname(traceFile), { recursive: true });
      appendFileSync(traceFile, line, "utf8");
    } catch { /* the trace is a courtesy; it must never break the plugin */ }
    info(message);
  };
  trace(`apply: tokenFile=${config.tokenFile ?? "(default)"} baseUrl=${config.baseUrl ?? "(default)"}`);

  // ---- tokens -----------------------------------------------------------------
  const store = createTokenStore(config.tokenFile ?? `${dshHome()}/dsh-openviking-su/tokens.json`);
  // The server a token is verified against is settled by `serverUrlOf` below,
  // which needs dmp's configuration and so is defined after `dmp`. A function
  // is handed over rather than an address: it is only ever called from a probe,
  // and no probe can run before `apply` has returned.
  const remote = createRemoteService({
    store,
    probe: (args) => probeToken(args).then((result) => {
      trace(`probe -> ${JSON.stringify(result)}`);
      return result;
    }),
    baseUrl: () => serverUrlOf(),
    // what the plugin does with a token follows the server it was verified on
    onServerChosen: () => applyServer(),
    // and each account's proxy stands for as long as its token is stored and named
    onTokensChanged: () => mcp.sync(store.all()),
    log: trace,
  });

  // ---- dmp: its host object and its own configuration -------------------------
  // dmp 1.0 builds a fresh HTTP client per event from a config resolved inside
  // its own closure, so there is no runtime object to take over any more. Two
  // things about it are still reachable, by loading its own modules from the
  // directory its exported package.json names:
  //
  //  - config.mjs: `resolveConfig`, which is how dmp itself decides the account
  //    it speaks as. Loading it gives exactly what dmp boots with, so nothing
  //    here re-reads ovcli.conf and risks reading it differently. It needs
  //    nothing that exists only inside DSH.
  //  - host.mjs: the `host` object every event passes through. It imports DSH's
  //    own packages, so it loads only inside DSH.
  const tokensOf = (id) => store.get(id);
  const selectionOf = (session) => readSelection(session, COMMAND_NAME);
  let routing = null;
  let unloaded = false;
  const dmp = (
    // tests hand in a stand-in module; in DSH the real one is imported
    config.dmpHostModule ?? import(DMP_HOST_MODULE)
  ).then((module) => {
    const resolve = resolveFromProfile(ctx);
    // the config first: the MCP proxies need to know dmp's own token to leave
    // it alone, and that must not wait on a load that can only work inside DSH
    const ready = Promise.resolve(module.loadDmpConfig?.(resolve)).catch((error) => {
      if (!unloaded) trace(`dmp config NOT available: ${error?.message ?? error}`);
      return null;
    });
    return {
      config: ready,
      host: ready.then(() => module.loadDmpHost(resolve)),
    };
  }).catch((error) => {
    // the module itself would not load: there is no dmp to ask, and the rest of
    // the plugin must still work, on the fallback address
    if (!unloaded) trace(`dmp NOT available: ${error?.message ?? error}`);
    return { config: Promise.resolve(null), host: Promise.reject(error) };
  });
  /** @returns dmp's configuration once it has arrived (null when there is none). */
  const dmpConfigOf = () => dmp.then((loaded) => loaded.config);
  /**
   * dmp's own server: the one it is configured to talk to, and always sends to.
   *
   * It is what tells a dmp request apart from any other, and it does not move
   * when the user chooses another server for the accounts.
   *
   * @returns dmp's base URL, or the address dsh-memory-plugin itself defaults to.
   */
  const dmpServerUrlOf = async () => (await dmpConfigOf())?.baseUrl ?? DEFAULT_BASE_URL;
  /**
   * The server the stored tokens are verified against.
   *
   * The user's choice from Settings once they have made one — a token is only
   * good for the server that issued it, so the choice is stored with them and
   * survives a restart. Until then, wherever dmp is configured to talk to.
   *
   * The plugin's own `config.baseUrl`, when a deployment sets one, comes first.
   *
   * @returns the base URL, without a trailing slash.
   */
  const serverUrlOf = async () => {
    const chosen = store.baseUrl();
    if (chosen) return chosen;
    return config.baseUrl ?? dmpServerUrlOf();
  };
  /** The server a conversation's request is sent to: the chosen one, or dmp's own when the user chose none. */
  const targetUrlOf = async () => store.baseUrl() ?? config.baseUrl ?? dmpServerUrlOf();
  const route = dmp.then((loaded) => loaded.host).then((host) => {
    if (unloaded) return; // unloaded while loading: nothing may be wrapped now
    return dmpConfigOf().then(async (dmpConfig) => {
      routing = installFetchRouter(host, {
        selectionOf,
        tokensOf,
        sessionOf: (sessionId) => ctx.sessions.get(sessionId),
        dmpBaseUrl: await dmpServerUrlOf(),
        targetBaseUrl: await targetUrlOf(),
        log: info,
      });
      routerHandle = routing;
      trace(`routing installed on dmp's host object (server ${routing.serverUrl()}, accounts on ${routing.targetUrl()})`);
    });
  }).catch((error) => {
    if (unloaded) return;
    const message = error?.message ?? String(error);
    trace(`routing NOT installed: ${message}`);
    ctx.logger?.warn?.(`[dsh-openviking-su] conversations go as dmp's own account: ${message}`);
  });

  /**
   * Follow the server the tokens are verified on: the router and every proxy
   * are told which one that is now.
   *
   * Called once the server is known and again whenever the user chooses
   * another. What is not up yet is simply not there to tell — the router is
   * installed with the address in effect, and a proxy is started with it.
   *
   * @returns when the router has been told.
   */
  const applyServer = async () => {
    const targetBaseUrl = await targetUrlOf();
    if (unloaded) return;
    mcp.setServer(targetBaseUrl);
    await route;
    if (unloaded || !routing) return;
    routing.update({ targetBaseUrl });
    trace(`accounts now verified on and routed to ${targetBaseUrl}`);
  };

  // ---- MCP: which account's tools each conversation may use -------------------
  // One OpenViking MCP proxy per stored token other than dmp's own, each
  // publishing its tools under its own serverName. dmp's own proxy stays the
  // default account's.
  //
  // The pieces only resolve inside DSH, so the module is loaded on demand. Until
  // it is, and for good if it never does, no proxy is started: every
  // conversation then sees the default account's tools, as before this plugin.
  //
  // dmp's own identity arrives with its config above; a stored token equal to
  // dmp's own gets no proxy (see isDefaultAccount).
  const mcp = createMcp(ctx, trace, config.mcpModule, dmp.then((loaded) => loaded.config));
  const allServerNames = () => [DEFAULT_SERVER_NAME, ...mcp.serverNames()];
  const gates = new Map();

  /**
   * Hide every other account's OpenViking tools in one conversation.
   *
   * DSH's `tools.restrict` only takes effect through the conversation's own
   * context, so each conversation gets its own gate.
   *
   * @param agent - the conversation's agent.
   * @param tokenId - the chosen token, or undefined for the default account.
   */
  const gateOn = (agent, tokenId) => {
    const sessionId = agent.session.id;
    let gate = gates.get(sessionId);
    if (gate === undefined) {
      const tools = agent.ctx.tools ?? ctx.tools;
      gate = createToolGate(tools, () => [...tools.view(agent).restrictableNames]);
      gates.set(sessionId, gate);
    }
    gate.showOnly(tokenId === undefined ? DEFAULT_SERVER_NAME : serverNameFor(tokenId), allServerNames(), { force: true });
  };

  /**
   * Re-apply the tool gate of every conversation that already chose an account.
   *
   * Called whenever the set of proxies changes: a conversation that chose an
   * account before its proxy was up could not have that account's tools named
   * in its restriction (they were not registered yet), so its gate is redone
   * now that they are.
   */
  const regateAll = () => {
    for (const agent of ctx.agents?.list?.() ?? []) {
      if (!gates.has(agent.session.id)) continue;
      gateOn(agent, selectionOf(agent.session));
    }
  };
  // the proxies report each change of their set once this exists. A slip in
  // here must not travel up into the proxies' start-up: that runs while the
  // host is still booting, and an exception there takes the host down.
  mcp.onProxiesChanged(() => {
    try {
      regateAll();
    } catch (error) {
      trace(`tool gates NOT reapplied: ${error?.message ?? error}`);
    }
  });

  // ---- the choice, projected to the browser half -----------------------------
  // The browser half holds no session log, so it cannot read a conversation's
  // /ov-su back for itself. The host folds the log into this projection and
  // the page subscribes to it, as DSH's own permission picker does.
  publishProjection(ctx, trace, config.schemaModule ?? import(SCHEMA_MODULE));

  // ---- the /ov-su command --------------------------------------------------
  ctx.effect(() => ctx.commands.register({
    name: COMMAND_NAME,
    description: "Choose the OpenViking account this conversation uses",
    input: { hint: "<token id>" },
    handler: ({ agent, rawInput }) => {
      const id = normalizeCommandArgs(rawInput);
      const token = id === "" ? undefined : tokensOf(id);
      if (id !== "" && token === undefined) {
        return { kind: "error", text: `unknown OpenViking token "${id}"` };
      }
      // A token the server in use would not name is no account: it belongs to
      // another server, and sending its text anywhere would only be refused.
      if (token !== undefined && token.account === "") {
        return { kind: "error", text: `OpenViking token "${id}" 无法识别：它不属于当前服务器，请在设置里重新校验` };
      }
      // DSH has already written this command into the conversation's log, and
      // that record is what the router reads back on every call. So all that
      // is left is to gate the tools. The gate is keyed by token ID, which is
      // what names the account's proxy.
      gateOn(agent, token?.id);
      // What the conversation's card shows. A command's result with no text is
      // shown as DSH's own "已完成", which does not say which account was
      // chosen; and the card is the only place a choice typed by hand is
      // confirmed. The label is the dropdown's, so the two never disagree.
      return { kind: "success", text: token === undefined ? "已切换到默认" : `已切换到${selectLabel(token)}` };
    },
  }));

  // ---- MCP proxies, one per stored token --------------------------------------
  ctx.effect(() => {
    mcp.sync(store.all());
    mcp.start();
    // once the server is known, the proxies and the router follow it (it may
    // have been chosen in an earlier run and be stored already)
    applyServer().catch(() => { /* traced where it failed; the rest stands */ });
    return () => {
      // Mark everything unloaded FIRST, synchronously: the MCP pieces and the
      // routing may both still be loading, and each checks this mark when its
      // load settles. Awaiting anything before the mark would let a proxy start
      // on a plugin that is already gone.
      unloaded = true;
      gates.forEach((gate) => gate.reset());
      gates.clear();
      const stopped = mcp.dispose();
      // the routing may still be loading: let that settle, so it is not
      // wrapped after this point, then take it off
      return route.then(() => routing?.uninstall()).then(() => {
        routing = null;
        routerHandle = undefined;
        return stopped;
      });
    };
  });

  // The browser half calls these as `ctx.remote.openvikingSu.<method>()`.
  // (The trace is passed along, not hung on the context: Cordis refuses a
  // property set on it that did not go through provide.)
  publishSafely(ctx, remote, trace);

  return remote;
}

/**
 * Register this plugin's session projection, so each conversation's account
 * choice reaches the browser half.
 *
 * The registry is a service of the host and is already up by the time a plugin
 * loads; what is not there yet is the schema library, which resolves only
 * inside DSH. So the definition waits for it, and a load that fails is traced
 * and left at that: the rest of the plugin stands, and every conversation then
 * shows the default account while still going as the account it chose.
 *
 * `register()` answers a thenable that is also the effect's disposer. Waiting
 * on it is what tells a refusal (a key already taken at another stateVersion)
 * from a registration that took, so its rejection is observed here rather than
 * left for the registry to report against a plugin that has moved on.
 *
 * @param ctx - the plugin's Cordis context.
 * @param trace - writes a line to the diagnostic file next to the tokens.
 * @param schemaModule - a promise of the module carrying DSH's `z`.
 * @returns the effect's disposer, which releases the registration.
 */
function publishProjection(ctx, trace, schemaModule) {
  return ctx.effect(() => {
    let released = false;
    /** What `register()` answered: a disposer that is also a thenable of the ready handle. */
    let registered;
    const settled = Promise.resolve(schemaModule).then((module) => {
      // unloaded while loading: nothing may register now
      if (released) return undefined;
      registered = ctx.sessionProjections.register(selectionProjection(module.z));
    });
    // observed, so a refusal is known here and not reported against a plugin
    // that is no longer active
    const refused = (error) => {
      if (released) return;
      const message = error?.message ?? String(error);
      trace(`choice projection NOT registered: ${message}`);
      ctx.logger?.warn?.(`[dsh-openviking-su] the account choice is not shown in conversations: ${message}`);
    };
    settled.then(
      // the module loaded: the registration's own answer settles later, so it is watched here
      () => { registered?.then(() => { if (registered) trace("choice projection registered"); }, refused); },
      refused,
    );
    return () => {
      released = true;
      // a registration still on its way has nothing to release: it never lands
      return settled.then(() => registered?.());
    };
  }, "dsh-openviking-su: choice projection");
}

/**
 * Register the Remote service. Inside DSH this always succeeds; outside it
 * (unit tests) the Typert package cannot be loaded, and the failure is logged
 * rather than raised so the rest of the plugin still starts.
 *
 * @param ctx - the plugin's Cordis context.
 * @param remote - the token management methods.
 * @param trace - writes a line to the diagnostic file next to the tokens.
 */
function publishSafely(ctx, remote, trace) {
  const dispose = ctx.effect(() => {
    let service;
    // dynamic: the module needs DSH's Typert package, which only resolves inside DSH
    import(REMOTE_SERVICE_MODULE).then((module) => {
      service = module.publishRemote(ctx, remote);
      trace("remote service published");
    }).catch((error) => {
      const message = error?.message ?? String(error);
      trace(`remote service NOT published: ${message}`);
      ctx.logger?.warn?.(`[dsh-openviking-su] Remote service not published: ${message}`);
    });
    return () => service?.dispose?.();
  }, "dsh-openviking-su: remote service");
  return dispose;
}

/**
 * One OpenViking MCP proxy per non-default account.
 *
 * Two things have to be in place before a proxy can start, and neither is
 * there when the plugin loads: the pieces that resolve only inside DSH (the
 * MCP bridge and dmp's proxy script), which are fetched on demand, and the
 * stored tokens. Whichever arrives second starts the proxies.
 *
 * If the pieces cannot be fetched, nothing is started and the reason is
 * traced: every conversation then sees the default account's tools, which is
 * what it had before this plugin.
 *
 * @param ctx - the plugin's Cordis context.
 * @param trace - writes a line to the diagnostic file next to the tokens.
 * @param mcpModule - the module that reaches DSH's MCP bridge, as a promise.
 * @param defaultIdentity - the identity dmp's own proxy speaks as, as a promise
 *   of `{ apiKey, account, user }`; a stored token equal to dmp's own gets no
 *   proxy of its own. May resolve to null when dmp's config cannot be read.
 * @returns `serverNames()`, `sync(tokens)`, `start()`, `dispose()` and
 *   `onProxiesChanged(fn)`, which registers what to do when the set of running
 *   proxies changes.
 */
function createMcp(ctx, trace, mcpModule, defaultIdentity) {
  let proxies = null;
  let tokens = null;
  let failed = false;
  let disposed = false;
  let syncing = Promise.resolve();
  let onProxiesChanged = null;
  /**
   * The server the accounts' tokens were verified on: dmp's own until the user
   * chooses one. Kept rather than asked of the store on each sync, so that a
   * change to it is what this module can see.
   */
  let server = undefined;

  /** Bring the running proxies in step with what is known, when both halves are. */
  const reconcile = () => {
    if (disposed || failed || proxies === null || tokens === null) return;
    syncing = syncing.then(() => proxies.sync(tokens, server)).then(
      () => {
        trace(`mcp proxies: ${proxies.serverNames().join(", ") || "(none beyond the default)"}`);
        // a proxy's tools register after it connects: gates made earlier must be redone
        onProxiesChanged?.();
      },
      (error) => {
        failed = true;
        trace(`mcp proxies NOT started: ${error?.message ?? error}`);
      },
    );
  };

  return {
    /** @returns the serverNames of the proxies this plugin runs. */
    serverNames: () => (proxies === null || failed ? [] : proxies.serverNames()),
    /** Register what to do whenever the set of running proxies changes. */
    onProxiesChanged(fn) {
      onProxiesChanged = fn;
    },
    /** Note the stored tokens; starts or stops proxies once the pieces are there. */
    sync(next) {
      tokens = next;
      reconcile();
    },
    /**
     * Note the server the accounts' tokens are verified on.
     *
     * The running proxies took their server from their environment at start,
     * so a change restarts them on the new one. Before the pieces have loaded
     * it is only remembered: the first proxies are started on it.
     *
     * @param baseUrl - the server.
     */
    setServer(next) {
      server = next;
      reconcile();
    },
    /** Fetch the DSH-only pieces; starts the proxies once the tokens are known. */
    start: () => Promise.all([
      mcpModule ?? import(MCP_MODULE),
      // dmp's own identity, so its own token gets no proxy of its own. It is
      // allowed to be unknown (dmp's resolver could not be loaded): then every
      // stored token gets a proxy, and dmp's own is merely a duplicate.
      Promise.resolve(defaultIdentity).catch(() => null),
    ]).then(([module, identity]) => {
      if (disposed) return; // unloaded while loading: nothing may start now
      // the profile's directory is where dmp is installed: this plugin may be
      // linked in from elsewhere, so dmp is not resolved from this file
      const profileDir = ctx.get?.("profileContext")?.dir;
      const { mcpClient, dmpConfig } = module.mcpPieces({
        apiKey: identity?.apiKey ?? "",
        account: identity?.account ?? "",
        user: identity?.user ?? "",
      }, profileDir);
      proxies = installProxies(ctx, dmpConfig, mcpClient);
      reconcile();
    }).catch((error) => {
      if (disposed) return;
      failed = true;
      const message = error?.message ?? String(error);
      trace(`mcp pieces NOT available: ${message}`);
      ctx.logger?.warn?.(`[dsh-openviking-su] MCP proxies are not available: ${message}`);
    }),
    /** Stop every proxy this plugin started. */
    async dispose() {
      disposed = true;
      await syncing;
      await proxies?.dispose();
    },
  };
}
