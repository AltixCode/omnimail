import crypto from "crypto";
import { assertSessionSecret } from "./session-token";

const LIFETIME_MS = 7 * 24 * 3600_000;

const sign = (expires: string) =>
  crypto.createHmac("sha256", assertSessionSecret()).update(`image-proxy|${expires}`).digest("hex");

/**
 * Lets the mail iframe use the image proxy. That iframe has an opaque origin,
 * so the browser never sends it the session cookie. The token opens the image
 * proxy only: it is not a session and names no user.
 */
export function createImageToken(now = Date.now()): string {
  const expires = String(now + LIFETIME_MS);
  return `${expires}.${sign(expires)}`;
}

export function verifyImageToken(token: string | null | undefined, now = Date.now()): boolean {
  const [expires, signature, ...rest] = (token ?? "").split(".");
  if (!expires || !signature || rest.length > 0 || !(Number(expires) > now)) return false;
  const given = Buffer.from(signature);
  const wanted = Buffer.from(sign(expires));
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}
