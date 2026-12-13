import type { MiddlewareHandler } from "hono";

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function tooLarge(c: any) {
  return c.json({ error: "payload_too_large", message: "The request body is too large." }, 413);
}

/**
 * Caps request bodies before they are buffered.
 *
 * - With Content-Length: reject immediately when it exceeds the cap.
 * - Without Content-Length (chunked transfer encoding), the stream is read
 *   with a hard cap; exceeding it returns 413 before the handler can buffer
 *   anything. A body within the cap is handed to the handler as a rebuilt
 *   request so parsing still works.
 */
export function bodyLimit(maxBytes: number): MiddlewareHandler {
  return async (c, next) => {
    const chunked = (c.req.header("transfer-encoding") || "").toLowerCase().includes("chunked");
    const raw = c.req.header("content-length");

    if (!chunked && raw) {
      const length = Number(raw);
      if (Number.isFinite(length) && length > maxBytes) {
        return tooLarge(c);
      }
      return next();
    }

    if (!BODY_METHODS.has(c.req.method) || !c.req.raw.body) return next();

    const reader = c.req.raw.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return tooLarge(c);
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // already released by cancel
      }
    }

    const body = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    const headers = new Headers(c.req.raw.headers);
    headers.delete("transfer-encoding");
    headers.set("content-length", String(body.length));
    // HonoRequest.raw is a plain property, so the handler sees the rebuilt,
    // bounded request exactly as if it had arrived that way.
    (c.req as any).raw = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers,
      body: body.length ? body : undefined,
    });
    return next();
  };
}
