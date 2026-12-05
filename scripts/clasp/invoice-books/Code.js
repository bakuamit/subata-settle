const BOOKS_AUTH_HASH = "fff40b71803dea7f392e86fc250f7ae212b69043008ab2ad6f235d117cb969d0";
// Standalone Settle books. No workbook access or Drive permissions.
function doPost(e) {
  let result;
  try {
    const { secret, payload } = JSON.parse(e.postData.contents);
    const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(secret))
      .map((b) => (b + 256).toString(16).slice(-2))
      .join("");
    if (hash !== BOOKS_AUTH_HASH) throw Error("Unauthorized.");
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) throw Error("Invoice register is busy. Retry the same draft.");
    try {
      result = settleBooks(payload);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    result = { error: err.message || "Invoice register unavailable." };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function settleValidDate(date) {
  return (
    typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  );
}

const BOOK_CHUNK_CHARS = 7500;

function readBookRows(allProps) {
  const rows = [];
  for (const [key, value] of Object.entries(allProps)) {
    if (!key.startsWith("book/") || key.indexOf("#") !== -1) continue;
    try {
      const parsed = JSON.parse(value);
      if (parsed && parsed.__chunked && Number(parsed.count) > 0) {
        let joined = "";
        let complete = true;
        for (let i = 0; i < parsed.count; i++) {
          const part = allProps[key + "#" + i];
          if (typeof part !== "string") {
            complete = false;
            break;
          }
          joined += part;
        }
        if (complete && joined) rows.push(JSON.parse(joined));
      } else if (parsed) {
        rows.push(parsed);
      }
    } catch (_) {
      // Skip corrupted property entry without breaking other records.
    }
  }
  return rows;
}

function writeBookRow(store, allProps, key, obj) {
  const data = JSON.stringify(obj);
  const existingChunks = Object.keys(allProps).filter((k) => k.startsWith(key + "#"));
  const byteLen = Utilities.newBlob(data).getBytes().length;

  if (byteLen <= 8000) {
    store.setProperty(key, data);
    for (const chunkKey of existingChunks) store.deleteProperty(chunkKey);
    return;
  }

  // Split into safe <8KB chunks so Google PropertiesService's 9KB per-property cap is never hit.
  const chunks = [];
  for (let i = 0; i < data.length; i += BOOK_CHUNK_CHARS) {
    chunks.push(data.slice(i, i + BOOK_CHUNK_CHARS));
  }
  const batch = {};
  batch[key] = JSON.stringify({ __chunked: true, count: chunks.length });
  for (let i = 0; i < chunks.length; i++) {
    batch[key + "#" + i] = chunks[i];
  }
  store.setProperties(batch, false);
  for (const chunkKey of existingChunks) {
    const idx = Number(chunkKey.slice(key.length + 1));
    if (!Number.isInteger(idx) || idx >= chunks.length) {
      store.deleteProperty(chunkKey);
    }
  }
}

function settleBooks(p) {
  const store = PropertiesService.getScriptProperties();
  const allProps = store.getProperties();
  const rows = readBookRows(allProps);

  const list = () => {
    const usedBytes = Object.entries(allProps).reduce(
      (sum, [k, v]) => sum + Utilities.newBlob(k + v).getBytes().length,
      0
    );
    const limitBytes = 512000;
    return {
      rows,
      taxPayments: JSON.parse(allProps["settle-tax-paid"] || "{}"),
      storage: {
        usedBytes,
        limitBytes,
        percentUsed: Math.round((usedBytes / limitBytes) * 1000) / 10,
      },
    };
  };

  if (p.op === "list") return list();

  if (p.op === "tax") {
    if (!/^\d{4}-(0[1-9]|1[012])$/.test(p.month) || (p.date && !settleValidDate(p.date))) {
      return { error: "Choose a valid tax payment date." };
    }
    const dates = JSON.parse(allProps["settle-tax-paid"] || "{}");
    dates[p.month] = p.date;
    store.setProperty("settle-tax-paid", JSON.stringify(dates));
    return { ok: true };
  }

  // Amounts are stored in satang (integer string, e.g. "35475936" for 354,759.36 THB)
  if (p.op === "payment") {
    const r = rows.find((row) => row.number === p.ref);
    if (!r) return { error: "Invoice is outside the Settle books." };
    if (r.deleted) return { error: "This test invoice was deleted." };
    if (!Array.isArray(r.payments)) r.payments = [];

    const prior = rows.flatMap((row) => row.payments || []).find((x) => x.id === p.payment.id);
    if (prior) {
      return JSON.stringify(prior) === JSON.stringify(p.payment)
        ? { ok: true }
        : { error: "That payment reference is already in use." };
    }
    if (!settleValidDate(p.payment.date) || !/^\d+$/.test(String(p.payment.amount)) || Number(p.payment.amount) <= 0) {
      return { error: "Check the payment date and amount." };
    }
    r.payments.push(p.payment);
    writeBookRow(store, allProps, "book/" + r.id, r);
    return { ok: true };
  }

  if (p.op === "editPayment") {
    const r = rows.find((row) => row.number === p.ref);
    if (!r) return { error: "Invoice is outside the Settle books." };
    if (r.deleted) return { error: "This test invoice was deleted." };
    const idx = (r.payments || []).findIndex((x) => x.id === (p.payment && p.payment.id));
    if (idx === -1) return { error: "Payment record not found." };
    if (!settleValidDate(p.payment.date) || !/^\d+$/.test(String(p.payment.amount)) || Number(p.payment.amount) <= 0) {
      return { error: "Check the payment date and amount." };
    }
    r.payments[idx] = Object.assign({}, r.payments[idx], p.payment);
    writeBookRow(store, allProps, "book/" + r.id, r);
    return { ok: true };
  }

  if (p.op === "deletePayment") {
    const r = rows.find((row) => row.number === p.ref);
    if (!r) return { error: "Invoice is outside the Settle books." };
    if (r.deleted) return { error: "This test invoice was deleted." };
    const before = (r.payments || []).length;
    r.payments = (r.payments || []).filter((x) => x.id !== p.paymentId);
    if (r.payments.length === before) return { error: "Payment record not found." };
    writeBookRow(store, allProps, "book/" + r.id, r);
    return { ok: true };
  }

  if (!/^[a-f0-9-]{36}$/i.test(p.id)) return { error: "Invalid draft reference." };
  const key = "book/" + p.id;
  const old = rows.find((row) => row.id === p.id);

  if (p.op === "deleteTest") {
    if (!old || !old.number || p.confirmed !== true) return { error: "Confirm deletion of this test invoice." };
    if (old.deleted) return { ok: true };
    if ((old.payments || []).some((x) => Number(x.amount) > 0)) {
      return { error: "This invoice has recorded payments. Resolve its receipts before deleting it as a test." };
    }
    old.deleted = true;
    old.deletedAt = new Date().toISOString();
    old.deleteReason = "User confirmed test invoice";
    writeBookRow(store, allProps, key, old);
    return { ok: true };
  }

  if (old && old.deleted) return { error: "This record was deleted." };
  if (old && old.number) {
    if (p.op === "update") {
      if (!p.copy || !settleValidDate(p.date)) return { error: "Check the required invoice fields before saving." };
      if (p.series === "prosper") {
        if (!settleValidDate(p.periodStart) || !settleValidDate(p.periodEnd) || p.periodEnd < p.periodStart) {
          return { error: "Enter a valid Prosper period." };
        }
        if (
          rows.some(
            (x) =>
              x.id !== p.id &&
              x.number &&
              !x.deleted &&
              x.periodStart === p.periodStart &&
              x.periodEnd === p.periodEnd
          )
        ) {
          return { error: "Another approved Prosper invoice already exists for this period." };
        }
      }
      const payments = Array.isArray(old.payments) ? old.payments.slice() : [];
      if (p.series === "prosper" && p.receivedOn) {
        const payId = "prosper-" + p.id;
        const nextPayment = { id: payId, date: p.receivedOn, amount: p.net, ref: old.number };
        if (p.bankReference) nextPayment.bankReference = String(p.bankReference).slice(0, 100);
        if (p.evidenceUrl) nextPayment.evidenceUrl = String(p.evidenceUrl).slice(0, 500);
        const existingIdx = payments.findIndex((x) => x.id === payId);
        if (existingIdx >= 0) payments[existingIdx] = nextPayment;
        else payments.push(nextPayment);
      }
      const updated = Object.assign({}, old, {
        copy: p.copy,
        unitKey: p.unitKey || old.unitKey || "",
        fingerprint: p.fingerprint,
        date: p.date,
        vat: p.vat,
        wht: p.wht,
        net: p.net,
        periodStart: p.periodStart || old.periodStart,
        periodEnd: p.periodEnd || old.periodEnd,
        payments,
        updatedAt: new Date().toISOString(),
      });
      writeBookRow(store, allProps, key, updated);
      return { ok: true, invoiceNo: old.number, updated: true };
    }
    return p.op === "approve" && old.fingerprint === p.fingerprint
      ? { invoiceNo: old.number }
      : { error: "Approved invoices are locked. Use Edit saved invoice to overwrite." };
  }

  if (p.op === "delete") {
    const r = old || { id: p.id, source: p.source };
    r.deleted = true;
    delete r.copy;
    writeBookRow(store, allProps, key, r);
    return { ok: true };
  }

  if (!["save", "approve"].includes(p.op) || !p.copy) return { error: "Invalid draft." };
  if (
    !p.allowMultiple &&
    p.unitKey &&
    rows.some((row) => row.id !== p.id && !row.deleted && row.unitKey === p.unitKey)
  ) {
    return { error: "That project and unit already have a draft or approved invoice. Open Invoice History." };
  }

  const r = {
    id: p.id,
    copy: p.copy,
    source: (old && old.source) || p.source || null,
    unitKey: p.unitKey,
    number: "",
    payments: [],
  };

  if (p.op === "approve") {
    const date = p.series === "prosper" ? p.periodStart : p.date;
    if (!settleValidDate(date) || !settleValidDate(p.date)) return { error: "Enter the invoice date." };
    if (
      p.series === "prosper" &&
      rows.some((x) => x.number && !x.deleted && x.periodStart === p.periodStart && x.periodEnd === p.periodEnd)
    ) {
      return { error: "This Prosper period already has an approved invoice." };
    }

    let number;
    const used = rows.map((x) => x.number).filter(Boolean);
    if (p.series === "prosper") {
      const isSecondHalf = Number(date.slice(8, 10)) > 15;
      number = "INV-" + date.slice(0, 7) + (isSecondHalf ? "B-002" : "A-001");
      if (rows.some((x) => !x.deleted && x.number === number)) {
        return { error: "Invoice " + number + " already exists for this Prosper period." };
      }
    } else {
      const prefix = "INV-" + date.slice(0, 7);
      const n =
        Math.max(
          0,
          ...used
            .filter((x) => x.startsWith(prefix) && /^\d+$/.test(x.slice(prefix.length)))
            .map((x) => Number(x.slice(prefix.length)))
        ) + 1;
      number = prefix + String(n).padStart(3, "0");
    }

    if (p.series === "sales") {
      if (!/^[A-Z]{3}$/.test(p.projectCode || "") || !/^[A-Za-z0-9-]+$/.test(p.unit || "")) {
        return { error: "Enter a three-letter project code and a valid unit." };
      }
      const base = "INV-" + p.date.slice(2, 4) + p.date.slice(5, 7) + "-" + p.projectCode + "-" + p.unit.toUpperCase();
      number = base;
      if (!p.allowRevision && rows.some((x) => !x.deleted && x.number === base)) {
        return { error: "This invoice number already exists. Open its approved record." };
      }
      let revision = 1;
      while (used.includes(number)) {
        revision++;
        number = base + "-R" + revision;
      }
    }

    Object.assign(r, {
      fingerprint: p.fingerprint,
      number,
      date: p.date,
      vat: p.vat,
      wht: p.wht,
      net: p.net,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
    });
    if (p.receivedOn) {
      const payment = { id: "prosper-" + p.id, date: p.receivedOn, amount: p.net, ref: r.number };
      if (p.bankReference) payment.bankReference = String(p.bankReference).slice(0, 100);
      if (p.evidenceUrl) payment.evidenceUrl = String(p.evidenceUrl).slice(0, 500);
      r.payments.push(payment);
    }
  }

  writeBookRow(store, allProps, key, r);
  return { ok: true, invoiceNo: r.number };
}
