/**
 * A minimal `ctx.api` fetch wrapper for capability module tests.
 *
 * This is the ONE loopback helper the frozen contract describes
 * (docs/plans/2026-09-28-chat-capabilities.md, 6.1: "ctx = { api, projectRoot,
 * dataRoot }; api(method, path, body) is the ONE loopback helper to the
 * existing REST routes ... throwing on non-2xx with the route's own error
 * text"). It calls the REAL routers mounted in each test's throwaway express
 * app, so a capability action under test sees exactly the refusal shape a
 * human client would.
 */
export function makeApi(base) {
  return async function api(method, urlPath, body) {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const raw = await res.text();
    let payload;
    try {
      payload = raw ? JSON.parse(raw) : undefined;
    } catch {
      payload = raw;
    }
    if (!res.ok) {
      const message = (payload && payload.error) || raw || `${method} ${urlPath} failed with ${res.status}`;
      const err = new Error(message);
      err.status = res.status;
      err.code = payload && payload.code;
      throw err;
    }
    return payload;
  };
}
