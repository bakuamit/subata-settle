"use client";

import { useState } from "react";
import { money } from "./finance-model";
import type { TaxData } from "./tax-model";
import { receiptTaxReport } from "./tax-model";
import styles from "./preview.module.css";

function monthName(month: string, offset = 0) {
  const [year, number] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {month:"long", year:"numeric", timeZone:"UTC"})
    .format(Date.UTC(year, number - 1 + offset, 1));
}

export function TaxSummary({data}: {data: TaxData}) {
  const {months, review} = receiptTaxReport(data);
  const [filter, setFilter] = useState("");
  return <section><h2>Tax Summary</h2>
    <p>Confirmed bank receipts, grouped by the date the money arrived. VAT and customer withholding are shown separately for filing review.</p>
    {months.length > 0 && <label>Bank receipt month<select value={filter} onChange={e=>setFilter(e.target.value)}>
      <option value="">All months</option>{months.map(m=><option key={m.month} value={m.month}>{monthName(m.month)}</option>)}</select></label>}
    {months.filter(m=>!filter || filter===m.month).map(m=><section key={m.month}>
      <h3>{monthName(m.month)}</h3><p>Following-month review · {monthName(m.month,1)}</p>
      <div className={styles.financeMetrics}><div>Output VAT on receipts<strong>{money(m.vat)}</strong></div><div>Customer withholding allocated<strong>{money(m.wht)}</strong></div></div>
      <div className={styles.tableWrap}><table><thead><tr><th>Bank date</th><th>Invoice</th><th>Customer</th><th>Bank receipt</th><th>VAT</th><th>Withholding</th></tr></thead>
        <tbody>{m.rows.map(r=><tr key={r.id}><td>{r.date}</td><td>{r.ref}</td><td>{r.customer}</td><td>{money(r.amount)}</td><td>{money(r.vat)}</td><td>{money(r.wht)}</td></tr>)}</tbody>
      </table></div></section>)}
    {!months.length && <p>No confirmed receipts with complete invoice tax figures and bank dates yet.</p>}
    {review.length>0 && <details><summary>Receipts needing review ({review.length})</summary><ul>{review.map(t=><li key={t}>{t}</li>)}</ul></details>}
    <p>Partial receipts allocate invoice taxes proportionally. These figures track collections. Your accountant can confirm the statutory VAT period and reconcile withholding certificates.</p>
  </section>;
}
