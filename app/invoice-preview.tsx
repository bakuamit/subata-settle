"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { approveInvoice, updateApprovedInvoice } from "./history-actions";
import { Salesperson } from "./salesperson";
import { compactStamp, DirectorStamp } from "./stamp";
import Image from "next/image";
import {
  adjustedPrice, calculateInvoice, formatAmount, parseAmount, resolvePercentage,
  vatBasisLabels, vatRate, type PriceBasis, type VatBasis, type WithholdingRate,
} from "./amounts";
import { InvoiceAmountInWords, InvoicePaymentDetails } from "./invoice-details";
import { ProsperInvoice } from "./prosper-invoice";
import { formatInvoiceDate } from "./invoice-format";
import { backupInvoiceToSalesMaster, syncInvoice, syncReceipt } from "./sheets-sync";
import { saveInvoicePdfToDrive } from "./expense-sync";
import { InvoiceHistoryPanel, saveToInvoiceHistory, updateLocalInvoiceRecord } from "./invoice-history-panel";
import { buildInvoicePdfHtml } from "./invoice-pdf-html";
import type { EditableInvoice, InvoiceDetails, InvoiceLine as Line, ProsperCopy, SalesCopy } from "./history-types";
import { cents, paymentSchedule } from "./sale-pricing";
import styles from "./preview.module.css";

const commission: Omit<Line, "id"> = { description: "Commission", amount: "", basis: "inclusive", method: "percentage" };
import { profiles, type Developer } from "./vendors";
const withholdingRates: WithholdingRate[] = [3, 15, 1, 0];

