import type { MiddlewareHandler } from "hono";

/**
 * Baseline security headers for the JSON API.
 *
 * HSTS is only sent when the server runs in production (behind TLS); sending
 * it from a plain-HTTP dev server would poison localhost for other apps.
 */
export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    if ((process.env.NODE_ENV || "").toLowerCase() === "production") {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  };
}
