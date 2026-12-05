export const banks = ["BBL", "UOB"] as const;
export type Bank = typeof banks[number];
export type Evidence = { id: string; name: string; mime: string; size: number };
export type Statement = { key: string; bank: Bank; evidence?: Evidence };
export type Candidate = {
  id: string; kind: "invoice" | "expense"; name: string; date: string; ref: string;
  amount: number; withholding: number; certified?: boolean; prosper?: boolean; evidenceUrl?: string;
  payments?: { date: string; amount: number; reference: string; evidenceUrl?: string }[];
};
export const categories = ["Prosper payout", "Developer commission", "Contractor / supplier", "Bank fee", "Other", "Transfer"] as const;
export type Category = typeof categories[number];
export type Allocation = {
  id: string; ref: string; kind: Candidate["kind"]; amount: number; face: number;
  withholding: number; supported: number; withholdingLimit: number; certified: boolean;
};
export type Match = {
  category: Category; note: string; documents: { file: Evidence; role: string }[];
  allocations: Allocation[]; peer?: string;
};
export type BankRow = {
  id: string; bank: Bank; source: string; date: string; description: string; reference: string;
  debit: string; credit: string; balance: string; flagged: boolean; overlapReviewed?: boolean;
  reviewed: boolean; match?: Match; draftMatch?: Match;
};
export type Account = { inactive: boolean; verified: boolean; opening: string; closing: string };
export type Month = {
  statements: Statement[]; rows: BankRow[]; accounts: Record<Bank, Account>; closed: boolean;
};

export const blankAccount = (): Account => ({ inactive: false, verified: false, opening: "", closing: "" });
export const blankMonth = (): Month => ({
  statements: [], rows: [], accounts: { BBL: blankAccount(), UOB: blankAccount() }, closed: false,
});
export const blankRow = (bank: Bank, source = ""): BankRow => ({
  id: crypto.randomUUID(), bank, source, date: "", description: "", reference: "",
  debit: "", credit: "", balance: "", flagged: false, reviewed: false,
});
export const blankMatch = (): Match => ({ category: "Other", allocations: [], note: "", documents: [] });
export const baht = (cents: number) => (cents / 100).toFixed(2);

export function previousMonth(today: string) {
  const d = new Date(today + "T00:00:00Z");
  d.setUTCDate(0);
  return d.toISOString().slice(0, 7);
}

export function cents(text: string, signed = false): number | null {
  const input = text.trim().replace(/,/g, "");
  if (!(signed ? /^-?\d{1,12}(\.\d{1,2})?$/ : /^\d{1,12}(\.\d{1,2})?$/).test(input)) return null;
  return Math.round(Number(input) * 100);
}

export const net = (row: BankRow) => (cents(row.credit) ?? 0) - (cents(row.debit) ?? 0);
export const distance = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
const monthNames: Record<string, string> = {
  jan: "01", january: "01", "มค": "01", "มกราคม": "01",
  feb: "02", february: "02", "กพ": "02", "กุมภาพันธ์": "02",
  mar: "03", march: "03", "มีค": "03", "มีนาคม": "03",
  apr: "04", april: "04", "เมย": "04", "เมษายน": "04",
  may: "05", "พค": "05", "พฤษภาคม": "05",
  jun: "06", june: "06", "มิย": "06", "มิถุนายน": "06",
  jul: "07", july: "07", "กค": "07", "กรกฎาคม": "07",
  aug: "08", august: "08", "สค": "08", "สิงหาคม": "08",
  sep: "09", sept: "09", september: "09", "5ep": "09", "กย": "09", "กันยายน": "09",
  oct: "10", october: "10", "0ct": "10", "0et": "10", "ตค": "10", "ตุลาคม": "10",
  nov: "11", november: "11", mov: "11", n0v: "11", "พย": "11", "พฤศจิกายน": "11",
  dec: "12", december: "12", "0ec": "12", "ธค": "12", "ธันวาคม": "12",
};

