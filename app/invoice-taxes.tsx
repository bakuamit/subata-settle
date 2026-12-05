"use client";
import {useState} from "react";
import type {BookRow} from "./books";
import type {MasterLedger} from "./finance-model";
import {invoiceTotals,money} from "./finance-model";
import type {EditableInvoice} from "./history-types";
import type {TaxData} from "./tax-model";
import {setTaxPaid} from "./history-actions";
import {formatDateDMY} from "./invoice-format";
import styles from "./preview.module.css";
export function InvoiceTaxes({history,rows,legacy,master,dates,today}:{history:EditableInvoice[];rows:BookRow[];legacy?:TaxData;master?:MasterLedger;dates:Record<string,string>;today:string}){
  const invoices=new Map<string,{ref:string;date:string;vat:bigint;wht:bigint}>();
  for(const copy of history)if(copy.invoiceNo){const t=invoiceTotals(copy);invoices.set(copy.invoiceNo,{ref:copy.invoiceNo,date:copy.series==="sales"?copy.details.date:copy.date,vat:t.vat,wht:t.withholding});}
  for(const r of legacy?.invoices||[]){const d=master?.invoices.find(i=>i.reference===r.ref)?.date;if(d && r.vat!=null && r.wht!=null)invoices.set(r.ref,{ref:r.ref,date:d,vat:BigInt(r.vat),wht:BigInt(r.wht)});}
  for(const r of rows)if(r.number && r.date && r.vat && r.wht)invoices.set(r.number,{ref:r.number,date:r.date,vat:BigInt(r.vat),wht:BigInt(r.wht)});
  const months=[...new Set([...invoices.values()].map(i=>i.date.slice(0,7)))].sort().reverse();
  return <section className={styles.taxPrint}><h2>Tax Summary</h2><p>Approved invoices grouped by invoice month. Payment status here records the monthly tax payment.</p>
    {!months.length && <p>No approved invoices with dated tax amounts.</p>}{months.map(m=>{
      const items=[...invoices.values()].filter(i=>i.date.startsWith(m));
      return <section key={m}><h3>{m}</h3><div className={styles.tableWrap}><table><thead><tr><th>Invoice</th><th>Date</th><th>VAT</th><th>Withholding</th></tr></thead><tbody>{items.map(i=><tr key={i.ref}><td>{i.ref}</td><td>{formatDateDMY(i.date)}</td><td>{money(i.vat)}</td><td>{money(i.wht)}</td></tr>)}</tbody><tfoot><tr><th colSpan={2}>Monthly total</th><td>{money(items.reduce((s,i)=>s+i.vat,BigInt(0)))}</td><td>{money(items.reduce((s,i)=>s+i.wht,BigInt(0)))}</td></tr></tfoot></table></div><Paid month={m} initial={dates[m]||""} today={today}/></section>})}</section>;
}
function Paid({month,initial,today}:{month:string;initial:string;today:string}){
 const [saved,setSaved]=useState(initial),[paid,setPaid]=useState(!!initial),[date,setDate]=useState(initial),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false);
 return <form onSubmit={async e=>{e.preventDefault();setBusy(true);try{const d=paid?date:"";const r=await setTaxPaid(month,d);if(r.error)throw Error(r.error);setSaved(d);setMsg("Saved.");}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}}>
 <p>Tax payment · {saved?"Paid "+formatDateDMY(saved):"Unpaid"}</p><label>Status<select value={paid?"paid":"unpaid"} onChange={e=>setPaid(e.target.value==="paid")}><option value="unpaid">Unpaid</option><option value="paid">Paid</option></select></label>{paid&&<label>Tax payment date<input required type="date" max={today} value={date} onChange={e=>setDate(e.target.value)}/></label>}<button disabled={busy}>Save tax status</button><p role="status">{msg}</p></form>
}