export function InvoicePreview({ invoiceDate, draftId, prosperDraftId: initialProsperDraftId, bankAccount, prosperBankAccount, canSync, initialSale, savingSale, onGoToCollections, initialMode = "sales", modeSignal = 0, onModeChange, onDataChanged }: {
  initialSale?: SalesCopy;
  savingSale?: boolean;
  invoiceDate: string;
  draftId: string;
  prosperDraftId?: string;
  bankAccount: string;
  prosperBankAccount: string;
  canSync: boolean;
  onGoToCollections?: (invoiceNo: string) => void;
  initialMode?: "sales" | "prosper";
  modeSignal?: number;
  onModeChange?: (mode: "sales" | "prosper") => void;
  onDataChanged?: () => void;
}) {
  const nextId = useRef(1 + Math.max(0, ...(initialSale?.lines ?? []).map(line => line.id)));
  const [invoiceMode, setInvoiceMode] = useState<"sales" | "prosper">(initialSale ? "sales" : initialMode);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  function notifySaved() {
    setHistoryRefresh((n) => n + 1);
    onDataChanged?.();
  }
  useEffect(() => {
    if (modeSignal > 0) setInvoiceMode(initialMode);
  }, [initialMode, modeSignal]);
  function switchMode(mode: "sales" | "prosper") {
    setInvoiceMode(mode);
    onModeChange?.(mode);
  }
  const [stamp,setStamp]=useState(initialSale?.stamp);
  const [bonusNote,setBonusNote]=useState(initialSale?.bonusNote || "");
  const [bonusType,setBonusType]=useState(initialSale?.bonusType || "Fixed");
  const [subAgent,setSubAgent]=useState(initialSale?.subAgent);
  const [saleInput, setSaleInput] = useState(initialSale?.saleInput);
  const [currentTerms, setCurrentTerms] = useState(true);
  const [taxConfirmed, confirmTax] = useState(false);
  const initialDetails = {
    reference: "", client: "", unit: "", salesperson: "Amit Passi", date: invoiceDate,
    address: "", taxId: "", branch: "", draftId,
  };
  const drafts = useRef<Partial<Record<Developer | "", {
    billTo: string;
    details: InvoiceDetails;
    sellingPriceText: string;
    priceBasis: PriceBasis;
    customPriceText: string;
    withholding: WithholdingRate;
    lines: Line[];
  }>>>({});
  const [developer, setDeveloper] = useState<Developer | "">(initialSale?.developer as Developer || "");
  const [prosperCopy, setProsperCopy] = useState<ProsperCopy>();
  const [prosperDraftId, setProsperDraftId] = useState(initialProsperDraftId || draftId);
  const [prosperSession, setProsperSession] = useState(0);
  const [prosperOpenMessage, setProsperOpenMessage] = useState("");
  const [prosperAutoPrint, setProsperAutoPrint] = useState(0);
  const [saveState, setSaveState] = useState<{
    saleRef?: string; invoiceNo?: string; paymentInvoice?: string; message?: string;
    receiptDate?: string; cash?: string; charges?: string; receiptId?: string;
  }>({ message: initialSale ? "Enter the invoice date, review, then approve to assign a number." : undefined });
  const [pdfUrl, setPdfUrl] = useState(initialSale?.pdfUrl || "");
  const [editing, setEditing] = useState(false);
  const editSnapshot = useRef<SalesCopy | null>(null);
  const salesArticleRef = useRef<HTMLElement>(null);
  const [syncing, startSync] = useTransition();
  const invoiceNo = saveState.invoiceNo;
  const locked = Boolean(invoiceNo) && !editing;
  const [billTo, setBillTo] = useState(initialSale?.billTo || "");
  const [details, setDetails] = useState<InvoiceDetails>(initialSale ? {...initialSale.details,date:initialSale.details.date || invoiceDate} : initialDetails);
  const [sellingPriceText, setSellingPriceText] = useState(initialSale?.sellingPriceText || "");
  const [priceBasis, setPriceBasis] = useState<PriceBasis>(initialSale?.priceBasis || "developer");
  const [customPriceText, setCustomPriceText] = useState(initialSale?.customPriceText || "");
  const [withholding, setWithholding] = useState<WithholdingRate>(initialSale?.withholding ?? 3);
  const [lines, setLines] = useState<Line[]>(initialSale?.lines || [{ ...commission, id: 0 }]);
  const salePayments = saleInput ? paymentSchedule(
    cents(sellingPriceText), saleInput.schedule, saleInput.booking, saleInput.allocation,
    saleInput.transferDiscount || "", saleInput.bookingDifference,
  ) : [];
  const finalPaymentBalance = salePayments.at(-1)?.carry || 0;
  const sellingPrice = parseAmount(sellingPriceText);
  const customPrice = parseAmount(customPriceText);
  const profile = developer ? profiles[developer] : null;
  const percentageLines = lines.map((line) => line.method === "percentage"
    ? resolvePercentage(sellingPrice, customPrice, line.amount, priceBasis, line.basis, developer === "sansiri" && !currentTerms)
    : null);
  const sansiriTerms = developer === "sansiri" && currentTerms;
  const titleFeeColumns = developer === "title";
  const invoice = calculateInvoice(lines.map((line, index) => ({
    amount: line.method === "fixed" ? parseAmount(line.amount) : percentageLines[index]?.amount ?? null,
    basis: line.basis,
  })), withholding, sansiriTerms);
  const printedLines = lines.map((line, index) => ({
    line, amount: invoice.lines[index], percentage: percentageLines[index],
  })).filter(({ line }) => line.amount.trim());
  const canPrint = Boolean(developer && billTo.trim() && details.date && invoice.gross > BigInt(0)
    && lines.every((line, index) => !line.amount.trim()
      || (line.description.trim() && invoice.lines[index] !== null)));

  const [draftPrint,setDraftPrint]=useState(false);
  useEffect(()=>{
    const fit=()=>{const node=document.querySelector<HTMLElement>('article[aria-label="Invoice draft"]');if(!node || !node.getBoundingClientRect().height)return;node.style.removeProperty("zoom");const h=node.getBoundingClientRect().height;node.style.zoom=String(Math.min(1,1000/h));};
    const reset=()=>document.querySelector<HTMLElement>('article[aria-label="Invoice draft"]')?.style.removeProperty("zoom");
    window.addEventListener("beforeprint",fit);window.addEventListener("afterprint",reset);
    return()=>{window.removeEventListener("beforeprint",fit);window.removeEventListener("afterprint",reset)};
  },[]);
  useEffect(()=>{const done=()=>setDraftPrint(false);window.addEventListener("afterprint",done);return()=>window.removeEventListener("afterprint",done)},[]);
  function printCurrent() {setDraftPrint(true);requestAnimationFrame(()=>requestAnimationFrame(()=>window.print()));}
  function selectDeveloper(value: Developer | "") {
    setSaleInput(undefined);
    setCurrentTerms(true);
    confirmTax(false);
    if (invoiceNo) delete drafts.current[developer];
    else drafts.current[developer] = { billTo, details, sellingPriceText, priceBasis, customPriceText, withholding, lines };
    const saved = drafts.current[value];
    const selected = value ? profiles[value] : null;
    setDeveloper(value);
    setSaveState({});
    setBillTo(saved?.billTo ?? selected?.billTo ?? "");
    setDetails(saved?.details ?? {
      ...initialDetails,
      address: selected?.address ?? "",
      taxId: selected?.taxId ?? "",
      branch: value === "sansiri" ? "00000" : "",
      draftId: crypto.randomUUID(),
    });
    setSellingPriceText(saved?.sellingPriceText ?? "");
    setPriceBasis(saved?.priceBasis ?? (value === "sansiri" ? "selling" : "developer"));
    setCustomPriceText(saved?.customPriceText ?? "");
    setWithholding(saved?.withholding ?? 3);
    if (saved) {
      setLines(saved.lines);
      return;
    }
    const preset: Omit<Line, "id">[] = [commission];
    if (value === "sansiri") {
      preset.push({ ...commission, description: "Incentive" });
      preset.push({ description: "Cash bonus", method: "fixed", amount: "", basis: "inclusive" });
    }
    if (value === "origin") {
      preset.push({ description: "Incentive", method: "fixed", amount: "", basis: "inclusive" });
    }
    setLines(preset.map((line) => ({ ...line, id: nextId.current++ })));
  }

  function updateLine(id: number, patch: Partial<Omit<Line, "id">>) {
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
  }

  function updateDetail(key: keyof InvoiceDetails, value: string) {
    setDetails((current) => ({ ...current, [key]: value }));
  }

  const totals = [
    ["รวมเงิน", "Subtotal", invoice.subtotal, false],
    ["ภาษีมูลค่าเพิ่ม", "VAT " + vatRate + "%", invoice.vat, false],
    ["ยอดรวมทั้งสิ้น", "Invoice total", invoice.gross, false],
    ["หักภาษี ณ ที่จ่าย", "Less WHT " + withholding + "%", invoice.withholding, true],
    ["ยอดชำระสุทธิ", "Net payable", invoice.net, false],
  ] as const;
  const developerField = (
    <label>Developer / customer
      <select disabled={Boolean(saleInput)} value={developer} onChange={(event) => selectDeveloper(event.target.value as Developer | "")}>
        <option value="">Select a customer</option>
        {Object.entries(profiles).filter(([key]) => key !== "prosper" && (key !== "canvaz" || developer === "canvaz")).map(([id, profile]) => <option key={id} value={id}>{profile.name}</option>)}
      </select>
    </label>
  );

  function salesCopy(number = invoiceNo, nextPdfUrl = pdfUrl): SalesCopy {
    return {
      id: details.draftId, invoiceNo: number, pdfUrl: nextPdfUrl || undefined, series: "sales", developer, billTo, saleInput,
      saleRef: saveState.saleRef, stamp,bonusType,bonusNote,subAgent,sansiriTerms, details, sellingPriceText, priceBasis, customPriceText, withholding, lines,
    };
  }

  function startEditing() {
    editSnapshot.current = salesCopy();
    setEditing(true);
    setSaveState((state) => ({ ...state, message: undefined }));
  }

  function cancelEditing() {
    const snap = editSnapshot.current;
    if (snap) {
      setBillTo(snap.billTo);
      setDetails(snap.details);
      setSellingPriceText(snap.sellingPriceText);
      setPriceBasis(snap.priceBasis);
      setCustomPriceText(snap.customPriceText);
      setWithholding(snap.withholding);
      setStamp(snap.stamp);
      setBonusNote(snap.bonusNote || "");
      setBonusType(snap.bonusType || "Fixed");
      setSubAgent(snap.subAgent);
      setLines(snap.lines);
      setPdfUrl(snap.pdfUrl || "");
    }
    setEditing(false);
    setSaveState((state) => ({ ...state, message: "Edit cancelled — original saved invoice restored." }));
  }

  function storeDraft(print = false) {
    startSync(async () => {
      try {
        const packedStamp = await compactStamp(stamp);
        if (packedStamp !== stamp) setStamp(packedStamp);
        const message = await saveToInvoiceHistory({ ...salesCopy(), stamp: packedStamp });
        setSaveState(state => ({ ...state, message }));
        notifySaved();
        if (print) window.print();
      } catch (error) {
        setSaveState(state => ({ ...state, message: error instanceof Error ? error.message : "Could not save this invoice." }));
      }
    });
  }

  function startNewProsperInvoice() {
    setProsperSession((n) => n + 1);
    setProsperOpenMessage("");
    setProsperAutoPrint(0);
    setProsperCopy(undefined);
    setProsperDraftId(crypto.randomUUID());
  }

  function openHistory(record: EditableInvoice, reuse: boolean, print = false) {
    const id = reuse ? crypto.randomUUID() : record.id;
    const invoiceNo = reuse ? undefined : record.invoiceNo;
    if (record.series === "prosper") {
      switchMode("prosper");
      const openMessage = reuse
        ? "New draft copied. Update the dates and amount, then save it separately."
        : invoiceNo
          ? "Opened the saved invoice. Click Edit saved invoice to make changes and overwrite it."
          : "Opened the saved draft.";
      const nextSession = prosperSession + 1;
      setProsperSession(nextSession);
      setProsperOpenMessage(openMessage);
      setProsperAutoPrint(print ? nextSession : 0);
      setProsperCopy({
        ...record,
        id,
        invoiceNo,
        pdfUrl: reuse ? undefined : record.pdfUrl,
        receivedOn: reuse ? undefined : record.receivedOn,
        evidenceUrl: reuse ? undefined : record.evidenceUrl,
        bankReference: reuse ? undefined : record.bankReference,
        date: reuse ? invoiceDate : record.date,
      });
      return;
    }
    setEditing(false);
    if (!record.invoiceNo && record.saleInput &&
        (record.developer === "sansiri" || (record.developer === "canvaz" && /canvaz.*palette/i.test(record.details.reference))) &&
        !record.sansiriTerms) {
      const net = cents(record.sellingPriceText) - cents(record.saleInput.transferDiscount || "");
      record = { ...record, developer: "sansiri", billTo: record.billTo || profiles.sansiri.billTo,
        details: { ...record.details, address: record.details.address || profiles.sansiri.address, taxId: record.details.taxId || profiles.sansiri.taxId },
        ...(record.priceBasis === "selling" ? { priceBasis: "custom", customPriceText: (net/100).toFixed(2) } : {}),
        sansiriTerms: true };
    }
    setCurrentTerms(!record.invoiceNo || !!record.sansiriTerms || reuse);
    setSaleInput(!reuse ? record.saleInput : undefined);
    confirmTax(false);
    const message = reuse ? "New draft copied. Enter the new sale details and save it separately." : "Opened the saved invoice. Click Edit saved invoice to make changes and overwrite it.";
    setSaveState({ invoiceNo, message, saleRef: !reuse ? record.saleRef : undefined });
    switchMode("sales");
    setPdfUrl(reuse ? "" : record.pdfUrl || "");
    setDeveloper(Object.hasOwn(profiles, record.developer) && (record.developer !== "prosper" || record.saleInput)
      ? record.developer as Developer : "other");
    setBillTo(record.billTo);
    setDetails({ ...record.details, draftId: id, date: reuse || !record.invoiceNo && !record.details.date ? invoiceDate : record.details.date });
    setSellingPriceText(record.sellingPriceText);
    setPriceBasis(record.priceBasis);
    setCustomPriceText(record.customPriceText);
    setWithholding(record.withholding);
    setStamp(record.stamp);setBonusNote(record.bonusNote || "");setBonusType(record.bonusType || "Fixed");setSubAgent(record.subAgent);
    setLines(record.lines);
    nextId.current = Math.max(nextId.current, ...record.lines.map(line => line.id + 1));
    if(print)printCurrent();
  }

  function saveInvoice() {
    startSync(async () => {
      const packedStamp = await compactStamp(stamp);
      if (packedStamp !== stamp) setStamp(packedStamp);
      const copy = { ...salesCopy(), stamp: packedStamp };
      const r = await approveInvoice(copy, (!saleInput && developer !== "sansiri") || taxConfirmed);
      if (r.error || !r.invoiceNo) {
        setSaveState((x) => ({ ...x, invoiceNo: r.invoiceNo, message: r.error || "Could not approve invoice." }));
        return;
      }
      updateLocalInvoiceRecord(r.record);
      notifySaved();
      setSaveState((x) => ({ ...x, invoiceNo: r.invoiceNo, message: `Invoice approved (${r.invoiceNo}). Saving PDF to Google Drive & backing up…` }));

      let savedPdfUrl = pdfUrl;
      let pdfNote = "";
      try {
        const html = await buildInvoicePdfHtml(salesArticleRef.current, r.invoiceNo);
        if (html) {
          const pdfRes = await saveInvoicePdfToDrive({
            invoiceNo: r.invoiceNo,
            label: profile?.name || developer || billTo,
            html,
          });
          if (pdfRes.pdfUrl) {
            savedPdfUrl = pdfRes.pdfUrl;
            setPdfUrl(savedPdfUrl);
            pdfNote = " Invoice PDF saved to Google Drive (Saved Invoices).";
            const withPdf = await updateApprovedInvoice({ ...copy, invoiceNo: r.invoiceNo, pdfUrl: savedPdfUrl });
            updateLocalInvoiceRecord(withPdf.record);
            notifySaved();
          } else if (pdfRes.error) {
            pdfNote = " (Drive PDF: " + pdfRes.error + ")";
          }
        }
      } catch {
        pdfNote = " (Drive PDF export unavailable; you can still Print / Save as PDF.)";
      }

      const commissionGross = printedLines
        .filter(({ line }) => line.method === "percentage")
        .reduce((sum, { amount }) => sum + (amount ? amount.gross : BigInt(0)), BigInt(0));
      const bonusGross = invoice.gross - commissionGross;
      let backupNote = "";
      try {
        const backup = await backupInvoiceToSalesMaster({
          requestId: copy.id,
          invoiceNo: r.invoiceNo,
          series: "sales",
          date: details.date,
          customer: billTo,
          developer: profile?.name || developer || billTo,
          buyer: details.client,
          project: details.reference,
          unit: details.unit,
          saleRef: saveState.saleRef,
          sellingPrice: sellingPrice !== null ? Number(sellingPrice) / 100 : undefined,
          commissionBase: customPrice !== null ? Number(customPrice) / 100 : sellingPrice !== null ? Number(sellingPrice) / 100 : undefined,
          commission: Number(commissionGross) / 100,
          bonus: Number(bonusGross) / 100,
          base: Number(invoice.subtotal) / 100,
          vat: Number(invoice.vat) / 100,
          gross: Number(invoice.gross) / 100,
          wht: Number(invoice.withholding) / 100,
          net: Number(invoice.net) / 100,
          snapshot: JSON.stringify({ ...copy, invoiceNo: r.invoiceNo, pdfUrl: savedPdfUrl || undefined, taxConfirmed }),
        });
        backupNote = backup.backedUp || backup.invoiceNo
          ? " Backed up to Sales Master."
          : backup.error
          ? " (Sales Master backup: " + backup.error + ")"
          : "";
      } catch {
        backupNote = " (Sales Master backup unavailable.)";
      }
      setSaveState((x) => ({ ...x, invoiceNo: r.invoiceNo, message: `Invoice approved (${r.invoiceNo}).${pdfNote}${backupNote}` }));
    });
  }

  function saveEditedInvoice() {
    if (!invoiceNo) return;
    startSync(async () => {
      setSaveState((x) => ({ ...x, message: `Saving changes and overwriting ${invoiceNo}…` }));

      let nextPdfUrl = pdfUrl;
      let pdfNote = "";
      try {
        const html = await buildInvoicePdfHtml(salesArticleRef.current, invoiceNo);
        if (html) {
          const pdfRes = await saveInvoicePdfToDrive({
            invoiceNo,
            label: profile?.name || developer || billTo,
            html,
          });
          if (pdfRes.pdfUrl) {
            nextPdfUrl = pdfRes.pdfUrl;
            setPdfUrl(nextPdfUrl);
            pdfNote = pdfRes.overwritten
              ? " Google Drive PDF overwritten (single latest copy)."
              : " Invoice PDF saved to Google Drive (Saved Invoices).";
          } else if (pdfRes.error) {
            pdfNote = " (Drive PDF: " + pdfRes.error + ")";
          }
        }
      } catch {
        pdfNote = " (Drive PDF update unavailable.)";
      }

      const packedStamp = await compactStamp(stamp);
      if (packedStamp !== stamp) setStamp(packedStamp);
      const updatedCopy = { ...salesCopy(invoiceNo, nextPdfUrl), stamp: packedStamp };
      const r = await updateApprovedInvoice(updatedCopy);
      if (r.error || !r.invoiceNo) {
        setSaveState((x) => ({ ...x, message: r.error || "Could not overwrite this saved invoice." }));
        return;
      }
      updateLocalInvoiceRecord(r.record);
      notifySaved();

      const commissionGross = printedLines
        .filter(({ line }) => line.method === "percentage")
        .reduce((sum, { amount }) => sum + (amount ? amount.gross : BigInt(0)), BigInt(0));
      const bonusGross = invoice.gross - commissionGross;
      let backupNote = "";
      try {
        const backup = await backupInvoiceToSalesMaster({
          requestId: updatedCopy.id,
          invoiceNo,
          series: "sales",
          date: details.date,
          customer: billTo,
          developer: profile?.name || developer || billTo,
          buyer: details.client,
          project: details.reference,
          unit: details.unit,
          saleRef: saveState.saleRef,
          sellingPrice: sellingPrice !== null ? Number(sellingPrice) / 100 : undefined,
          commissionBase: customPrice !== null ? Number(customPrice) / 100 : sellingPrice !== null ? Number(sellingPrice) / 100 : undefined,
          commission: Number(commissionGross) / 100,
          bonus: Number(bonusGross) / 100,
          base: Number(invoice.subtotal) / 100,
          vat: Number(invoice.vat) / 100,
          gross: Number(invoice.gross) / 100,
          wht: Number(invoice.withholding) / 100,
          net: Number(invoice.net) / 100,
          overwrite: true,
          snapshot: JSON.stringify({ ...updatedCopy, taxConfirmed: true }),
        });
        backupNote = backup.backedUp || backup.invoiceNo
          ? " Sales Master row updated in place."
          : backup.error
          ? " (Sales Master: " + backup.error + ")"
          : "";
      } catch {
        backupNote = " (Sales Master update unavailable.)";
      }

      setEditing(false);
      setSaveState((x) => ({
        ...x,
        invoiceNo,
        message: `Saved changes to ${invoiceNo} (previous version overwritten).${pdfNote}${backupNote}`,
      }));
    });
  }

  function recordReceipt() {
    const amount = parseAmount(saveState.cash ?? "");
    const charges = parseAmount(saveState.charges || "0");
    const paymentInvoice = invoiceNo ?? saveState.paymentInvoice?.trim().toUpperCase();
    const date = saveState.receiptDate;
    if (!amount || charges === null || !date || !paymentInvoice) return;
    const requestId = saveState.receiptId ?? crypto.randomUUID();
    setSaveState((state) => ({ ...state, receiptId: requestId }));
    startSync(async () => {
      const result = await syncReceipt({
        requestId, invoiceNo: paymentInvoice, date,
        amount: Number(amount) / 100, charges: Number(charges) / 100,
      });
      setSaveState((state) => ({
        ...state, message: result.error ?? "Payment saved to Collections Log.",
        ...(result.received ? { cash: "", charges: "", receiptDate: "", receiptId: undefined } : {}),
      }));
    });
  }

  return (
    <>
    <div className={styles.subTabs} role="tablist" aria-label="Invoice type">
      <button
        type="button"
        role="tab"
        aria-selected={invoiceMode === "sales"}
        onClick={() => switchMode("sales")}
      >
        Developer Sales Invoice
      </button>
      <button
        type="button"
        role="tab"
        className={styles.prosperTab}
        aria-selected={invoiceMode === "prosper"}
        onClick={() => switchMode("prosper")}
      >
        Property Management (Prosper)
      </button>
    </div>
    <InvoiceHistoryPanel series={invoiceMode} refreshSignal={historyRefresh} onOpen={openHistory} onChanged={onDataChanged} />
    <div hidden={invoiceMode === "prosper"} className={styles.workspace}>
      <section className={styles.editor}>
        <h1>Subata Settle</h1>
        {saleInput && <details><summary>Sale details and payment schedule</summary>
          <p>Asking price ฿{saleInput.asking} · Initial discount {saleInput.discountPercent && <>{saleInput.discountPercent}% · </>}฿{saleInput.discount || "0"} · SPA ฿{sellingPriceText}</p>
          {Number(saleInput.transferDiscount) > 0 && <p>Transfer discount at handover ฿{Number(saleInput.transferDiscount).toLocaleString("en-GB")} · Buyer price after both discounts ฿{((cents(sellingPriceText) - cents(saleInput.transferDiscount || ""))/100).toLocaleString("en-GB")}</p>}
          {Number(saleInput.booking) > 0 && <p>Booking ฿{saleInput.booking} · {saleInput.allocation === "Contract" ? "Credited to contract" : saleInput.allocation === "Transfer" ? "Credited at transfer" : "Applied to handover expenses"} · {saleInput.bookingStatus}</p>}
          {saleInput.schedule.map((row, index) => <p key={index}>
            {row.label} · {row.percent}% · {row.date || "Date pending"} · Due THB {(salePayments[index].due / 100).toLocaleString("en-GB")}
            {row.applyBookingDifference && <> · Booking difference THB {saleInput.bookingDifference}</>}
            {Number(row.paymentDifference) !== 0 && row.paymentDifference && <> · Payment difference THB {row.paymentDifference}</>}
          </p>)}
          {finalPaymentBalance !== 0 && <p>{finalPaymentBalance > 0 ? "Shortfall after final instalment" : "Unapplied credit after final instalment"} · THB {(Math.abs(finalPaymentBalance) / 100).toLocaleString("en-GB")}</p>}
          <p>{[saleInput.tenure,saleInput.handover && "Handover "+saleInput.handover,saleInput.developerAgent && "Developer agent "+saleInput.developerAgent].filter(Boolean).join(" · ")}</p>
          <p>{[...saleInput.promotions,saleInput.promotionNotes].filter(Boolean).join(" · ")}</p>
          {Number(saleInput.cashback)>0 && <p>Cashback {saleInput.currency} {saleInput.cashback} · {saleInput.funder}</p>}
          {saleInput.evidence && <p>Evidence · {saleInput.evidence}</p>}
        </details>}
        <p>Enter the selling price, then add each fee as a percentage or a fixed amount.</p>
        {pdfUrl && (
          <p className={styles.slipDriveLink}>
            Saved invoice PDF (Google Drive → <code>Subata Settle / Saved Invoices</code>):{" "}
            <a href={pdfUrl} target="_blank" rel="noreferrer">
              Open latest invoice PDF ↗
            </a>
          </p>
        )}
        <fieldset disabled={locked || syncing} onChange={() => confirmTax(false)}>
        <div className={styles.fields}>
          {developerField}
          <label>Bill to
            <input value={billTo} onChange={(event) => setBillTo(event.target.value)} />
          </label>
          <label>Billing address
            <textarea rows={2} value={details.address} onChange={(event) => updateDetail("address", event.target.value)} />
          </label>
          <label>VAT / tax ID
            <input inputMode="numeric" value={details.taxId} onChange={(event) => updateDetail("taxId", event.target.value)} />
          </label>
          <label>Branch code
            <input inputMode="numeric" maxLength={5} placeholder="00000 for head office" value={details.branch}
              onChange={(event) => updateDetail("branch", event.target.value.replace(/\D/g, ""))} />
          </label>
          <label>Invoice date
            <input type="date" value={details.date} onChange={(event) => updateDetail("date", event.target.value)} />
          </label>
          <label>Invoice Number
            <input readOnly value={invoiceNo ?? "Assigned when issued"} />
          </label>
          <Salesperson value={details.salesperson} onChange={v=>updateDetail("salesperson",v)}/>
          <label>Project code (3 letters)<input maxLength={3} pattern="[A-Z]{3}" value={details.projectCode || ""} placeholder="CAZ / BRI / THG" onChange={e=>updateDetail("projectCode",e.target.value.toUpperCase())}/></label>
          <label>Client name
            <input value={details.client} onChange={(event) => updateDetail("client", event.target.value)} />
          </label>
          <label>Project
            <input value={details.reference} onChange={(event) => updateDetail("reference", event.target.value)} />
          </label>
          <label>Unit number
            <input value={details.unit} onChange={(event) => updateDetail("unit", event.target.value)} />
          </label>
          <label>{saleInput ? "SPA price (THB)" : sansiriTerms ? "Net commissionable selling price (THB)" : "Actual selling price (THB)"}
            <input readOnly={!!saleInput && sansiriTerms} inputMode="decimal" value={sellingPriceText}
              onChange={(event) => setSellingPriceText(event.target.value)} />
          </label>
          <label>Percentage basis
            <select value={priceBasis} onChange={(event) => setPriceBasis(event.target.value as PriceBasis)}>
              <option value="developer">Developer default</option>
              <option value="selling">Actual selling price</option>
              <option value="adjusted">VAT-adjusted selling price</option>
              <option value="custom">Developer-provided amount</option>
            </select>
          </label>
          {priceBasis === "custom" && <label>{sansiriTerms ? "Net commission base (THB)" : "Developer-provided amount (THB)"}
            <input inputMode="decimal" value={customPriceText}
              onChange={(event) => setCustomPriceText(event.target.value)} />
          </label>}
          <label>Expected withholding
            <select value={withholding} onChange={(event) => {
              const rate = withholdingRates.find((value) => String(value) === event.target.value);
              if (rate !== undefined) setWithholding(rate);
            }}>
              {withholdingRates.map((rate) => <option key={rate} value={rate}>{rate ? rate + "%" : "None"}</option>)}
            </select>
          </label>
        </div>
        {profile && priceBasis === "developer" && <p>{profile.guidance}</p>}
        {sellingPrice !== null && ((developer === "sansiri" && !currentTerms && priceBasis === "developer") || priceBasis === "adjusted") && (
          <p>VAT-adjusted price: ฿{formatAmount(sellingPrice)} ÷ 1.07 = <strong>฿{formatAmount(adjustedPrice(sellingPrice))}</strong></p>
        )}
        {lines.map((line, index) => (
          <fieldset className={styles.fields} key={line.id}>
            <legend>Line item {index + 1}</legend>
            <label>Description
              <input value={line.description} onChange={(event) => updateLine(line.id, { description: event.target.value })} />
            </label>
            <label>Calculation
              <select value={line.method} onChange={(event) => updateLine(line.id, {
                method: event.target.value === "fixed" ? "fixed" : "percentage",
                amount: "",
              })}>
                <option value="percentage">Percentage</option>
                <option value="fixed">Fixed amount</option>
              </select>
            </label>
            <label>{line.method === "percentage" ? "Rate (%)" : "Amount (THB)"}
              <input inputMode="decimal" value={line.amount}
                aria-invalid={Boolean(line.amount && invoice.lines[index] === null)}
                onChange={(event) => updateLine(line.id, { amount: event.target.value })} />
            </label>
            <label>VAT basis
              <select value={line.basis} onChange={(event) => updateLine(line.id, {
                basis: event.target.value === "exclusive" ? "exclusive" : "inclusive",
              })}>
                <option value="inclusive">{vatBasisLabels.inclusive}</option>
                <option value="exclusive">{vatBasisLabels.exclusive}</option>
              </select>
            </label>
            {lines.length > 1 && <button type="button" onClick={() =>
              setLines((current) => current.filter((item) => item.id !== line.id))
            }>Remove line</button>}
            {line.amount && invoice.lines[index] === null && (
              <p role="alert">{line.method === "percentage"
                ? "Enter a rate from 0 to 100 and a valid price for the selected basis."
                : "Enter a THB amount with up to two decimal places."}</p>
            )}
          </fieldset>
        ))}
        </fieldset>
        <div className={styles.fields}>
          <label>Agency<input disabled={locked || syncing} value={details.agency || "Subata Holdings Co., Ltd."} onChange={e=>updateDetail("agency",e.target.value)}/></label>
          <label>Special bonus note<textarea rows={2} disabled={locked || syncing} value={bonusNote} maxLength={600} onChange={e=>setBonusNote(e.target.value)}/></label>
          <div id="sales-stamp-editor"/>
        </div>
        <div className={styles.actions}>
          <button type="button" disabled={locked || syncing} onClick={() => {
            const id = nextId.current++;
            setLines((current) => [...current, { ...commission, id, description: "" }]);
          }}>Add line item</button>
          {!invoiceNo && <button type="button" disabled={!developer || syncing || savingSale} onClick={() => storeDraft()}>Save Draft</button>}
          <button type="button" className={invoiceNo && !editing ? styles.primaryBtn : undefined} disabled={!developer || syncing} onClick={printCurrent}>{invoiceNo ? "Print final invoice / Save as PDF" : "Print draft / Save PDF"}</button>
        </div>
        {canSync && !invoiceNo && (
          <div className={styles.fields}>
            <label>Existing sale reference (optional)
              <input value={saveState.saleRef ?? ""} disabled={syncing}
                onChange={(event) => setSaveState((state) => ({ ...state, saleRef: event.target.value }))} />
            </label>
            {(saleInput || developer === "sansiri") && <label><input type="checkbox" checked={taxConfirmed} onChange={e => confirmTax(e.target.checked)} />I approve the billing details, fee amounts, VAT and withholding shown on this invoice.</label>}
            <button type="button" disabled={syncing || savingSale || ((saleInput || developer === "sansiri") && !taxConfirmed) || !canPrint || !details.client.trim() ||
              !details.reference.trim() || !details.unit.trim() || !details.address.trim() || !details.taxId.trim()}
              onClick={saveInvoice}>Save numbered invoice / Approve</button>
            <p>Approval assigns and saves the invoice number, saves a PDF copy to Google Drive (Saved Invoices), and adds the taxes to Tax Summary.</p>
            {!details.date && <p role="alert">Enter the invoice date above, then select Save numbered invoice / Approve to get the invoice number.</p>}
          </div>
        )}
        {canSync && (
          <div className={styles.actions} style={{ marginTop: "0.85rem" }}>
            {invoiceNo && !editing && (
              <button type="button" disabled={syncing} onClick={startEditing}>
                Edit saved invoice
              </button>
            )}
            {invoiceNo && editing && (
              <>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={
                    syncing ||
                    !canPrint ||
                    !details.client.trim() ||
                    !details.reference.trim() ||
                    !details.unit.trim() ||
                    !details.address.trim() ||
                    !details.taxId.trim()
                  }
                  onClick={saveEditedInvoice}
                >
                  {syncing ? "Overwriting saved invoice…" : `Save changes (overwrite ${invoiceNo})`}
                </button>
                <button type="button" disabled={syncing} onClick={cancelEditing}>
                  Cancel editing
                </button>
              </>
            )}
            {invoiceNo && !editing && onGoToCollections && (
              <button type="button" onClick={() => onGoToCollections(invoiceNo)}>
                Record payment in Collections →
              </button>
            )}
            {invoiceNo && !editing && (
              <button type="button" onClick={() => window.location.reload()}>
                Start a new invoice
              </button>
            )}
          </div>
        )}
        {!canSync && <p>Connect Sales Master to issue numbered invoices. You can still save drafts.</p>}
        {saveState.message && <p role="status">{saveState.message}</p>}
      </section>

      <article ref={salesArticleRef} className={invoiceNo ? styles.invoice : styles.invoice + (draftPrint ? "" : " " + styles.draftPreview)} aria-label="Invoice draft">
        <header className={styles.invoiceHeader}>
          <div>
            <Image src="/subata-holdings-invoice.svg" alt="Subata Holdings" width={88} height={88} unoptimized />
            <p><strong>บริษัท ซูบาต้า โฮลดิ้ง จำกัด / Subata Holdings Co., Ltd.</strong></p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>80 Moo 11, Tambon Thepkrasattri, Amphoe Thalang, Phuket 83110, Thailand</p>
            <p>เลขประจำตัวผู้เสียภาษี / Tax ID 0105565188996 · amit@subatarealty.com</p>
          </div>
          <div>
            <h2>ใบแจ้งหนี้ / Invoice</h2>
            {!invoiceNo && <p>ฉบับร่าง / Draft</p>}
            <p><strong>เลขที่ใบแจ้งหนี้ / Invoice Number</strong> {invoiceNo ?? "Pending issue"}</p>
            <p><strong>วันที่ / Date</strong> {formatInvoiceDate(details.date)}</p>
          </div>
        </header>
        <div className={`${styles.invoiceParties} ${styles.customerDetails}`}>
          <div>
            <h3>ลูกค้า / Bill to</h3>
            <p className={styles.customerName}>{billTo || "Select a developer"}</p>
            {details.address.trim() && <p className={styles.address}>{details.address}</p>}
            <p><strong>เลขประจำตัวผู้เสียภาษี / Tax ID</strong> {details.taxId}</p>
            <p><strong>สาขา / Branch</strong> {details.branch === "00000" ? "สำนักงานใหญ่ / Head Office (00000)" : details.branch}</p>
          </div>
          <div>
            <h3>รายละเอียดการขาย / Sale details</h3>
            {details.client.trim() && <p><strong>Client Name</strong> {details.client}</p>}
            <p><strong>Agency</strong> {details.agency || "Subata Holdings Co., Ltd."}</p><p><strong>Salesperson</strong> {details.salesperson==="Subata Holdings Co., Ltd." ? "" : details.salesperson}</p>
            {details.reference.trim() && <p><strong>โครงการ / Project</strong> {details.reference}</p>}
            <p><strong>เลขที่ยูนิต / Unit no.</strong> {details.unit}</p>
            {sansiriTerms && priceBasis === "custom" && customPrice !== null && <p><strong>Net commission base</strong> ฿{formatAmount(customPrice)}</p>}
            {sellingPrice !== null && <p><strong>ราคาขาย / Selling price</strong> ฿{formatAmount(sellingPrice)}</p>}
          </div>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th scope="col">ลำดับ<small>No.</small></th>
                <th scope="col">รายการ<small>Description</small></th>
                <th scope="col">ค่านายหน้า<small>Commission %</small></th>
                <th scope="col">{titleFeeColumns ? "ค่าตอบแทนรวมภาษีมูลค่าเพิ่ม" : "ราคาต่อหน่วย"}<small>{titleFeeColumns ? "Fee incl. VAT (THB)" : "Unit price (THB)"}</small></th>
                <th scope="col">{titleFeeColumns ? "จำนวนเงินก่อนภาษีมูลค่าเพิ่ม" : "จำนวนเงิน"}<small>{titleFeeColumns ? "Amount excl. VAT (THB)" : sansiriTerms ? "Amount incl. VAT (THB)" : "Amount (THB)"}</small></th>
              </tr>
            </thead>
            <tbody>{printedLines.map(({ line, amount, percentage }, index) => (
                <tr key={line.id}>
                  <td>{index + 1}</td>
                  <th scope="row">{line.description || "Line item"}</th>
                  <td>{percentage ? line.amount.trim() + "%" : ""}</td>
                  <td>{titleFeeColumns
                    ? amount && formatAmount(amount.gross)
                    : percentage ? formatAmount(percentage.shownBasis) : amount && formatAmount(sansiriTerms ? amount.gross : amount.base)}</td>
                  <td>{amount && formatAmount(sansiriTerms ? amount.gross : amount.base)}</td>
                </tr>
            ))}</tbody>
          </table>
        </div>
        <div className={styles.invoiceParties}>
          <InvoicePaymentDetails bank="United Overseas Bank (UOB)" branch="Sukhumvit 4" accountNumber={bankAccount} />
          <div>
            <dl aria-label="Payment summary">{totals.map(([thai, label, amount, deduction]) => (
              <div key={label}><dt>{thai} / {label}</dt>
                <dd>{deduction && amount > BigInt(0) ? "−" : ""}{formatAmount(amount)}</dd></div>
            ))}</dl>
          </div>
        </div>
        {bonusNote && <p className={styles.bonusNote}><strong>Special bonus note</strong> {bonusNote}</p>}
        <InvoiceAmountInWords amount={invoice.net} />
        <footer className={styles.invoiceFooter}>
          <section className={styles.taxSummary}>
            <h3>สรุปภาษี / Tax summary</h3>
            <div className={styles.tableWrap}>
              <table>
                <thead><tr>
                  <th scope="col">ประเภทภาษี<small>Tax type</small></th>
                  <th scope="col">ฐานภาษี<small>Taxable amount (THB)</small></th>
                  <th scope="col">จำนวนภาษี<small>Tax amount (THB)</small></th>
                </tr></thead>
                <tbody>
                  <tr><th scope="row">ภาษีมูลค่าเพิ่ม / VAT {vatRate}%</th>
                    <td>{formatAmount(invoice.subtotal)}</td><td>{formatAmount(invoice.vat)}</td></tr>
                  <tr><th scope="row">ภาษีหัก ณ ที่จ่าย / WHT {withholding}%</th>
                    <td>{withholding ? formatAmount(invoice.subtotal) : ""}</td><td>{formatAmount(invoice.withholding)}</td></tr>
                </tbody>
                <tfoot><tr><th scope="row" colSpan={2}>รวมยอดภาษี / Total taxes (VAT + WHT)</th>
                  <td><strong>{formatAmount(invoice.vat + invoice.withholding)}</strong></td></tr></tfoot>
              </table>
            </div>
          </section>
          <DirectorStamp key={details.draftId} editorId="sales-stamp-editor" initial={stamp} onChange={setStamp}/>
        </footer>
      </article>
    </div>
    <div hidden={invoiceMode !== "prosper"}>
      <ProsperInvoice
        key={`prosper-${prosperSession}-${prosperCopy?.id ?? prosperDraftId}-${prosperCopy?.invoiceNo ?? "draft"}`}
        invoiceDate={invoiceDate}
        draftId={prosperCopy?.id ?? prosperDraftId}
        bankAccount={prosperBankAccount}
        canSync={canSync}
        initialCopy={prosperCopy}
        initialMessage={prosperOpenMessage}
        autoPrint={prosperAutoPrint > 0 && prosperAutoPrint === prosperSession}
        onAutoPrintConsumed={() => setProsperAutoPrint(0)}
        onGoToCollections={onGoToCollections}
        onNewInvoice={startNewProsperInvoice}
        onSaved={notifySaved}
      />
    </div>
    </>
  );
}
