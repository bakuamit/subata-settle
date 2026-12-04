export type ProsperSlipDetails = {
  amount?: string;
  date?: string;
  bankReference?: string;
  senderMatched?: boolean;
  recipientMatched?: boolean;
};

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function normalize(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[๐-๙]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50));
}

function collapseThai(text: string) {
  // Tesseract eng+tha often inserts spaces between Thai glyphs.
  return text.replace(/(?<=[\u0E00-\u0E7F])\s+(?=[\u0E00-\u0E7F])/g, "");
}

function parseAmountToken(raw: string) {
  const token = raw.replace(/[,.]$/, "");
  if (!/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$|^\d+(?:\.\d{2})$/.test(token)) return undefined;
  const value = Number(token.replaceAll(",", ""));
  if (!Number.isFinite(value) || value <= 0 || value >= 100_000_000) return undefined;
  return value.toFixed(2);
}

function extractAmountFromText(text: string) {
  const matches: string[] = text.match(/\d[\d,]*\.\d{1,2}|\d{1,3}(?:,\d{3})+/g) ?? [];
  const valid = matches.map(parseAmountToken).filter((v): v is string => Boolean(v));
  if (!valid.length) return undefined;
  return valid[valid.length - 1];
}

function parseDateFromText(text: string) {
  // Prefer explicit DD/MM/YYYY or DD-MM-YYYY (Thai/SCB format), then YYYY-MM-DD, then DD MMM YYYY.
  const dmy = /\b(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})\b/.exec(text);
  if (dmy) {
    let day = Number(dmy[1]);
    let month = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year >= 2400) year -= 543;
    if (month > 12 && day <= 12) [day, month] = [month, day];
    return toIsoDate(year, month, day);
  }
  const ymd = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(text);
  if (ymd) {
    let year = Number(ymd[1]);
    if (year >= 2400) year -= 543;
    return toIsoDate(year, Number(ymd[2]), Number(ymd[3]));
  }
  const named = /\b(\d{1,2})[\s-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+(\d{4}|\d{2})\b/i.exec(text);
  if (named) {
    let year = Number(named[3]);
    if (year >= 2400) year -= 543;
    if (year < 100) year += 2000;
    const month = months.indexOf(named[2].toLowerCase()) + 1;
    return toIsoDate(year, month, Number(named[1]));
  }
  return undefined;
}

function toIsoDate(year: number, month: number, day: number) {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return undefined;
  return dt.toISOString().slice(0, 10);
}

function findDateByLabels(lines: string[], collapsed: string[]) {
  // Priority: Value Date (วันที่รายการมีผล) -> Transaction Date (วันที่ทำรายการ) -> Last Updated / Payment Date
  const tiers: { pattern: RegExp; checkPrev: boolean }[] = [
    { pattern: /วันที่รายการมีผล|\bvalue\s*date\b/i, checkPrev: true },
    { pattern: /วันที่ทำรายการ|\btransaction\s*date\b|\btransfer\s*date\b|\bpayment\s*date\b/i, checkPrev: true },
    { pattern: /อัปเดตล่าสุด|\blast\s*updated\b|\bdate\b|วันที่/i, checkPrev: true },
  ];

  for (const tier of tiers) {
    for (let i = 0; i < lines.length; i++) {
      if (!tier.pattern.test(lines[i]) && !tier.pattern.test(collapsed[i])) continue;
      // On SCB Payment Advice, Thai label + date sit on the line directly above the English label.
      const candidates = [
        lines[i],
        tier.checkPrev && i > 0 ? lines[i - 1] : "",
        i + 1 < lines.length ? lines[i + 1] : "",
      ];
      for (const candidate of candidates) {
        if (!candidate) continue;
        const parsed = parseDateFromText(candidate);
        if (parsed) return parsed;
      }
    }
  }

  for (const line of lines.slice(0, 16)) {
    const parsed = parseDateFromText(line);
    if (parsed) return parsed;
  }
  return undefined;
}

function findAmount(lines: string[], collapsed: string[]) {
  const skipLine = /\bfee\s*amount\b|ค่าธรรมเนียม|\btax\s*id\b|เลขประจำตัวผู้เสียภาษี|\bwithholding\b/i;
  const tiers = [
    /grand\s*total(?:\s*amount)?|จำนวนเงินรวมทั้งหมด/i,
    /transaction\s*amount|จำนวนเงินทำรายการ|จำนวนเงินโอน|ยอดโอน|amount\s*\(?thb\)?|total\s*amount/i,
  ];

  for (const pattern of tiers) {
    for (let i = 0; i < lines.length; i++) {
      if (!pattern.test(lines[i]) && !pattern.test(collapsed[i])) continue;
      const candidates = [
        lines[i],
        i + 1 < lines.length ? lines[i + 1] : "",
        i > 0 ? lines[i - 1] : "",
      ];
      for (const candidate of candidates) {
        if (!candidate || skipLine.test(candidate) || skipLine.test(collapseThai(candidate))) continue;
        const amt = extractAmountFromText(candidate);
        if (amt) return amt;
      }
    }
  }
  return undefined;
}

function extractRefToken(text: string) {
  // Match a 6-24 char alphanumeric bank reference containing at least 4 digits, avoiding 13-digit Thai Tax IDs on Tax ID lines.
  if (/tax\s*id|เลขประจำตัวผู้เสียภาษี/i.test(collapseThai(text))) return undefined;
  const matches: string[] = text.match(/\b[A-Z0-9-]{6,24}\b/gi) ?? [];
  const filtered = matches.filter((token) => {
    const digits = (token.match(/\d/g) || []).length;
    if (digits < 4) return false;
    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(token)) return false;
    if (/^\d{2}:\d{2}(?::\d{2})?$/.test(token)) return false;
    if (/^0107536000102$|^0105565188996$|^0835565013871$/.test(token)) return false;
    return true;
  });
  return filtered[filtered.length - 1];
}

function findBankReference(lines: string[], collapsed: string[]) {
  const tiers = [
    /customer\s*batch\s*reference|เลขที่กลุ่มรายการ|เลขทีกลุมรายการ/i,
    /customer\s*transaction\s*reference|ข้อมูลอ้างอิงรายการ|transaction\s*ref(?:erence)?|ref(?:erence)?\s*(?:no\.?|number|id)/i,
  ];
  for (const pattern of tiers) {
    for (let i = 0; i < lines.length; i++) {
      if (!pattern.test(lines[i]) && !pattern.test(collapsed[i])) continue;
      const candidates = [
        lines[i],
        i > 0 ? lines[i - 1] : "",
        i + 1 < lines.length ? lines[i + 1] : "",
      ];
      for (const candidate of candidates) {
        const ref = extractRefToken(candidate);
        if (ref) return ref;
      }
    }
  }
  return undefined;
}

export function parseProsperSlip(text: string): ProsperSlipDetails {
  const lines = normalize(text)
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const collapsed = lines.map(collapseThai);
  const joined = collapsed.join("\n");

  return {
    amount: findAmount(lines, collapsed),
    date: findDateByLabels(lines, collapsed),
    bankReference: findBankReference(lines, collapsed),
    senderMatched: /prosper|พรอสเพอร์/i.test(joined),
    recipientMatched: /subata|ซูบาต้า|ซูบาตา|1767/i.test(joined),
  };
}
