import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dmpProxyPath } from "./dmp-proxy-path.js";

/**
 * dmpProxyPath is the piece of the MCP wiring that can be checked on the real
 * installation from plain Node: it needs only the package.json dmp exports and
 * the file system.
 */

const profileDir = join(process.env.USERPROFILE, ".dsh", "profiles", "desktop");
const profilePackage = join(profileDir, "package.json");

test("dmpProxyPath finds dmp's proxy script in the profile where it is installed", (t) => {
  // A plugin linked into the profile from elsewhere cannot resolve dmp from its
  // own file; the profile's package.json is where the lookup must start.
  let path;
  try {
    path = dmpProxyPath(profilePackage);
  } catch (error) {
    if (/not installed/.test(error.message)) { t.skip("dsh-memory-plugin is not installed in the desktop profile"); return; }
    throw error;
  }
  assert.match(path, /@openviking[/\\]dsh-memory-plugin[/\\]servers[/\\]mcp-proxy\.mjs$/);
  assert.ok(existsSync(path), `not on disk: ${path}`);
  // and it is the proxy, not some other file of that name
  assert.match(readFileSync(path, "utf8"), /createOpenVikingMcpProxy/);
});

test("dmpProxyPath says so plainly when dmp is not installed", (t) => {
  // a profile with no dmp: an empty stand-in directory
  const dir = mkdtempSync(join(tmpdir(), "ovsu-nodmp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), "{}");
  // createRequire.resolve reports MODULE_NOT_FOUND; the ESM loader ERR_MODULE_NOT_FOUND
  assert.throws(() => dmpProxyPath(join(dir, "package.json")), /dsh-memory-plugin is not installed in .* \((?:ERR_)?MODULE_NOT_FOUND\)/);
});

test("dmpProxyPath says where it looked when dmp has no proxy script", (t) => {
  // dmp installed in the profile but without the script
  const dir = mkdtempSync(join(tmpdir(), "ovsu-noproxy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "profile", dependencies: {} }));
  const dmp = join(dir, "node_modules", "@openviking", "dsh-memory-plugin");
  mkdirSync(join(dmp, "servers"), { recursive: true });
  writeFileSync(join(dmp, "package.json"), JSON.stringify({ name: "@openviking/dsh-memory-plugin", exports: { "./package.json": "./package.json" } }));
  assert.throws(() => dmpProxyPath(join(dir, "package.json")), /dsh-memory-plugin has no servers\/mcp-proxy\.mjs \(looked in /);
});

test("dmpProxyPath refuses when the profile directory is unknown", () => {
  // rather than guess a location and start a proxy from the wrong place
  for (const nothing of [undefined, null, ""]) {
    assert.throws(() => dmpProxyPath(nothing), /the profile directory is unknown/);
  }
});
