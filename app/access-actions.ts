"use server";

import { redirect } from "next/navigation";
import { configuredPassword, openSettleSession, closeSettleSession } from "./access";
import { passwordMatches } from "./access-token";

export async function unlockSettle(form: FormData) {
  const expected = configuredPassword();
  const password = form.get("password");
  if (!expected || typeof password !== "string" || password.length > 1024 || !passwordMatches(password, expected)) {
    redirect("/?password=retry");
  }
  await openSettleSession(expected);
  redirect("/");
}

export async function lockSettle() {
  await closeSettleSession();
  redirect("/");
}
