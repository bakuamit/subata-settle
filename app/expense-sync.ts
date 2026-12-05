"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { hasSettleAccess } from "./access";

export type ExpensePayer = "Amit" | "Aneesh" | "Alaknanda";

export type ExpenseEntry = {
  rowNumber: number;
  payer: ExpensePayer;
  date: string;
  country: string;
  currency: string;
  amount: number;
  vendor: string;
  category: string;
  purpose: string;
  paymentMethod: string;
  businessStatus: string;
  paymentStatus: string;
  evidenceUrl: string;
  postingStatus: string;
};

export type ExpenseMeta = {
  configured: boolean;
  error?: string;
  lists: {
    categories: string[];
    countries: string[];
    currencies: string[];
    businessStatuses: string[];
    paymentStatuses: string[];
  };
  totals: { THB: number; INR: number; USD: number };
  byPayer: Record<string, { THB: number; INR: number; USD: number; count: number }>;
  recentByPayer: Record<string, ExpenseEntry[]>;
  recent: ExpenseEntry[];
};

const EXPENSE_COOKIE = "subata_expense_pin";

function signPin(pin: string) {
  const key = process.env.SETTLE_HISTORY_KEY || pin;
  return createHmac("sha256", key).update("expense:" + pin).digest("hex");
}

export async function isExpensePinConfigured() {
  return Boolean(process.env.SETTLE_EXPENSE_PIN);
}

export async function hasExpenseAccess() {
  if (await hasSettleAccess()) return true;
  const pin = process.env.SETTLE_EXPENSE_PIN;
  if (!pin) return true;
  const jar = await cookies();
  const token = jar.get(EXPENSE_COOKIE)?.value || "";
  const expected = signPin(pin);
  if (token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

export async function unlockExpensePin(pin: string) {
  const configured = process.env.SETTLE_EXPENSE_PIN;
  if (!configured) return { ok: true };
  if (pin.length !== configured.length || !timingSafeEqual(Buffer.from(pin), Buffer.from(configured))) {
    return { ok: false, error: "Incorrect team PIN." };
  }
  const jar = await cookies();
  jar.set(EXPENSE_COOKIE, signPin(configured), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/expense",
    maxAge: 60 * 60 * 24 * 30,
  });
  return { ok: true };
}

async function callFinanceMaster(payload: unknown) {
  const url = process.env.FINANCE_SHEETS_URL;
  const secret = process.env.FINANCE_SHEETS_SECRET;
  if (!url || !secret) {
    return { notConfigured: true, error: "Finance Master Sheet sync is not configured in Vercel yet." };
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ secret, payload }),
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(18000),
    });
    if (!res.ok) return { error: "Could not reach Finance Master Sheet." };
    return await res.json();
  } catch {
    return { error: "Finance Master Sheet timed out. Please retry." };
  }
}

const defaultLists = {
  categories: ["Marketing", "Travel & Site Visits", "Software & Technology", "Client Entertainment", "Accounting & Legal", "Office & Admin"],
  countries: ["Thailand", "India", "Other"],
  currencies: ["THB", "INR", "USD"],
  businessStatuses: ["Business", "Needs Review", "Personal"],
  paymentStatuses: ["Paid", "Unpaid", "Pending"],
};

export async function getExpenseMeta(): Promise<ExpenseMeta> {
  if (!(await hasExpenseAccess())) {
    return {
      configured: true,
      error: "Enter team PIN to view expenses.",
      lists: defaultLists,
      totals: { THB: 0, INR: 0, USD: 0 },
      byPayer: {},
      recentByPayer: {},
      recent: [],
    };
  }
  const res = await callFinanceMaster({ action: "meta" });
  if (res.notConfigured) {
    return {
      configured: false,
      error: res.error,
      lists: defaultLists,
      totals: { THB: 0, INR: 0, USD: 0 },
      byPayer: {},
      recentByPayer: {},
      recent: [],
    };
  }
  if (res.error) {
    return {
      configured: true,
      error: res.error,
      lists: defaultLists,
      totals: { THB: 0, INR: 0, USD: 0 },
      byPayer: {},
      recentByPayer: {},
      recent: [],
    };
  }
  return {
    configured: true,
    lists: res.lists || defaultLists,
    totals: res.totals || { THB: 0, INR: 0, USD: 0 },
    byPayer: res.byPayer || {},
    recentByPayer: res.recentByPayer || {},
    recent: res.recent || [],
  };
}

export async function submitExpense(expense: {
  payer: ExpensePayer;
  date: string;
  country: string;
  currency: string;
  amount: number;
  vendor: string;
  category: string;
  subcategory?: string;
  purpose: string;
  property?: string;
  trip?: string;
  paymentMethod: string;
  businessStatus: string;
  paymentStatus: string;
  notes?: string;
  receiptBase64?: string;
  receiptName?: string;
  receiptMime?: string;
}) {
  if (!(await hasExpenseAccess())) return { error: "Session locked. Enter team PIN." };
  return callFinanceMaster({ action: "addExpense", expense });
}

export async function uploadProsperSlip(slip: {
  invoiceNo?: string;
  date: string;
  periodStart: string;
  periodEnd: string;
  bankReference?: string;
  fileBase64: string;
  fileName: string;
  fileMime: string;
}): Promise<{ ok?: boolean; duplicate?: boolean; evidenceUrl?: string; fileName?: string; error?: string }> {
  if (!(await hasSettleAccess())) return { error: "Unlock Subata Settle before uploading to Google Drive." };
  if (!slip.fileBase64 || !slip.fileMime) return { error: "Attach a payment screenshot first." };
  return callFinanceMaster({ action: "uploadProsperSlip", slip });
}

export async function getReconciliationExpenses(month: string): Promise<{ expenses: ExpenseEntry[]; notice: string }> {
  if (!(await hasSettleAccess()) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) {
    return { expenses: [], notice: "Unlock Settle to search Finance Master expenses." };
  }
  const result = await callFinanceMaster({ action: "reconciliationExpenses", month });
  if (Array.isArray(result.expenses)) {
    return { expenses: result.expenses, notice: result.truncated ? "Finance Master returned the latest 3,000 expenses in the search window." : "" };
  }
  const fallback = await getExpenseMeta();
  return { expenses: fallback.recent, notice: fallback.error || "Only recent expenses are available. Update the Finance Master Apps Script to search the statement month." };
}

export async function saveInvoicePdfToDrive(doc: {
  invoiceNo: string;
  label?: string;
  html: string;
}): Promise<{ ok?: boolean; pdfUrl?: string; fileName?: string; overwritten?: boolean; error?: string }> {
  if (!(await hasSettleAccess())) return { error: "Unlock Subata Settle before saving to Google Drive." };
  if (!doc.invoiceNo || !doc.html) return { error: "Missing invoice details for PDF export." };
  return callFinanceMaster({ action: "saveInvoicePdf", doc });
}

