import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import { FinanceWorkspace } from "./finance-workspace";
import { configuredPassword, hasSettleAccess } from "./access";
import { unlockSettle, lockSettle } from "./access-actions";
import styles from "./preview.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Subata Settle",
  robots: { index: false, follow: false },
};

export default async function BillingPage({ searchParams }: {
  searchParams: Promise<{ password?: string }>;
}) {
  const configured = configuredPassword();
  if (configured && !(await hasSettleAccess())) {
    const { password } = await searchParams;
    return (
      <section className={styles.accessPanel} aria-labelledby="settle-access-title">
        <img src="/settle-icon.webp" alt="" width="56" height="56" />
        <h1 id="settle-access-title">Subata Settle</h1>
        <form action={unlockSettle}>
            <label htmlFor="settle-password">App password</label>
            <input id="settle-password" name="password" type="password" autoComplete="current-password" required maxLength={1024}
              aria-describedby={password === "retry" ? "settle-password-error" : undefined} />
            {password === "retry" && <p id="settle-password-error" role="alert">Check your password and try again.</p>}
            <button type="submit">Unlock</button>
        </form>
      </section>
    );
  }
  const invoiceDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
  const canSync = Boolean(configured && process.env.SETTLE_BOOKS_URL && process.env.SETTLE_OFFICE_SECRET);
  return <>
    {configured && <form className={styles.sessionBar} action={lockSettle}><button type="submit">Lock Settle</button></form>}
    <FinanceWorkspace today={invoiceDate} draftId={randomUUID()} canSync={canSync} />
  </>;
}
