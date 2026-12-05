import { banks, closeProblems, distance, matchProblem, net, openItems, rowProblem, type Month } from "./model";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function validateMonth(data: Month, month: string) {
  if (!Array.isArray(data?.rows) || !Array.isArray(data?.statements) || data.rows.length > 3000 || data.statements.length > 250 ||
      !banks.every(bank => typeof data.accounts?.[bank]?.inactive === "boolean" &&
        typeof data.accounts[bank].verified === "boolean" && typeof data.accounts[bank].opening === "string" &&
        typeof data.accounts[bank].closing === "string") || typeof data.closed !== "boolean") return "Invalid month draft.";
  const rows = new Map(data.rows.map(row => [row.id, row]));
  const statements = new Map(data.statements.map(source => [source.key, source]));
  if (rows.size !== data.rows.length || statements.size !== data.statements.length ||
      data.statements.some(source => !uuid.test(source.key) || !banks.includes(source.bank) || !source.evidence?.id)) {
    return "Check for duplicate or missing bank sources.";
  }
  for (const row of data.rows) {
    if (!uuid.test(row.id) || !banks.includes(row.bank) || data.accounts[row.bank].inactive ||
        row.source && statements.get(row.source)?.bank !== row.bank || (row.reviewed && rowProblem(row, month))) return "A bank row has invalid details.";
    if (row.match && (!row.reviewed || row.draftMatch)) return "Review the bank row before confirming its match.";
    for (const match of [row.match, row.draftMatch].filter(Boolean)) {
      if (!Array.isArray(match.allocations) || !Array.isArray(match.documents) ||
          new Set(match.allocations.map(a => a.id)).size !== match.allocations.length ||
          match.allocations.some(a => ![a.amount, a.face, a.withholding, a.supported, a.withholdingLimit].every(Number.isSafeInteger))) {
        return "Check the match allocations.";
      }
    }
    const confirmed = row.match;
    if (!confirmed) continue;
    if (confirmed.category === "Transfer") {
      const peer = rows.get(confirmed.peer);
      if (!peer || peer.match?.category !== "Transfer" || peer.match?.peer !== row.id || peer.bank === row.bank ||
          net(row) !== -net(peer) || distance(row.date, peer.date) > 3 || confirmed.allocations.length) {
        return "Confirm both sides of each transfer together.";
      }
    } else if (matchProblem(row, confirmed, data.rows)) return "Check the confirmed allocation amounts and explanation.";
  }
  // Blank balances are allowed, and draft text stays editable. Close requires validated balances.
  if (data.closed && closeProblems(data).length) return "Resolve coverage and balance checks before closing.";
  return "";
}

export function sheetOpenItems(data: Month) {
  const items: Record<string, string[]> = {};
  for (const { row, issue } of openItems(data)) (items[row.id] ??= []).push(issue);
  return items;
}
