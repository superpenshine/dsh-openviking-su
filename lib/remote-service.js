import { TypertRemoteService, remoteMethods } from "@deepseek-ai/dsh-typert-protocol";

/** Where DSH's Typert protocol keeps the list of a class's remote methods. */
const REMOTE_METHOD_DESCRIPTOR = "@deepseek-ai/dsh-typert-protocol/remote-methods";

/** The methods the browser half may call, by their published names. Everything else stays host-only. */
const REMOTE_METHODS = ["list", "probe", "save", "rename", "deleteToken", "getServer", "setServer"];

/** Cordis service key, and the name the browser reaches as `ctx.remote.<key>`. */
export const SERVICE_KEY = "openvikingSu";

/**
 * Publish the token management as a DSH Remote service.
 *
 * `@Remote` only records which methods are remote, in a descriptor on the class
 * prototype. Decorator syntax needs a compiler flag, so the same record is
 * written by hand below, in the shape the protocol package defines.
 */
class OpenVikingSuService extends TypertRemoteService {
  /**
   * @param ctx - the plugin's Cordis context.
   * @param remote - the token management methods from remote.js.
   */
  constructor(ctx, remote) {
    super(ctx, SERVICE_KEY);
    this.remote = remote;
  }

  /*
   * Each method below is written out with named parameters on purpose. The
   * gateway reads a method's parameter names from its source text and rejects
   * anything that is not a plain identifier (a rest parameter, destructuring,
   * a default), and the names have to be the ones the browser half sends. So
   * these methods cannot be generated, and their parameter names are part of
   * the wire contract with the browser half.
   */

  /** @returns every stored token, without the token text. */
  async list() {
    return this.remote.list();
  }

  /** @returns the identity a token belongs to, or why the check failed. */
  async probe(token) {
    return this.remote.probe(token);
  }

  /** @returns the stored record as the browser sees it. */
  async save(record) {
    return this.remote.save(record);
  }

  /** @returns the renamed record as the browser sees it. */
  async rename(id, name) {
    return this.remote.rename(id, name);
  }

  /**
   * Remove a record. Removing an unknown id does nothing.
   *
   * Published as `deleteToken`: `remove` belongs to the gateway's namespace
   * service, and the gateway refuses a contribution that takes such a name.
   */
  async deleteToken(id) {
    return this.remote.remove(id);
  }

  /** @returns the server tokens are verified against (null: follow dmp). */
  async getServer() {
    return this.remote.getServer();
  }

  /** @returns the server now in use, every token as re-identified on it, and the ones it would not name. */
  async setServer(baseUrl) {
    return this.remote.setServer(baseUrl);
  }
}

Object.defineProperty(OpenVikingSuService.prototype, REMOTE_METHOD_DESCRIPTOR, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze(REMOTE_METHODS.map((method) => Object.freeze({
      method,
      invocation: Object.freeze({ kind: "direct" }),
    }))),
  }),
});

/**
 * Register the service on a context.
 *
 * @param ctx - the plugin's Cordis context.
 * @param remote - the token management methods from remote.js.
 * @returns the service instance.
 */
export function publishRemote(ctx, remote) {
  return new OpenVikingSuService(ctx, remote);
}

/**
 * The remote methods a service exposes, as DSH's protocol reports them.
 *
 * @param service - a live service instance.
 * @returns the method names.
 */
export function remoteMethodsOf(service) {
  return remoteMethods(service);
}

export { OpenVikingSuService };
