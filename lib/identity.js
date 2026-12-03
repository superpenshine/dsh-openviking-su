/**
 * Ask the OpenViking server which account a token belongs to.
 *
 * `GET /health` answers with the identity of the caller, so one request both
 * validates the token and reports its account and user. A rejected token and
 * an unreachable server are told apart, because only the former is the user's
 * mistake.
 *
 * @param options - server base URL, the token, and an optional timeout.
 * @returns the identity on success, or the reason the probe failed.
 */
export async function probeToken({ baseUrl, token, timeoutMs = 8000, fetchImpl = fetch }) {
  if (typeof token !== "string" || token.trim() === "") return { ok: false, reason: "invalid" };
  try {
    const response = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/health`, {
      headers: { Authorization: `Bearer ${token.trim()}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: "invalid", status: response.status };
    const body = await response.json();
    if (typeof body?.account_id !== "string" || typeof body?.user_id !== "string") {
      return { ok: false, reason: "invalid", status: response.status };
    }
    return {
      ok: true,
      account: body.account_id,
      user: body.user_id,
      role: typeof body.role === "string" ? body.role : "",
    };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}
