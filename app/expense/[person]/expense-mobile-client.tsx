"use client";

import { useEffect, useRef, useState, useTransition, type ChangeEvent, type FormEvent } from "react";
import { getExpenseMeta, submitExpense, unlockExpensePin, type ExpenseMeta, type ExpensePayer } from "../../expense-sync";
import styles from "../../preview.module.css";

import type { ExpenseCurrency, ReceiptDetails } from "./receipt-details";

type ExpenseFields = Required<ReceiptDetails>;
type ExpenseDraft = {
  values: ExpenseFields;
  manual: Partial<Record<keyof ExpenseFields, true>>;
  beforeScan: ReceiptDetails;
};

function clearSuggestions(draft: ExpenseDraft): ExpenseDraft {
  return { ...draft, values: { ...draft.values, ...draft.beforeScan }, beforeScan: {} };
}

function applySuggestions(draft: ExpenseDraft, suggestions: ReceiptDetails): ExpenseDraft {
  const { values, manual } = draft;
  const next = { ...values };
  const beforeScan: ReceiptDetails = {};
  function suggest<K extends keyof ExpenseFields>(key: K) {
    const value: ExpenseFields[K] | undefined = suggestions[key] as ExpenseFields[K] | undefined;
    if (value && !manual[key]) {
      beforeScan[key] = values[key];
      next[key] = value;
    }
  }
  suggest("amount");
  suggest("vendor");
  suggest("date");
  suggest("currency");
  suggest("country");
  suggest("purpose");
  suggest("paymentMethod");
  return { values: next, manual, beforeScan };
}

const currencySymbol: Record<string, string> = { THB: "฿", INR: "₹", USD: "$" };

const PAYER_CURRENCIES: Record<ExpensePayer, ExpenseCurrency[]> = {
  Amit: ["THB", "USD", "INR"],
  Alaknanda: ["THB", "USD", "INR"],
  Aneesh: ["INR", "USD", "THB"],
};

// Leave room under the Server Action limit for base64 encoding and the expense fields.
const maxReceiptBytes = 700_000;

