// Small security helpers used by server/app.ts. No DB imports, so they're unit-testable.
import { createHash } from "crypto";

export function redactPath(path: string): string {
  return path.replace(/^\/api\/share\/[^/]+/, "/api/share/:token");
}

// Deployed environments (Vercel preview/production, or NODE_ENV=production)
// must provide SESSION_SECRET; a known fallback would let anyone forge
// session cookies. Local development keeps a throwaway default.
export function getSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (env.NODE_ENV === "production" || env.VERCEL) {
    throw new Error("SESSION_SECRET must be set in production. Refusing to start with a fallback secret.");
  }
  return "local-dev-only-session-secret";
}

// Password-reset tokens are stored hashed, so a leaked database row can't be
// used to reset anyone's password. The emailed link carries the raw token.
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// The origin used in emailed links (password reset). Never taken from request
// headers in a deployment, where a forged Host / X-Forwarded-Host would let an
// attacker point the link at their own site and capture the token.
// Order: APP_URL, then Vercel's own system variables, then (local dev only)
// the request's host.
export function getAppBaseUrl(env: NodeJS.ProcessEnv = process.env, devHost?: string): string {
  const withScheme = (host: string) => (/^https?:\/\//.test(host) ? host : `https://${host}`).replace(/\/+$/, "");
  if (env.APP_URL) return withScheme(env.APP_URL);
  if (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) {
    return withScheme(env.VERCEL_PROJECT_PRODUCTION_URL);
  }
  const deployment = env.VERCEL_BRANCH_URL || env.VERCEL_URL;
  if (env.VERCEL && deployment) return withScheme(deployment);
  if (env.NODE_ENV === "production" || env.VERCEL) {
    throw new Error("APP_URL must be set in production to build emailed links.");
  }
  return `http://${devHost || "localhost:5000"}`;
}
