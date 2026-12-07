/**
 * The schema library DSH's own packages build their schemas with.
 *
 * A projection definition hands the registry two schemas (`stateSchema` and
 * `wire.viewSchema`), and the registry runs `.parse()` on each. Every DSH
 * package that defines a projection — dsh-session-projection itself,
 * dsh-permission-presets, dsh-api-session-controller — imports the same `zod`,
 * so this plugin declares it as a peer the same way and imports it by name:
 * that is the supported route to a package DSH carries.
 *
 * It lives in a module of its own because the import resolves only inside DSH;
 * the rest of the plugin must load without it.
 */
export { z } from "zod";
