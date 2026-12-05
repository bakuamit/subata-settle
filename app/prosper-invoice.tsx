"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { approveInvoice, checkProsperDuplicate } from "./history-actions";
import { DirectorStamp } from "./stamp";
import Image from "next/image";
import { formatAmount, parseAmount, vatRate } from "./amounts";
import { InvoiceAmountInWords, InvoicePaymentDetails } from "./invoice-details";
import {
  calculateProsperInvoice,
  prosperInvoiceNumber,
  prosperPeriod,
  prosperShare,
  type ProsperAmountBasis,
} from "./prosper-amounts";
import { formatInvoiceDate } from "./invoice-format";
import { backupInvoiceToSalesMaster } from "./sheets-sync";
import { uploadProsperSlip } from "./expense-sync";
import { saveToInvoiceHistory } from "./invoice-history-panel";
import { prepareSlipForDrive, scanProsperSlip, type PreparedSlip } from "./scan-prosper-slip";
import type { ProsperCopy } from "./history-types";
import styles from "./preview.module.css";

const agreement = "Property Management Agreement dated 01-Jan-2026";
const email = "enquiry@subatavillas.com";
const vatLabel = "ภาษีมูลค่าเพิ่ม / VAT " + vatRate + "%";

export function ProsperInvoice({
  developerField,
  invoiceDate,
  draftId,
  bankAccount,
  canSync,
  initialCopy,
}: {
  developerField?: ReactNode;
  invoiceDate: string;
  draftId: string;
  bankAccount: string;
  canSync: boolean;
  initialCopy?: ProsperCopy;
}) {
  const [date, setDate] = useState(initialCopy?.date ?? invoiceDate);
  const [period, setPeriod] = useState(
    () => initialCopy?.period ?? prosperPeriod(initialCopy?.receivedOn || initialCopy?.date || invoiceDate)
  );
  const [amountText, setAmountText] = useState(initialCopy?.amountText ?? "");
  const [basis, setBasis] = useState<ProsperAmountBasis>(initialCopy?.basis ?? "owner-inclusive");
  const [receivedOn, setReceivedOn] = useState(initialCopy?.receivedOn || "");
  const [bankReference, setBankReference] = useState(initialCopy?.bankReference || "");
  const [evidenceUrl, setEvidenceUrl] = useState(initialCopy?.evidenceUrl || "");
  const [stamp, setStamp] = useState(initialCopy?.stamp);
  const [confirmed, setConfirmed] = useState(false);

  // Payment slip image lives strictly in temporary page memory until uploaded to Google Drive.
  const [slip, setSlip] = useState<PreparedSlip | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState("");
  const [scanError, setScanError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const activeScan = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const manualEdits = useRef<{ date?: boolean; period?: boolean }>({});
  const submittingRef = useRef(false);

  const [syncing, startSync] = useTransition();
  const [saved, setSaved] = useState<{ invoiceNo?: string; message?: string; error?: string }>({
    invoiceNo: initialCopy?.invoiceNo,
  });
  const [historyStatus, setHistoryStatus] = useState("");
  const [draftPrint, setDraftPrint] = useState(false);

  useEffect(() => {
    if (initialCopy?.invoiceNo) {
      setSaved((current) =>
        current.invoiceNo === initialCopy.invoiceNo ? current : { ...current, invoiceNo: initialCopy.invoiceNo }
      );
    }
  }, [initialCopy?.invoiceNo]);

  useEffect(() => {
    const done = () => setDraftPrint(false);
    window.addEventListener("afterprint", done);
    return () => window.removeEventListener("afterprint", done);
  }, []);

  useEffect(() => {
    return () => {
      activeScan.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!slip?.previewUrl) return;
    const url = slip.previewUrl;
    return () => URL.revokeObjectURL(url);
  }, [slip?.previewUrl]);

  const invoiceNo = saved.invoiceNo;
  const amount = parseAmount(amountText);
  const invoice = calculateProsperInvoice(amount, basis);
  const validPeriod = Boolean(period.start && period.end && period.start <= period.end);
  const expectedNo = validPeriod ? prosperInvoiceNumber(period.start) : "";
  const description = "Owner’s " + prosperShare + "% Revenue Share under Property Management Agreement";
  const periodText = validPeriod
    ? formatInvoiceDate(period.start) + " to " + formatInvoiceDate(period.end)
    : "";
  const canPrint = Boolean(date && validPeriod && invoice.gross > BigInt(0));

  function prosperCopy(overrides?: Partial<ProsperCopy>): ProsperCopy {
    return {
      id: draftId,
      invoiceNo,
      series: "prosper",
      date,
      period,
      amountText,
      basis,
      receivedOn,
      bankReference: bankReference.trim() || undefined,
      evidenceUrl: evidenceUrl || undefined,
      stamp: stamp?.image ? stamp : undefined,
      ...overrides,
    };
  }

  function clearSlip() {
    activeScan.current?.abort();
    activeScan.current = null;
    setScanning(false);
    setSlip(null);
    setScanStatus("");
    setScanError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function processSlipFile(file: File) {
    if (invoiceNo) return;
    activeScan.current?.abort();
    const controller = new AbortController();
    activeScan.current = controller;
    setScanError("");
    setScanStatus("Preparing screenshot and scanning with local OCR…");
    setScanning(true);

    try {
      const prepared = await prepareSlipForDrive(file);
      if (controller.signal.aborted) {
        URL.revokeObjectURL(prepared.previewUrl);
        return;
      }
      setSlip(prepared);
      setEvidenceUrl("");

      const extracted = await scanProsperSlip(file, controller.signal);
      if (controller.signal.aborted) return;

      const found: string[] = [];
      const missing: string[] = [];

      if (extracted.amount) {
        setAmountText(extracted.amount);
        setBasis("owner-inclusive");
        const parsedAmt = parseAmount(extracted.amount);
        found.push("฿" + (parsedAmt !== null ? formatAmount(parsedAmt) : extracted.amount));
      } else {
        missing.push("amount");
      }

      if (extracted.date) {
        setReceivedOn(extracted.date);
        setDate(extracted.date);
        const inferred = prosperPeriod(extracted.date);
        if (inferred.start && inferred.end) {
          setPeriod(inferred);
          found.push(formatInvoiceDate(extracted.date));
          found.push("Period " + formatInvoiceDate(inferred.start) + " – " + formatInvoiceDate(inferred.end));
          const predicted = prosperInvoiceNumber(inferred.start);
          if (predicted) found.push(predicted);
        } else {
          found.push(formatInvoiceDate(extracted.date));
        }
        manualEdits.current = {};
      } else {
        missing.push("transfer date");
      }

      if (extracted.bankReference) {
        setBankReference(extracted.bankReference);
        found.push("Ref " + extracted.bankReference);
      }

      if (found.length) {
        const prefix = extracted.senderMatched ? "Read from Prosper payment advice: " : "Extracted from screenshot: ";
        const suffix = missing.length
          ? ` Please enter the ${missing.join(" and ")} manually, then review before approving.`
          : " Please verify the fields below before approving.";
        setScanStatus(prefix + found.join(" · ") + "." + suffix);
      } else {
        setScanStatus(
          "Screenshot attached for Google Drive, but OCR could not read the amount or date clearly. Enter the fields below manually."
        );
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setScanError(error instanceof Error ? error.message : "Could not scan this screenshot.");
      setScanStatus("");
    } finally {
      if (activeScan.current === controller) {
        setScanning(false);
      }
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) void processSlipFile(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (invoiceNo || syncing) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void processSlipFile(file);
  }

  function handlePaste(event: ClipboardEvent<HTMLElement>) {
    if (invoiceNo || syncing) return;
    const item = Array.from(event.clipboardData.items).find((entry) => entry.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (file) {
      event.preventDefault();
      void processSlipFile(file);
    }
  }

  function handleReceivedDateChange(nextDate: string) {
    setReceivedOn(nextDate);
    if (!nextDate) return;
    if (!manualEdits.current.date) setDate(nextDate);
    if (!manualEdits.current.period) {
      const inferred = prosperPeriod(nextDate);
      if (inferred.start && inferred.end) setPeriod(inferred);
    }
  }

  function printCurrent() {
    setDraftPrint(true);
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  }

  function storeDraft(print = false) {
    startSync(async () => {
      try {
        setHistoryStatus(await saveToInvoiceHistory(prosperCopy()));
        if (print) printCurrent();
      } catch (error) {
        setHistoryStatus(error instanceof Error ? error.message : "Could not save this invoice.");
      }
    });
  }

  function saveInvoice() {
    if (submittingRef.current || invoiceNo) return;
    submittingRef.current = true;
    startSync(async () => {
      try {
        setSaved((current) => ({ invoiceNo: current.invoiceNo }));

        // 1. Check whether this Prosper period / invoice number is already approved before uploading anything to Drive.
        const existing = await checkProsperDuplicate(period.start, period.end, expectedNo || undefined);
        if (existing.exists) {
          if (existing.evidenceUrl) setEvidenceUrl(existing.evidenceUrl);
          setSaved({
            error:
              `Already saved: ${existing.invoiceNo} is already approved for this period. Open it from Invoice History instead of saving again.`,
          });
          return;
        }

        // 2. Upload attached screenshot directly to Google Drive (never stored in browser or Vercel).
        let driveUrl = evidenceUrl;
        if (slip && !driveUrl) {
          const uploaded = await uploadProsperSlip({
            invoiceNo: expectedNo || undefined,
            date: receivedOn || date,
            periodStart: period.start,
            periodEnd: period.end,
            bankReference: bankReference.trim() || undefined,
            fileBase64: slip.base64,
            fileName: slip.name,
            fileMime: slip.mime,
          });
          if (uploaded.duplicate) {
            if (uploaded.evidenceUrl) setEvidenceUrl(uploaded.evidenceUrl);
            setSlip(null);
            setSaved({
              error:
                (uploaded.error || "This payment slip is already saved in Google Drive. Duplicate upload blocked.") +
                " The existing Google Drive file has been linked above — click Approve again only if this invoice has not been issued yet.",
            });
            return;
          }
          if (uploaded.error || !uploaded.evidenceUrl) {
            setSaved({
              error:
                (uploaded.error || "Could not upload payment screenshot to Google Drive.") +
                " Your invoice was not approved yet — please retry.",
            });
            return;
          }
          driveUrl = uploaded.evidenceUrl;
          setEvidenceUrl(driveUrl);
        }

        // 3. Issue and lock the invoice in Invoice Books.
        const copy = prosperCopy({ evidenceUrl: driveUrl || undefined });
        const result = await approveInvoice(copy, confirmed);
        if (result.error || !result.invoiceNo) {
          setSaved({ invoiceNo: result.invoiceNo, error: result.error || "Could not approve this invoice." });
          return;
        }

        // Lock the final invoice number in UI immediately so "Draft" disappears right away (even while backup runs).
        if (slip) setSlip(null);
        setSaved({
          invoiceNo: result.invoiceNo,
          message:
            `Tax invoice / receipt approved (${result.invoiceNo}).` +
            (driveUrl ? " Payment slip saved to Google Drive." : "") +
            " Backing up to Sales Master…",
        });

        // 4. Mirror to Sales Master without risking the already-approved UI state.
        let backupNote = "";
        try {
          const backup = await backupInvoiceToSalesMaster({
            requestId: copy.id,
            invoiceNo: result.invoiceNo,
            series: "prosper",
            date,
            customer: "Prosper Hospitality Co., Ltd.",
            developer: "Prosper",
            buyer: "",
            project: "Property Management Revenue Share",
            unit: "",
            base: Number(invoice.subtotal) / 100,
            vat: Number(invoice.vat) / 100,
            gross: Number(invoice.gross) / 100,
            wht: 0,
            net: Number(invoice.gross) / 100,
            periodStart: period.start,
            periodEnd: period.end,
            bankReference: bankReference.trim() || undefined,
            evidenceUrl: driveUrl || undefined,
            snapshot: JSON.stringify({ ...copy, invoiceNo: result.invoiceNo, confirmed: true }),
          });
          if (backup.backedUp || backup.invoiceNo) backupNote = " Backed up to Sales Master.";
          else if (backup.error) backupNote = " (Sales Master backup: " + backup.error + ")";
        } catch {
          backupNote = " (Sales Master backup unavailable; invoice is still approved.)";
        }

        const notes: string[] = ["Tax invoice / receipt approved (" + result.invoiceNo + ")."];
        if (driveUrl) notes.push("Payment slip saved to Google Drive.");
        if (backupNote) notes.push(backupNote.trim());
        setSaved({ invoiceNo: result.invoiceNo, message: notes.join(" ") });
      } finally {
        submittingRef.current = false;
      }
    });
  }

  return (
    <div className={styles.workspace} onPaste={handlePaste}>
      <section className={styles.editor}>
        <h1>Property Management · Prosper</h1>
        <p>Attach the SCB bank transfer screenshot to auto-fill Prosper’s twice-monthly VAT-inclusive Tax Invoice / Receipt.</p>

        {!invoiceNo && (
          <div
            className={`${styles.slipDropzone} ${dragActive ? styles.slipDropzoneActive : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            <div className={styles.slipDropHeader}>
              <div>
                <strong>Bank transfer screenshot (SCB Payment Advice)</strong>
                <p className={styles.privacyNote}>
                  Scanned locally with free OCR. Uploaded only to your Google Drive (<code>Subata Settle / Prosper Payment Slips</code>) on approval — never stored in browser or Vercel.
                </p>
              </div>
              <div className={styles.actions}>
                <button
                  type="button"
                  disabled={syncing || scanning}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {slip ? "Replace screenshot" : "Upload screenshot"}
                </button>
                {slip && (
                  <button type="button" disabled={syncing} onClick={clearSlip}>
                    Remove
                  </button>
                )}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={handleFileChange}
            />
            {!slip && (
              <p className={styles.privacyNote}>
                Drop an image here, click <strong>Upload screenshot</strong>, or press <strong>Ctrl+V / Cmd+V</strong> to paste a screenshot.
              </p>
            )}
            {scanning && <p role="status">Scanning payment advice with local OCR…</p>}
            {scanStatus && !scanning && <p role="status" className={styles.slipScanOk}>{scanStatus}</p>}
            {scanError && <p role="alert">{scanError}</p>}
            {slip && (
              <img
                src={slip.previewUrl}
                alt="Attached Prosper bank transfer advice preview"
                className={styles.slipPreview}
              />
            )}
          </div>
        )}

        {evidenceUrl && (
          <p className={styles.slipDriveLink}>
            Google Drive payment slip:{" "}
            <a href={evidenceUrl} target="_blank" rel="noreferrer">
              Open saved screenshot in Google Drive ↗
            </a>
          </p>
        )}

        <fieldset disabled={Boolean(invoiceNo) || syncing} className={styles.fields}>
          {developerField}
          <label>
            Bank receipt date
            <input
              type="date"
              max={invoiceDate}
              value={receivedOn}
              onChange={(event) => handleReceivedDateChange(event.target.value)}
            />
          </label>
          <label>
            Invoice date
            <input
              type="date"
              value={date}
              onChange={(event) => {
                manualEdits.current.date = true;
                setDate(event.target.value);
              }}
            />
          </label>
          <label>
            Invoice Number
            <input
              readOnly
              value={invoiceNo ?? (expectedNo ? `${expectedNo} (assigned on approval)` : "Assigned when issued")}
            />
          </label>
          <label>
            Period start
            <input
              type="date"
              value={period.start}
              onChange={(event) => {
                manualEdits.current.period = true;
                const start = event.target.value;
                setPeriod((current) => ({ ...current, start }));
              }}
            />
          </label>
          <label>
            Period end
            <input
              type="date"
              min={period.start}
              value={period.end}
              onChange={(event) => {
                manualEdits.current.period = true;
                const end = event.target.value;
                setPeriod((current) => ({ ...current, end }));
              }}
            />
          </label>
          <label>
            Amount received (THB)
            <input
              inputMode="decimal"
              value={amountText}
              placeholder="e.g. 71578.90"
              aria-invalid={Boolean(amountText && amount === null)}
              onChange={(event) => setAmountText(event.target.value)}
            />
          </label>
          <label>
            Amount basis
            <select value={basis} onChange={(event) => setBasis(event.target.value as ProsperAmountBasis)}>
              <option value="owner-inclusive">Owner’s 78% share, including VAT (bank amount)</option>
              <option value="owner-exclusive">Owner’s 78% share, before VAT</option>
              <option value="revenue-before-split">Gross revenue before split, VAT included in owner’s share</option>
            </select>
          </label>
          <label>
            Bank batch reference (optional)
            <input
              value={bankReference}
              maxLength={100}
              placeholder="e.g. 261130190959"
              onChange={(event) => setBankReference(event.target.value)}
            />
          </label>
        </fieldset>
        {!validPeriod && <p role="alert">Enter a valid period start and end date.</p>}
        {amountText && amount === null && <p role="alert">Enter a THB amount with up to two decimal places.</p>}
        {receivedOn && receivedOn > invoiceDate && (
          <p role="alert">Bank receipt date cannot be later than today.</p>
        )}

        <div className={styles.fields}>
          <div id="prosper-stamp-editor" />
        </div>
        <div className={styles.actions}>
          {!invoiceNo && (
            <button type="button" disabled={syncing || scanning} onClick={() => storeDraft()}>
              Save Draft
            </button>
          )}
          <button
            type="button"
            className={invoiceNo ? styles.primaryBtn : undefined}
            disabled={!canPrint || syncing}
            onClick={invoiceNo ? () => window.print() : printCurrent}
          >
            {invoiceNo ? "Print final invoice / Save as PDF" : "Print draft / Save PDF"}
          </button>
          {canSync && !invoiceNo && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />{" "}
                Prosper payment received &amp; details verified
              </label>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={!canPrint || !receivedOn || receivedOn > invoiceDate || !confirmed || syncing || scanning}
                onClick={saveInvoice}
              >
                {syncing ? "Approving & uploading slip…" : "Approve tax invoice / receipt"}
              </button>
            </>
          )}
          {invoiceNo && (
            <button type="button" onClick={() => window.location.reload()}>
              Start a new invoice
            </button>
          )}
        </div>
        {!canSync && <p>Connect Sales Master to issue numbered invoices. You can still save drafts.</p>}
        {saved.error && <p role="alert">{saved.error}</p>}
        {saved.message && <p role="status">{saved.message}</p>}
        {historyStatus && <p role="status">{historyStatus}</p>}
      </section>

      <article
        className={invoiceNo ? styles.invoice : styles.invoice + (draftPrint ? "" : " " + styles.draftPreview)}
        aria-label={invoiceNo ? "Prosper tax invoice and receipt" : "Prosper tax invoice and receipt draft"}
      >
        <header className={styles.invoiceHeader}>
          <div>
            <Image src="/subata-holdings-invoice.svg" alt="Subata Holdings" width={88} height={88} unoptimized />
            <p>
              <strong>บริษัท ซูบาต้า โฮลดิ้ง จำกัด / Subata Holdings Co., Ltd.</strong>
            </p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>80 Moo 11, Thepkrasattri, Thalang, Phuket 83110, Thailand</p>
            <p>เลขประจำตัวผู้เสียภาษี / Tax ID 0105565188996</p>
            <p>+66 (0) 657 311 044 · {email}</p>
          </div>
          <div>
            <h2>ใบกำกับภาษี / ใบเสร็จรับเงิน</h2>
            <p>
              <strong>Tax Invoice / Receipt</strong>
            </p>
            {!invoiceNo && <p className={styles.noPrint}>ฉบับร่าง / Draft</p>}
            <p>
              <strong>เลขที่ใบแจ้งหนี้ / Invoice Number</strong>{" "}
              {invoiceNo || expectedNo || "Pending issue"}
            </p>
            <p>
              <strong>วันที่ / Date</strong> {formatInvoiceDate(date)}
            </p>
          </div>
        </header>
        <div className={`${styles.invoiceParties} ${styles.customerDetails}`}>
          <div>
            <h3>ลูกค้า / Bill to</h3>
            <p className={styles.customerName}>Prosper Hospitality Co., Ltd.</p>
            <p>101/55 Moo 1, Paklok, Thalang, Phuket 83110, Thailand</p>
            <p>
              <strong>เลขประจำตัวผู้เสียภาษี / Tax ID</strong> 0835565013871
            </p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>+66 65 446 9455</p>
          </div>
          <div>
            <p>
              <strong>อ้างอิง / Reference</strong> {agreement}
            </p>
          </div>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th scope="col">
                  ลำดับ<small>No.</small>
                </th>
                <th scope="col">
                  รายการ<small>Description</small>
                </th>
                <th scope="col">
                  จำนวน<small>Quantity</small>
                </th>
                <th scope="col">
                  ราคาต่อหน่วย<small>Unit price (THB)</small>
                </th>
                <th scope="col">
                  จำนวนเงิน<small>Amount (THB)</small>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>1</td>
                <th scope="row">
                  {description}
                  {periodText && " for the period " + periodText}
                </th>
                <td>1</td>
                <td>{formatAmount(invoice.subtotal)}</td>
                <td>{formatAmount(invoice.subtotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className={styles.invoiceParties}>
          <InvoicePaymentDetails bank="Bangkok Bank" accountNumber={bankAccount} />
          <div>
            <dl aria-label="Tax and payment summary">
              <div>
                <dt>รวมเงิน / Subtotal</dt>
                <dd>{formatAmount(invoice.subtotal)}</dd>
              </div>
              <div>
                <dt>{vatLabel}</dt>
                <dd>{formatAmount(invoice.vat)}</dd>
              </div>
              <div>
                <dt>ยอดรวมทั้งสิ้น / Grand total</dt>
                <dd>{formatAmount(invoice.gross)}</dd>
              </div>
            </dl>
          </div>
        </div>
        <InvoiceAmountInWords amount={invoice.gross} />
        <footer className={`${styles.invoiceFooter} ${styles.signatureOnly}`}>
          <DirectorStamp key={draftId} editorId="prosper-stamp-editor" initial={stamp} onChange={setStamp} />
        </footer>
      </article>
    </div>
  );
}
