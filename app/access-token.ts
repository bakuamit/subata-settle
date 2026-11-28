import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sessionLifetime = 8 * 60 * 60;

export function passwordMatches(password: string, expected: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(password), digest(expected));
}

function signature(payload: string, password: string) {
  return createHmac("sha256", password).update("subata-settle-access:" + payload).digest("base64url");
}

export function createAccessToken(password: string, now: number) {
  const payload = [now + sessionLifetime, randomBytes(16).toString("hex")].join(".");
  return payload + "." + signature(payload, password);
}

export function validAccessToken(token: string, password: string, now: number) {
  const match = /^(\d{1,12})\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || Number(match[1]) <= now) return false;
  const expected = signature(match[1] + "." + match[2], password);
  return timingSafeEqual(Buffer.from(match[3]), Buffer.from(expected));
}
