"use client";

import { useState, useTransition, type FormEvent } from "react";
import { getExpenseMeta, submitExpense, unlockExpensePin, type ExpenseMeta, type ExpensePayer } from "../../expense-sync";
import styles from "../../preview.module.css";

const currencySymbol: Record<string, string> = { THB: "฿", INR: "₹", USD: "$" };

const PAYER_CURRENCIES: Record<ExpensePayer, string[]> = {
  Amit: ["THB", "USD", "INR"],
  Alaknanda: ["THB", "USD", "INR"],
  Aneesh: ["INR", "USD"],
};

export function ExpenseMobileClient({
  payer,
  today,
  locked,
  initialMeta,
}: {
  payer: ExpensePayer;
  today: string;
  locked: boolean;
  initialMeta?: ExpenseMeta;
}) {
  const [isLocked, setIsLocked] = useState(locked);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [meta, setMeta] = useState<ExpenseMeta | undefined>(initialMeta);
  const [currency, setCurrency] = useState(payer === "Aneesh" ? "INR" : "THB");
  const [country, setCountry] = useState(payer === "Aneesh" ? "India" : "Thailand");
  const [receiptFile, setReceiptFile] = useState<{ base64: string; name: string; mime: string } | null>(null);
  const [status, setStatus] = useState("");
  const [pending, startTransition] = useTransition();

  function handlePinSubmit(e: FormEvent) {
    e.preventDefault();
    setPinError("");
    startTransition(async () => {
      const res = await unlockExpensePin(pin);
      if (!res.ok) {
        setPinError(res.error || "Incorrect PIN.");
        return;
      }
      setIsLocked(false);
      const fresh = await getExpenseMeta();
      setMeta(fresh);
    });
  }

  async function handleFileChange(file: File | null) {
    if (!file) {
      setReceiptFile(null);
      return;
    }
    if (file.size > 4_000_000) {
      setStatus("Please choose a receipt photo under 4 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const base64 = dataUrl.split(",")[1] || "";
      if (base64) {
        setReceiptFile({ base64, name: file.name, mime: file.type || "image/jpeg" });
        setStatus("Receipt photo attached: " + file.name);
      }
    };
    reader.readAsDataURL(file);
  }

  function handleExpenseSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const amount = Number(fd.get("amount"));
    const purpose = String(fd.get("purpose") || "").trim();
    if (!Number.isFinite(amount) || amount <= 0 || !purpose) {
      setStatus("Enter a valid amount and purpose.");
      return;
    }
    setStatus("Saving expense to Subata Finance Ledger…");
    startTransition(async () => {
      const res = await submitExpense({
        payer,
        date: String(fd.get("date") || today),
        country,
        currency,
        amount,
        vendor: String(fd.get("vendor") || ""),
        category: String(fd.get("category") || "Office & Admin"),
        purpose,
        paymentMethod: String(fd.get("paymentMethod") || ""),
        businessStatus: String(fd.get("businessStatus") || "Business"),
        paymentStatus: String(fd.get("paymentStatus") || "Paid"),
        notes: String(fd.get("notes") || ""),
        ...(receiptFile
          ? {
              receiptBase64: receiptFile.base64,
              receiptName: receiptFile.name,
              receiptMime: receiptFile.mime,
            }
          : {}),
      });
      if (res.error) {
        setStatus("Error: " + res.error);
        return;
      }
      form.reset();
      setReceiptFile(null);
      setStatus("Expense logged to " + payer + " Entry (Row " + res.rowNumber + ").");
      const fresh = await getExpenseMeta();
      setMeta(fresh);
    });
  }

  if (isLocked) {
    return (
      <div className={styles.loginBackdrop}>
        <section className={styles.accessPanel} aria-labelledby="expense-pin-title">
          <div className={styles.accessBrand}>
            <div className={styles.accessBrandRow}>
              <img src="/settle-icon.webp" alt="Subata" width="48" height="48" />
              <div>
                <p className={styles.accessEyebrow}>Subata Realty · Team Expenses</p>
                <h1 id="expense-pin-title">{payer} Entry</h1>
              </div>
            </div>
            <p className={styles.accessSubtitle}>Mobile expense capture · Private team access</p>
          </div>
          <form className={styles.accessForm} onSubmit={handlePinSubmit}>
            <label htmlFor="team-pin">Team PIN</label>
            <input
              id="team-pin"
              type="password"
              inputMode="numeric"
              placeholder="Enter team PIN"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              required
            />
            {pinError && <p className={styles.accessError} role="alert">{pinError}</p>}
            <button type="submit" disabled={pending}>
              {pending ? "Checking…" : "Open Expense Form"}
            </button>
          </form>
        </section>
      </div>
    );
  }

  const allowedCurrencies = PAYER_CURRENCIES[payer];
  const myEntries =
    meta?.recentByPayer?.[payer] ??
    (meta?.recent || []).filter((r) => r.payer === payer).slice(0, 15);
  const myTotals = meta?.byPayer?.[payer] || { THB: 0, INR: 0, USD: 0, count: 0 };

  return (
    <div className={styles.mobileExpenseWrap}>
      <header className={styles.mobileExpenseHeader}>
        <div className={styles.brandTitle}>
          <img src="/settle-icon.webp" alt="" width="36" height="36" />
          <div>
            <h1>{payer} · Expense Entry</h1>
            <p className={styles.brandSub}>Subata Realty · Direct to Finance Master</p>
          </div>
        </div>
      </header>

      <section className={styles.financePanel}>
        <div className={styles.kpiGrid}>
          {(payer !== "Aneesh" || myTotals.THB > 0) && (
            <div className={styles.kpiCard}>
              <span>Your THB logged</span>
              <strong>฿{myTotals.THB.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
            </div>
          )}
          {payer === "Aneesh" ? (
            <>
              <div className={styles.kpiCard}>
                <span>Your INR logged</span>
                <strong>₹{myTotals.INR.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </div>
              <div className={styles.kpiCard}>
                <span>Your USD logged</span>
                <strong>${myTotals.USD.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </div>
            </>
          ) : (
            <>
              <div className={styles.kpiCard}>
                <span>Your USD logged</span>
                <strong>${myTotals.USD.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </div>
              <div className={styles.kpiCard}>
                <span>Your INR logged</span>
                <strong>₹{myTotals.INR.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              </div>
            </>
          )}
        </div>

        {meta && !meta.configured && (
          <p className={styles.accessError} role="alert">
            {meta.error}
          </p>
        )}

        <form onSubmit={handleExpenseSubmit} className={styles.mobileForm}>
          <div className={styles.currencyToggle} role="group" aria-label="Currency">
            {allowedCurrencies.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={currency === c}
                onClick={() => {
                  setCurrency(c);
                  if (c === "INR") setCountry("India");
                  if (c === "THB") setCountry("Thailand");
                }}
              >
                {currencySymbol[c] || ""} {c}
              </button>
            ))}
          </div>

          <div className={styles.fields}>
            <label>
              Date
              <input type="date" name="date" defaultValue={today} max={today} required />
            </label>
            <label>
              Amount ({currency})
              <input type="number" step="0.01" min="0.01" name="amount" inputMode="decimal" placeholder="0.00" required />
            </label>
            <label>
              Country
              <select value={country} onChange={(e) => setCountry(e.target.value)}>
                {(meta?.lists.countries || ["Thailand", "India", "Other"]).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Category
              <select name="category" defaultValue={meta?.lists.categories[0] || "Marketing"}>
                {(meta?.lists.categories || []).map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </label>
            <label>
              Vendor / Payee
              <input name="vendor" placeholder="e.g. Grab, PTT, Facebook Ads" />
            </label>
            <label>
              Payment Method
              <input name="paymentMethod" placeholder="e.g. Cash, KBank, Credit Card" />
            </label>
            <label>
              Business Status
              <select name="businessStatus" defaultValue="Business">
                {(meta?.lists.businessStatuses || ["Business", "Needs Review", "Personal"]).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Payment Status
              <select name="paymentStatus" defaultValue="Paid">
                {(meta?.lists.paymentStatuses || ["Paid", "Unpaid", "Pending"]).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>

          <label>
            Purpose / Description *
            <input name="purpose" placeholder="What was this expense for?" required />
          </label>
          <label>
            Receipt photo (optional — saved to Drive)
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
            />
          </label>
          <label>
            Notes (optional)
            <input name="notes" placeholder="Client, property, or extra context" />
          </label>

          <button type="submit" className={styles.primaryBtn} style={{ width: "100%", padding: "0.8rem" }} disabled={pending}>
            {pending ? "Submitting…" : "Submit Expense"}
          </button>
          {status && <p role="status" style={{ marginTop: "0.5rem", fontWeight: 600 }}>{status}</p>}
        </form>
      </section>

      <section className={styles.financePanel}>
        <h3>Your Recent Entries ({myEntries.length})</h3>
        {myEntries.length === 0 ? (
          <p className={styles.railMuted}>No entries loaded yet.</p>
        ) : (
          <ul className={styles.recentList}>
            {myEntries.map((item) => (
              <li key={item.rowNumber + "-" + item.purpose}>
                <div>
                  <strong>{item.purpose || item.category}</strong>
                  <small>
                    {item.date} · {item.category}
                    {item.vendor ? " · " + item.vendor : ""}
                    {item.evidenceUrl && (
                      <>
                        {" · "}
                        <a href={item.evidenceUrl} target="_blank" rel="noreferrer">
                          Receipt ↗
                        </a>
                      </>
                    )}
                  </small>
                </div>
                <span>
                  {currencySymbol[item.currency] || item.currency + " "}
                  {item.amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
