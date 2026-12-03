import { dirname } from "node:path";
import { createRemoteService } from "./remote.js";
import { createTokenStore } from "./store.js";
import { probeToken } from "./identity.js";
import { readSelection, normalizeCommandArgs } from "./selection.js";
import { installRouter } from "./router.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { createToolGate, DEFAULT_SERVER_NAME, serverNameFor, installProxies } from "./mcp.js";

/** Plugin identity, as the Cordis loader reports it. */
export const name = "dsh-openviking-su";

/** dmp's runtime (the `openvikingMemory` service) and DSH's command registry. */
/**
 * Services this plugin reads off its context.
 *
 * Every one of them must be listed: Cordis refuses a read of a service that was
 * not injected (`cannot get property "agents" without inject`), and `?.` does
 * not help, because the context is a proxy that throws on the read itself.
 *
 *  - `agents`: regateAll walks the live conversations.
 *  - `tools`: the /ov-token handler falls back to it for a conversation whose
 *    own context carries none.
 */
export const inject = ["openvikingMemory", "commands", "agents", "tools"];

/** Module that publishes the Remote service; loaded lazily so tests can skip it. */
const REMOTE_SERVICE_MODULE = "./remote-service.js";
/** Module that reaches the MCP bridge and dsh's proxy script; they resolve only inside DSH. */
const MCP_MODULE = "./mcp-dsh.js";

/** The remote methods the browser half may call. */
export const REMOTE_METHODS = ["list", "probe", "save", "rename", "deleteToken"];

/** The slash command through which a conversation chooses its account. */
export const COMMAND_NAME = "ov-token";

/** Property through which the plugin's router on a runtime can be reached. */
const ROUTER = Symbol.for("dsh-openviking-su.router");

/** Root of the DSH user directory, where the token list lives. */
function dshHome() {
  const override = process.env.DSH_HOME;
  if (typeof override === "string" && override.trim() !== "") return override.trim();
  return `${process.env.USERPROFILE ?? process.env.HOME}/.dsh`;
}

/**
 * The router this plugin installed on a dmp runtime.
 *
 * @param runtime - the object published as the `openvikingMemory` service.
 * @returns the router handles, or undefined when the plugin is not loaded.
 */
export function routerOf(runtime) {
  return runtime?.[ROUTER];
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
 * `/ov-token` command and the per-account MCP proxies together.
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
  const remote = createRemoteService({
    store,
    probe: (args) => probeToken(args).then((result) => {
      trace(`probe -> ${JSON.stringify(result)}`);
      return result;
    }),
    baseUrl: config.baseUrl ?? "http://127.0.0.1:1933",
    log: trace,
  });

  // ---- per-conversation routing on dmp's runtime ------------------------------
  const runtime = ctx.openvikingMemory;
  const tokensOf = (id) => store.get(id);
  const selectionOf = (session) => readSelection(session, COMMAND_NAME);
  const router = installRouter(runtime, { selectionOf, tokensOf, log: info });
  Object.defineProperty(runtime, ROUTER, { value: router, configurable: true });

  // ---- MCP: which account's tools each conversation may use -------------------
  // One OpenViking MCP proxy per non-default account, each publishing its tools
  // under its own serverName. dmp's own proxy stays the default account's.
  //
  // The pieces only resolve inside DSH, so the module is loaded on demand. Until
  // it is, and for good if it never does, no proxy is started: every
  // conversation then sees the default account's tools, as before this plugin.
  //
  // dmp's own proxy speaks as the identity dmp booted with, which its runtime
  // config carries; that is what tells the default account's token apart.
  const defaultIdentity = {
    apiKey: runtime.config?.apiKey ?? "",
    account: runtime.config?.account ?? "",
    user: runtime.config?.user ?? "",
  };
  const mcp = createMcp(ctx, trace, config.mcpModule, defaultIdentity);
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

  // ---- the /ov-token command --------------------------------------------------
  ctx.effect(() => ctx.commands.register({
    name: COMMAND_NAME,
    description: "Choose the OpenViking account this conversation uses",
    input: { hint: "<token id>" },
    handler: ({ agent, rawInput }) => {
      const id = normalizeCommandArgs(rawInput);
      if (id !== "" && tokensOf(id) === undefined) {
        return { kind: "error", text: `unknown OpenViking token "${id}"` };
      }
      // DSH has already written this command into the conversation's log, and
      // that record is what the router reads back on every call. So all that
      // is left is to gate the tools, and to forget the conversation's state
      // when it returns to the default account.
      gateOn(agent, id === "" ? undefined : id);
      if (id === "") router.release(agent.session);
      return { kind: "success" };
    },
  }));

  // ---- MCP proxies, one per non-default account -------------------------------
  ctx.effect(() => {
    mcp.sync(store.all());
    mcp.start();
    return () => {
      gates.forEach((gate) => gate.reset());
      gates.clear();
      router.uninstall();
      delete runtime[ROUTER];
      return mcp.dispose();
    };
  });

  // The browser half calls these as `ctx.remote.openvikingSu.<method>()`.
  // (The trace is passed along, not hung on the context: Cordis refuses a
  // property set on it that did not go through provide.)
  publishSafely(ctx, remote, trace);

  return remote;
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
 * @param defaultIdentity - the identity dmp's own proxy speaks as, so the
 *   default account's token is known and gets no proxy of its own.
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

  /** Bring the running proxies in step with what is known, when both halves are. */
  const reconcile = () => {
    if (disposed || failed || proxies === null || tokens === null) return;
    syncing = syncing.then(() => proxies.sync(tokens)).then(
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
    /** Fetch the DSH-only pieces; starts the proxies once the tokens are known. */
    start: () => (
      mcpModule ?? import(MCP_MODULE)
    ).then((module) => {
      if (disposed) return; // unloaded while loading: nothing may start now
      // the profile's directory is where dmp is installed: this plugin may be
      // linked in from elsewhere, so dmp is not resolved from this file
      const profileDir = ctx.get?.("profileContext")?.dir;
      const { mcpClient, dmpConfig } = module.mcpPieces(defaultIdentity, profileDir);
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
