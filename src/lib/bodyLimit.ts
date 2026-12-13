import type { MiddlewareHandler } from "hono";

/**
 * Rejects requests whose declared Content-Length exceeds the cap with 413,
 * before the body is read into memory.
 *
 * Chunked requests (no Content-Length) pass through: rejecting them would
 * break legitimate streaming clients, and the JSON parser still needs the
 * body. Every client this app ships sends Content-Length, so the cap is
 * effective in practice; the residual case is documented in the report.
 */
export function bodyLimit(maxBytes: number): MiddlewareHandler {
  return async (c, next) => {
    const raw = c.req.header("content-length");
    if (raw) {
      const length = Number(raw);
      if (Number.isFinite(length) && length > maxBytes) {
        return c.json(
          { error: "payload_too_large", message: "The request body is too large." },
          413
        );
      }
    }
    await next();
  };
}
