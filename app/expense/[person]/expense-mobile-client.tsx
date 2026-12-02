"use client";

import { useRef, useState, useTransition, type ChangeEvent, type FormEvent } from "react";
import { getExpenseMeta, submitExpense, unlockExpensePin, type ExpenseMeta, type ExpensePayer } from "../../expense-sync";
import styles from "../../preview.module.css";

type ExpenseCurrency = "THB" | "INR" | "USD";

const currencySymbol: Record<string, string> = { THB: "฿", INR: "₹", USD: "$" };

const PAYER_CURRENCIES: Record<ExpensePayer, ExpenseCurrency[]> = {
  Amit: ["THB", "USD", "INR"],
  Alaknanda: ["THB", "USD", "INR"],
  Aneesh: ["INR", "USD", "THB"],
};

// Leave room under the Server Action limit for base64 encoding and the expense fields.
const maxReceiptBytes = 700_000;

async function prepareReceipt(file: File): Promise<File> {
  if (file.size <= maxReceiptBytes) return file;

  const imageUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = imageUrl;
    await image.decode();

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not resize receipt photo.");

    for (const [maxDimension, quality] of [[1800, 0.8], [1200, 0.65]]) {
      const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (photo && photo.size <= maxReceiptBytes) {
        return new File([photo], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: photo.type });
      }
    }
    throw new Error("Receipt photo is too large.");
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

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
  const [readingReceipt, setReadingReceipt] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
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

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const selected = input.files?.[0];
    input.value = "";
    if (!selected) return;

    setReadingReceipt(true);
    setStatus("Preparing receipt photo…");
    try {
      const photo = await prepareReceipt(selected);
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = reject;
        reader.readAsDataURL(photo);
      });
      if (!base64) throw new Error("Receipt photo is empty.");
      setReceiptFile({ base64, name: photo.name, mime: photo.type || "image/jpeg" });
      setStatus("");
    } catch {
      setStatus("Could not attach this receipt. Try a smaller JPEG or PNG.");
    } finally {
      setReadingReceipt(false);
    }
  }

  function handleExpenseSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (readingReceipt || pending) return;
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
          {allowedCurrencies.map((code) => (
            <div key={code} className={styles.kpiCard}>
              <span>Your {code} logged</span>
              <strong>{currencySymbol[code]}{myTotals[code].toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
            </div>
          ))}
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
          <div role="group" aria-label="Receipt photo (optional)">
            <p>Receipt photo (optional)</p>
            <div className={styles.currencyToggle}>
              <button type="button" disabled={readingReceipt || pending} onClick={() => attachmentInput.current?.click()}>
                Attach image
              </button>
              <button type="button" disabled={readingReceipt || pending} onClick={() => cameraInput.current?.click()}>
                Take photo
              </button>
            </div>
            <input ref={attachmentInput} type="file" accept="image/*" hidden onChange={handleFileChange} />
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFileChange} />
            {receiptFile && <p role="status">Attached: {receiptFile.name}</p>}
          </div>
          <label>
            Notes (optional)
            <input name="notes" placeholder="Client, property, or extra context" />
          </label>

          <button type="submit" className={styles.primaryBtn} style={{ width: "100%", padding: "0.8rem" }} disabled={pending || readingReceipt}>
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