async function prepareReceipt(file: File): Promise<File> {
  if (file.size <= maxReceiptBytes && /^image\/(?:jpeg|png|webp|bmp|gif|tiff)$/i.test(file.type)) return file;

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
  const [draft, setDraft] = useState<ExpenseDraft>(() => ({
    values: {
      currency: payer === "Aneesh" ? "INR" : "THB",
      country: payer === "Aneesh" ? "India" : "Thailand",
      date: today,
      amount: "",
      vendor: "",
      purpose: "",
      paymentMethod: "",
    },
    manual: {},
    beforeScan: {},
  }));
  const { currency, country } = draft.values;
  const [receiptFile, setReceiptFile] = useState<{ base64: string; name: string; mime: string } | null>(null);
  const [preparingReceipt, setPreparingReceipt] = useState(false);
  const [receiptStatus, setReceiptStatus] = useState("");
  const activeScan = useRef<AbortController | null>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [pending, startTransition] = useTransition();

  useEffect(() => () => activeScan.current?.abort(), []);

  function editFields(changes: Partial<ExpenseFields>) {
    setDraft((current) => {
      const manual = { ...current.manual };
      const beforeScan = { ...current.beforeScan };
      for (const key of Object.keys(changes) as (keyof ExpenseFields)[]) {
        manual[key] = true;
        delete beforeScan[key];
      }
      return { values: { ...current.values, ...changes }, manual, beforeScan };
    });
  }

  function removeReceipt() {
    activeScan.current?.abort();
    activeScan.current = null;
    setPreparingReceipt(false);
    setReceiptFile(null);
    setReceiptStatus("");
    setDraft(clearSuggestions);
  }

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

    removeReceipt();
    const scan = new AbortController();
    activeScan.current = scan;
    setPreparingReceipt(true);
    setReceiptStatus("Preparing receipt photo…");
    let photo: File;
    try {
      photo = await prepareReceipt(selected);
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = reject;
        reader.readAsDataURL(photo);
      });
      if (!base64) throw new Error("Receipt photo is empty.");
      if (scan.signal.aborted) return;
      setReceiptFile({ base64, name: photo.name, mime: photo.type || "image/jpeg" });
      setPreparingReceipt(false);
    } catch {
      if (!scan.signal.aborted) {
        setPreparingReceipt(false);
        setReceiptStatus("Could not attach this receipt. Try a JPEG or PNG.");
      }
      return;
    }

    setReceiptStatus("Reading receipt…");
    try {
      const { scanReceipt } = await import("./scan-receipt");
      const details = await scanReceipt(photo, scan.signal);
      if (scan.signal.aborted) return;
      if (details.date && details.date > today) delete details.date;
      if (details.country && meta && !meta.lists.countries.includes(details.country)) delete details.country;
      setDraft((current) => applySuggestions(current, details));
      setReceiptStatus(Object.values(details).some(Boolean)
        ? "Check the suggested details and edit them before submitting."
        : "Could not read the receipt clearly. Enter the details below.");
    } catch {
      if (!scan.signal.aborted) setReceiptStatus("Could not read the receipt. Enter the details below.");
    }
  }

  function handleExpenseSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (preparingReceipt || pending) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const amount = Number(fd.get("amount"));
    const purpose = String(fd.get("purpose") || "").trim();
    if (!Number.isFinite(amount) || amount <= 0 || !purpose) {
      setStatus("Enter a valid amount and purpose.");
      return;
    }
    activeScan.current?.abort();
    setReceiptStatus("");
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
      setDraft({
        values: { currency, country, date: today, amount: "", vendor: "", purpose: "", paymentMethod: "" },
        manual: {},
        beforeScan: {},
      });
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
        {meta && !meta.configured && (
          <p className={styles.accessError} role="alert">
            {meta.error}
          </p>
        )}

        <form onSubmit={handleExpenseSubmit} className={styles.mobileForm}>
          <div role="group" aria-label="Receipt photo (optional)">
            <div className={styles.currencyToggle}>
              <button className={styles.primaryBtn} type="button" disabled={pending} onClick={() => cameraInput.current?.click()}>
                Take photo
              </button>
              <button type="button" disabled={pending} onClick={() => attachmentInput.current?.click()}>
                Attach image
              </button>
            </div>
            <input ref={attachmentInput} type="file" accept="image/*" hidden onChange={handleFileChange} />
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFileChange} />
            {receiptFile && (
              <div className={styles.expenseReceiptPreview}>
                <img src={`data:${receiptFile.mime};base64,${receiptFile.base64}`} alt="Selected receipt" />
                <button type="button" disabled={pending} onClick={removeReceipt}>Remove photo</button>
              </div>
            )}
            {preparingReceipt && <button type="button" onClick={removeReceipt}>Remove photo</button>}
            {receiptStatus && <p role="status">{receiptStatus}</p>}
          </div>

          <div className={styles.currencyToggle} role="group" aria-label="Currency">
            {allowedCurrencies.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={currency === c}
                onClick={() => {
                  editFields(c === "INR" ? { currency: c, country: "India" }
                    : c === "THB" ? { currency: c, country: "Thailand" } : { currency: c });
                }}
              >
                {currencySymbol[c] || ""} {c}
              </button>
            ))}
          </div>

          <div className={styles.fields}>
            <label>
              Date
              <input type="date" name="date" value={draft.values.date} onChange={(e) => editFields({ date: e.target.value })} max={today} required />
            </label>
            <label>
              Amount ({currency})
              <input type="number" step="0.01" min="0.01" name="amount" value={draft.values.amount} onChange={(e) => editFields({ amount: e.target.value })} inputMode="decimal" placeholder="0.00" required />
            </label>
            <label>
              Country
              <select value={country} onChange={(e) => editFields({ country: e.target.value })}>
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
              <input name="vendor" value={draft.values.vendor} onChange={(e) => editFields({ vendor: e.target.value })} placeholder="e.g. Grab, PTT, Facebook Ads" />
            </label>
            <label>
              Payment Method
              <input name="paymentMethod" value={draft.values.paymentMethod} onChange={(e) => editFields({ paymentMethod: e.target.value })} placeholder="e.g. Cash, KBank, Credit Card" />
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
            <input name="purpose" value={draft.values.purpose} onChange={(e) => editFields({ purpose: e.target.value })} placeholder="What was this expense for?" required />
          </label>
          <label>
            Notes (optional)
            <input name="notes" placeholder="Client, property, or extra context" />
          </label>

          <button type="submit" className={styles.primaryBtn} style={{ width: "100%", padding: "0.8rem" }} disabled={pending || preparingReceipt}>
            {pending ? "Submitting…" : "Submit Expense"}
          </button>
          {status && <p role="status" style={{ marginTop: "0.5rem", fontWeight: 600 }}>{status}</p>}
        </form>
      </section>

      <section className={styles.financePanel}>
        <div className={styles.kpiGrid}>
          {allowedCurrencies.map((code) => (
            <div key={code} className={styles.kpiCard}>
              <span>Your {code} logged</span>
              <strong>{currencySymbol[code]}{myTotals[code].toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
            </div>
          ))}
        </div>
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
