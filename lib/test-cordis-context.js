/**
 * A context that enforces Cordis's rules about services.
 *
 * Cordis's context is a proxy:
 *
 *  - reading a service that the plugin did not list in `inject` throws
 *    `cannot get property "x" without inject`; it throws on the read itself,
 *    so `ctx.x?.y` does not protect against it;
 *  - setting a property that did not go through `provide` throws
 *    `cannot set property "x" without provide`.
 *
 * A plain-object fake lets both through, which is how a plugin whose suite was
 * all green took the host down on startup: regateAll read `ctx.agents` without
 * injecting it.
 *
 * What counts as "the context's own" is fixed here, from Cordis's Context: the
 * methods and fields every context has. It must NOT be derived from the keys of
 * the fake object, because the fake carries the services a test provides on
 * itself, and those are exactly what has to be checked against `inject`.
 */

/** Members every Cordis context has; reading them needs no injection. */
const CONTEXT_MEMBERS = new Set([
  // services mixed onto the context (Context: "Its methods are also mixed onto ctx")
  "on", "once", "off", "emit", "parallel", "serial", "bail", "waterfall", // events
  "plugin", "inject", // registry
  "get", "provide", // reflect
  "effect", // fiber
  "logger", // logging
  // fields
  "root", "events", "reflect", "registry", "fiber", "baseUrl", "isolate", "intercept",
  // not Cordis, but Node's: a proxy get trap sees these
  "then", "toJSON", Symbol.toPrimitive, Symbol.toStringTag, Symbol.for("nodejs.util.inspect.custom"),
]);

/**
 * Wrap a plain fake context so that it refuses what Cordis refuses.
 *
 * @param fake - the plain object a test uses as a context.
 * @param inject - the service names the plugin declares.
 * @returns a proxy over `fake` that throws like Cordis's context does.
 */
export function enforcingContext(fake, inject) {
  const allowed = new Set(inject);
  const isOwn = (property) => typeof property === "symbol" || CONTEXT_MEMBERS.has(property);
  return new Proxy(fake, {
    get(target, property, receiver) {
      if (isOwn(property)) return Reflect.get(target, property, receiver);
      if (allowed.has(property)) return Reflect.get(target, property, receiver);
      throw new Error(`cannot get property "${String(property)}" without inject`);
    },
    set(target, property, value, receiver) {
      if (isOwn(property)) return Reflect.set(target, property, value, receiver);
      throw new Error(`cannot set property "${String(property)}" without provide`);
    },
    has(target, property) {
      return isOwn(property) || allowed.has(property) ? Reflect.has(target, property) : false;
    },
  });
}
