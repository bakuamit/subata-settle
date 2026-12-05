import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import { FinanceWorkspace } from "./finance-workspace";
import { configuredPassword, hasSettleAccess } from "./access";
import { unlockSettle, lockSettle } from "./access-actions";
import styles from "./preview.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Subata Settle | Subata Holdings Co., Ltd.",
  robots: { index: false, follow: false },
};

export default async function BillingPage({ searchParams }: {
  searchParams: Promise<{ password?: string }>;
}) {
  const configured = configuredPassword();
  if (configured && !(await hasSettleAccess())) {
    const { password } = await searchParams;
    return (
      <div className={styles.loginBackdrop}>
        <section className={styles.accessPanel} aria-labelledby="settle-access-title">
          <div className={styles.accessBrand}>
            <div className={styles.accessBrandRow}>
              <img src="/settle-icon.webp" alt="Subata Settle" width="52" height="52" />
              <div>
                <p className={styles.accessEyebrow}>Subata Holdings Co., Ltd.</p>
                <h1 id="settle-access-title">Subata Settle</h1>
              </div>
            </div>
            <p className={styles.accessSubtitle}>
              Commission, Invoicing &amp; Collections Portal · Phuket, Thailand
            </p>
          </div>
          <form className={styles.accessForm} action={unlockSettle}>
            <label htmlFor="settle-password">Workspace password</label>
            <input
              id="settle-password"
              name="password"
              type="password"
              placeholder="Enter app password"
              autoComplete="current-password"
              required
              maxLength={1024}
              aria-describedby={password === "retry" ? "settle-password-error" : undefined}
            />
            {password === "retry" && (
              <p id="settle-password-error" className={styles.accessError} role="alert">
                Incorrect password. Please check and try again.
              </p>
            )}
            <button type="submit">Unlock Portal</button>
          </form>
          <p className={styles.accessFoot}>Private finance workspace · Subata Realty</p>
        </section>
      </div>
    );
  }
  const invoiceDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
  const canSync = Boolean(configured && process.env.SETTLE_BOOKS_URL && process.env.SETTLE_OFFICE_SECRET);
  return (
    <>
      {configured && (
        <form className={styles.sessionBar} action={lockSettle}>
          <span className={styles.sessionEntity}>Subata Holdings Co., Ltd. · Phuket</span>
          <button type="submit">Lock Settle</button>
        </form>
      )}
      <FinanceWorkspace
        today={invoiceDate}
        draftId={randomUUID()}
        prosperDraftId={randomUUID()}
        canSync={canSync}
      />
    </>
  );
}