function validISO(year: number, month: number, day: number) {
  const western = year > 2400 ? year - 543 : year;
  if (western < 2000 || western > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return "";
  const result = [western, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
  const date = new Date(result + "T00:00:00Z");
  return !Number.isNaN(+date) && date.toISOString().slice(0, 10) === result ? result : "";
}

export function dateISO(value: string): string {
  const text = value.trim()
    .replace(/[๐-๙]/g, char => String(char.charCodeAt(0) - 3664))
    .replace(/\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?$/i, "")
    .trim();
  const iso = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(text);
  if (iso) return validISO(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const local = /^(\d\d?)[/.-](\d\d?)[/.-](\d{4})$/.exec(text);
  if (local) return validISO(Number(local[3]), Number(local[2]), Number(local[1]));
  const named = /^(\d\d?)[\s/.-]*([A-Za-z05ก-ฮ.]{2,14})[\s/.-]*(\d{2}|\d{4})$/.exec(text);
  if (named) {
    const key = named[2].toLowerCase().replace(/\./g, "");
    const month = monthNames[key];
    if (month) {
      let year = Number(named[3]);
      if (year < 100) year += /[ก-ฮ]/.test(key) ? 2500 : 2000;
      return validISO(year, Number(month), Number(named[1]));
    }
  }
  return "";
}

export function rowProblem(row: BankRow, month: string) {
  if (dateISO(row.date) !== row.date || !row.date.startsWith(month + "-")) return "Enter a valid date in this month.";
  if (!row.description.trim() && !row.reference.trim()) return "Enter a description or reference.";
  if ((row.debit && cents(row.debit) === null) || (row.credit && cents(row.credit) === null) ||
      ((!cents(row.debit)) === (!cents(row.credit)))) return "Enter one positive debit or credit.";
  if (row.balance && cents(row.balance, true) === null) return "Correct the running balance.";
  if (row.flagged) return "Resolve the unreadable values first.";
  return "";
}

const normalized = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function overlaps(rows: BankRow[]) {
  const seen = new Map<string, BankRow[]>();
  const warnings = new Set<string>();
  for (const row of rows) {
    if (!row.source || !row.date || !net(row)) continue;
    const key = [row.bank, row.date, net(row)].join("|");
    const group = seen.get(key) ?? [];
    for (const prior of group) {
      if (prior.source === row.source) continue;
      const previousBalance = cents(prior.balance, true), balance = cents(row.balance, true);
      if (previousBalance !== null && balance !== null && previousBalance !== balance) continue;
      const previousRef = normalized(prior.reference), ref = normalized(row.reference);
      if (previousRef && ref && previousRef !== ref) continue;
      const previousDescription = normalized(prior.description), description = normalized(row.description);
      if (previousBalance === null && balance === null && !(previousRef && ref) &&
          previousDescription && description && previousDescription !== description) continue;
      warnings.add(prior.id);
      warnings.add(row.id);
    }
    group.push(row);
    seen.set(key, group);
  }
  return warnings;
}

export function balanceIssues(data: Month, bank: Bank) {
  const { inactive, opening, closing } = data.accounts[bank];
  if (inactive) return [];
  const issues: string[] = [];
  let balance = cents(opening, true);
  if (opening && balance === null) issues.push("Opening balance is invalid.");
  const rows = data.rows.filter(r => r.bank === bank && r.reviewed).sort((a, b) => a.date.localeCompare(b.date));
  for (const row of rows) {
    const actual = cents(row.balance, true);
    if (balance !== null) {
      balance += net(row);
      if (actual !== null && balance !== actual) issues.push(`${row.date} · ${row.description || row.reference}: expected ${baht(balance)}, saw ${baht(actual)}.`);
    }
    if (actual !== null) balance = actual;
  }
  const end = cents(closing, true);
  if (closing && end === null) issues.push("Closing balance is invalid.");
  if (end !== null && balance !== null && end !== balance) issues.push(`Closing balance differs by THB ${baht(end - balance)}.`);
  return issues;
}

export function suggestions(row: BankRow, candidates: Candidate[]) {
  const detail = normalized(row.description + " " + row.reference);
  return candidates.filter(candidate => candidate.kind === (net(row) > 0 ? "invoice" : "expense")).map(candidate => {
    const reason: string[] = [];
    let score = 0;
    const add = (why: string, points: number) => { reason.push(why); score += points; };
    const amount = Math.abs(net(row));
    if (amount === candidate.amount) add("Exact amount", 5);
    else if (candidate.withholding && amount === candidate.amount - candidate.withholding) add("Exact after invoice withholding", 5);
    const ref = normalized(candidate.ref);
    const name = normalized(candidate.name);
    if (ref.length >= 4 && detail.includes(ref)) add("Reference in bank text", 6);
    if (name.length >= 3 && detail.includes(name)) add("Counterparty in bank text", 3);
    if (candidate.prosper && detail.includes("prosper") && !reason.includes("Counterparty in bank text")) add("Prosper counterparty", 3);
    if (distance(candidate.date, row.date) <= 7) add("Dates within 7 days", 2);
    if (candidate.payments?.some(p => p.amount === amount && p.date === row.date)) add("Recorded collection on bank date", 6);
    if (candidate.payments?.some(p => normalized(p.reference).length >= 4 && detail.includes(normalized(p.reference)))) add("Recorded bank reference", 6);
    return { candidate, reason, score };
  }).filter(x => x.score >= 3).sort((a, b) => b.score - a.score).slice(0, 8);
}

export function transferPeers(row: BankRow, rows: BankRow[]) {
  return rows.filter(peer => peer.bank !== row.bank && peer.reviewed && !peer.match &&
    net(row) !== 0 && net(peer) === -net(row) && distance(peer.date, row.date) <= 3);
}

export function remaining(row: BankRow, match: Match) {
  return Math.abs(net(row)) - match.allocations.reduce((sum, a) => sum + a.amount, 0);
}

export function matchProblem(row: BankRow, match: Match, rows: BankRow[]) {
  if (match.category === "Transfer") return "Confirm both entries together.";
  if (["Prosper payout", "Developer commission"].includes(match.category) && net(row) <= 0) return "This category requires a credit.";
  if (["Contractor / supplier", "Bank fee"].includes(match.category) && net(row) >= 0) return "This category requires a debit.";
  for (const a of match.allocations) {
    if (a.amount <= 0 || a.withholding < 0 || a.withholding > a.supported || (a.withholding && match.category !== "Developer commission")) return "Check allocation and withholding amounts.";
    const prior = rows.filter(r => r.id !== row.id).flatMap(r => r.match?.allocations ?? [])
      .filter(x => x.id === a.id).reduce((sum, x) => sum + x.amount + x.withholding, 0);
    const priorWithholding = rows.filter(r => r.id !== row.id).flatMap(r => r.match?.allocations ?? [])
      .filter(x => x.id === a.id).reduce((sum, x) => sum + x.withholding, 0);
    if (priorWithholding + a.withholding > a.withholdingLimit) return `Withholding exceeds the invoice amount for ${a.ref}.`;
    if (prior + a.amount + a.withholding > a.face) return `Allocation exceeds the source amount for ${a.ref} in this month.`;
  }
  if (remaining(row, match) < 0) return "Allocated cash exceeds the bank line.";
  if (!match.note.trim() && (!match.allocations.length || match.category === "Contractor / supplier")) return "Add an explanation or business purpose.";
  return "";
}

export function openItems(data: Month) {
  return data.rows.flatMap(row => {
    const issues: string[] = [];
    const match = row.match ?? row.draftMatch;
    if (!row.reviewed) issues.push("Bank row needs review");
    else if (!row.match) {
      if (!match?.note.trim() && !match?.allocations.length && match?.category !== "Transfer") {
        issues.push("Missing explanation or confirmed match");
      } else issues.push("Match awaiting confirmation");
    }
    if (row.reviewed && match && match.category !== "Transfer") {
      const diff = remaining(row, match);
      if (match.allocations.length && diff) issues.push(`Unresolved amount difference: THB ${baht(diff)}`);
      const roles = new Set(match.documents.map(d => d.role));
      if (match.category === "Contractor / supplier" && !roles.has("Bill or receipt")) issues.push("Missing bill or receipt");
      if (match.category === "Prosper payout" && !roles.has("Payout statement")) issues.push("Missing Prosper payout statement");
      if (["Developer commission", "Prosper payout"].includes(match.category) && !match.allocations.length) issues.push("Missing invoice match");
      if (match.allocations.some(a => a.withholding && !a.certified) && !roles.has("Withholding certificate")) issues.push("Withholding certificate pending");
    }
    return issues.map(issue => ({ row, issue }));
  });
}

export function totals(data: Month, bank?: Bank) {
  return data.rows.filter(row => row.reviewed && (!bank || bank === row.bank)).reduce((total, row) => {
    const debit = cents(row.debit) ?? 0, credit = cents(row.credit) ?? 0;
    total.debit += debit;
    total.credit += credit;
    if (row.match?.category === "Transfer") total.transfers += debit + credit;
    else if (row.match) {
      total.income += credit;
      total.expense += debit;
    } else total.unmatched += debit + credit;
    return total;
  }, { debit: 0, credit: 0, income: 0, expense: 0, transfers: 0, unmatched: 0 });
}

export function closeProblems(data: Month) {
  return banks.flatMap(bank => {
    const account = data.accounts[bank];
    if (account.inactive) return [];
    const issues = balanceIssues(data, bank);
    if (!account.verified) issues.push("Verify full-month coverage.");
    if (!data.statements.some(s => s.bank === bank && s.evidence)) issues.push("Save a source statement.");
    if (!data.rows.some(row => row.bank === bank && row.reviewed)) issues.push("Review a bank row or explicitly mark no activity.");
    if (data.rows.some(row => row.bank === bank && !row.reviewed)) issues.push("Finish bank-row review.");
    return issues.map(problem => `${bank}: ${problem}`);
  });
}
