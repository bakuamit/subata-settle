import { cookies } from "next/headers";
import { createAccessToken, validAccessToken, sessionLifetime } from "./access-token";

const cookieName = "__Host-settle-access";

export function configuredPassword() {
  const password = process.env.SETTLE_ACCESS_PASSWORD;
  return password && password.length >= 8 ? password : undefined;
}

export async function hasSettleAccess() {
  const password = configuredPassword();
  if (!password) return false;
  const token = (await cookies()).get(cookieName)?.value;
  return Boolean(token && validAccessToken(token, password, Math.floor(Date.now() / 1000)));
}

export async function openSettleSession(password: string) {
  (await cookies()).set(cookieName, createAccessToken(password, Math.floor(Date.now() / 1000)), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: sessionLifetime,
  });
}

export async function closeSettleSession() {
  (await cookies()).set(cookieName, "", { path: "/", secure: true, maxAge: 0 });
}
