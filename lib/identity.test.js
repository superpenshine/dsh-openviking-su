import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { probeToken } from "./identity.js";

/** Start a throwaway server that answers /health with the given status and body. */
async function serveHealth(status, body) {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers.authorization ?? "");
    response.statusCode = status;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("a valid token resolves to its account, user and role", async () => {
  const server = await serveHealth(200, { status: "ok", account_id: "team-a", user_id: "shen", role: "user" });
  try {
    const result = await probeToken({ baseUrl: server.baseUrl, token: "vk-a" });
    assert.deepEqual(result, { ok: true, account: "team-a", user: "shen", role: "user" });
    assert.deepEqual(server.seen, ["Bearer vk-a"]);
  } finally {
    await server.close();
  }
});

test("a rejected token is reported as invalid", async () => {
  const server = await serveHealth(401, { status: "error", error: { code: "UNAUTHENTICATED" } });
  try {
    assert.deepEqual(await probeToken({ baseUrl: server.baseUrl, token: "bad" }), { ok: false, reason: "invalid", status: 401 });
  } finally {
    await server.close();
  }
});

test("a server that cannot be reached is reported as unreachable", async () => {
  const server = await serveHealth(200, {});
  const { baseUrl } = server;
  await server.close(); // the port is now closed, so the connection is refused
  assert.deepEqual(await probeToken({ baseUrl, token: "vk-a" }), { ok: false, reason: "unreachable" });
});

test("a server that does not answer in time is reported as unreachable", async () => {
  const server = http.createServer(() => { /* never answers */ });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const started = Date.now();
    const result = await probeToken({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      token: "vk-a",
      timeoutMs: 200,
    });
    assert.deepEqual(result, { ok: false, reason: "unreachable" });
    // A generous bound: it only guards against the probe ignoring its timeout and
    // hanging, so it stays well clear of scheduler noise from parallel test files.
    assert.ok(Date.now() - started < 30000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
  }
});

test("an empty token is invalid without contacting the server", async () => {
  const server = await serveHealth(200, { account_id: "x" });
  try {
    assert.deepEqual(await probeToken({ baseUrl: server.baseUrl, token: "  " }), { ok: false, reason: "invalid" });
    assert.deepEqual(server.seen, []);
  } finally {
    await server.close();
  }
});
