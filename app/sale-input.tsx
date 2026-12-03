"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { openEditableInvoices } from "./history-actions";
import { savedOnDevice, saveToInvoiceHistory } from "./invoice-history-panel";
import { profiles, type Developer } from "./vendors";
import type { SalesCopy } from "./history-types";
import { Salesperson } from "./salesperson";
import { DirectorStamp } from "./stamp";
import { cents, instalmentDue } from "./sale-pricing";
import styles from "./preview.module.css";

const promotions = ["Home essentials", "Furniture package", "RFH package", "Home appliances", "Concierge / welcome experience", "Long-stay visa processing"];
const milestones = () => ["Contract", "Down payment", "Transfer"].map(label => ({ label, isTransfer: label === "Transfer", percent: "", date: "", quoted: "" }));
const amount = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 2 });
const normalize = (value: string) => {
  const name = value.trim().replace(/\s+/g, " ").toLowerCase();
  return /^(?:canvaz|caz) palette(?: cherngtalay)?$/.test(name) ? "canvaz palette cherngtalay" : name;
};
const knownProjects: Record<string, string[]> = { sansiri: ["Brisa Patong", "Canvaz Palette Cherngtalay"], origin: ["So Origin Bangtao Beach"], title: ["The Title Heritage Bang Tao"] };

export function SaleInput({ onReview }: { onReview: (copy: SalesCopy, saveMessage: string) => void }) {
  const [salesperson,setSalesperson]=useState("Amit Passi");
  const [projectCode,setProjectCode]=useState("");
  const [bonusType,setBonusType]=useState("Fixed");
  const [stamp,setStamp]=useState<{image:string;size:number}>();
  const [vendor, setVendor] = useState<Developer | "">("");
  const [projects, setProjects] = useState(knownProjects);
  const [asking, setAsking] = useState("");
  const [discount, setDiscount] = useState("");
  const [transferDiscount, setTransferDiscount] = useState("");
  const [booking, setBooking] = useState("");
  const [allocation, setAllocation] = useState("");
  const [schedule, setSchedule] = useState(milestones);
  const [cashback, setCashback] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef("");
  const feedback = useRef<HTMLParagraphElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [printFields,setPrintFields]=useState<{label:string;value:string}[]>([]);
  useEffect(()=>{if(message && !busy)feedback.current?.focus();},[message,busy]);
  useEffect(()=>{
    const cleanup=()=>document.body.removeAttribute("data-print-sale");
    window.addEventListener("afterprint",cleanup);
    return ()=>{cleanup();window.removeEventListener("afterprint",cleanup)};
  },[]);
  function printSale() {
    const form=formRef.current;
    if(!form)return;
    const entries=Array.from(form.querySelectorAll("label")).flatMap(label=>{
      const control=label.querySelector("input,select,textarea,output") as HTMLInputElement | HTMLSelectElement | HTMLOutputElement | null;
      if(!control)return [];
      const title=label.childNodes[0]?.textContent?.trim() || "";
      if(control instanceof HTMLInputElement && control.type==="checkbox")return control.checked?[{label:"Promotion",value:title}]:[];
      const value=control instanceof HTMLSelectElement?control.selectedOptions[0]?.textContent || "":control.value;
      return [{label:title,value:value || "—"}];
    });
    for(const [i,row] of schedule.entries())if(row.percent)entries.push({label:row.label+" · calculated amount due",value:"THB "+amount(due(i)/100)});
    setPrintFields(entries);
    document.body.setAttribute("data-print-sale","true");
    requestAnimationFrame(()=>requestAnimationFrame(()=>window.print()));
  }
  const net = cents(asking) - cents(discount);
  const credit = Number(booking) > 0 && allocation === "Contract" ? cents(booking) : 0;
  const transferCredit = cents(transferDiscount);
  const due = (i: number) => instalmentDue(net, schedule[i].percent, i === 0 ? credit : 0, schedule[i].isTransfer ? transferCredit : 0);
  useEffect(() => {
    openEditableInvoices(savedOnDevice().slice(0, 20), false).then(({ records }) => {
      const result = Object.fromEntries(Object.entries(knownProjects).map(([k,v]) => [k,[...v]]));
      for (const r of records) if (r.series === "sales" && r.details.reference.trim()) {
        const pool = result[r.developer] ||= [];
        if (!pool.some(p => normalize(p) === normalize(r.details.reference))) pool.push(r.details.reference.trim());
      }
      setProjects(result);
    }).catch(() => setMessage("Project history is unavailable. You can type the project name."));
  }, []);
  function changeRow(i: number, key: keyof typeof schedule[number], value: string) {
    setSchedule(rows => rows.map((row, index) => index === i ? { ...row, [key]: value } : row));
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !vendor) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const get = (key: string) => String(data.get(key) || "").trim();
    if (!get("project") || !get("buyer") || !get("unit") || net <= 0) return setMessage("Enter a buyer, project, unit and positive net price.");
    if (transferCredit > net) return setMessage("The transfer discount exceeds the SPA price.");
    const entered = schedule.filter(row => row.percent || row.date || row.quoted);
    if (entered.length || credit) {
      if (entered.some(row => !Number(row.percent) || !row.label.trim()) || entered.reduce((sum,row) => sum + cents(row.percent),0) !== 10000)
        return setMessage("Enter a name and percentage for each scheduled payment. The percentages must total 100%.");
      if (transferCredit && !entered.some(row => row.isTransfer)) return setMessage("Enter the transfer payment percentage to apply the handover discount.");
      if (entered.some(row => row.isTransfer && transferCredit && instalmentDue(net, row.percent, 0, transferCredit) < 0)) return setMessage("The transfer discount exceeds the scheduled transfer payment.");
      if ((credit && !schedule[0].percent) || schedule.some((row,i) => due(i) < 0 || (row.quoted && cents(row.quoted) !== due(i) &&
          !(row.isTransfer && cents(row.quoted) === due(i)+transferCredit))))
        return setMessage("Check the quoted balances. The transfer quote can be the SPA amount before the transfer discount or the net amount due shown below it.");
      if (schedule.reduce((sum,_,i) => sum + due(i), credit + transferCredit) !== net)
        return setMessage("The rounded instalments must add up to the SPA price including any booking credit and transfer discount.");
    }
    const project = projects[vendor]?.find(p => normalize(p) === normalize(get("project"))) || get("project");
    const id = request.current ||= crypto.randomUUID();
    const copy: SalesCopy = {
      series:"sales", id, developer:vendor, billTo:profiles[vendor].billTo,
      details:{ draftId:id, date:"", reference:project, unit:get("unit"), client:get("buyer"), salesperson,agency:get("agent"),projectCode:projectCode.toUpperCase(), address:profiles[vendor].address, taxId:profiles[vendor].taxId, branch:"" },
      stamp,bonusType,bonusNote:bonusType==="Special"?get("bonusNote"):"",
      subAgent:!["Amit Passi","Aneesh Passi"].includes(salesperson)?{name:salesperson,phone:get("subPhone"),email:get("subEmail"),taxId:get("subTaxId"),fee:get("subFee"),wht:get("subWht"),method:get("subMethod"),notes:get("subNotes")}:undefined,
      sansiriTerms:vendor === "sansiri", priceBasis:vendor === "sansiri" ? "custom" : "selling", sellingPriceText:(net/100).toFixed(2), customPriceText:vendor === "sansiri" ? ((net-transferCredit)/100).toFixed(2) : "", withholding:3,
      lines:[["Commission","commission"],["Incentive","incentive"],["Cash bonus","cashBonus"]].flatMap(([description,key],i) => get(key) ? [{ id:i, description, method:i<2?"percentage" as const:"fixed" as const, amount:get(key), basis:"inclusive" as const }] : []),
      saleInput:{ asking,discount,transferDiscount,booking,allocation:Number(booking)>0?allocation:"",schedule:entered, tenure:get("tenure"),handover:get("handover"),developerAgent:get("developerAgent"),promotions:data.getAll("promotions").map(String),promotionNotes:get("promotionNotes"),cashback,currency:get("currency"),funder:get("funder"),evidence:get("evidence"),bookingStatus:get("bookingStatus") }
    };
    setBusy(true); setMessage("Saving sale and preparing the invoice…");
    let saveTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const saved = await Promise.race([
        saveToInvoiceHistory(copy),
        new Promise<never>((_, reject) => {
          saveTimeout = setTimeout(() => {
            reject(new Error("Saving took too long. Your entries are still here. Retry to save the same draft."));
          }, 25000);
        }),
      ]);
      setProjects(p => ({...p,[vendor]:Array.from(new Set([...(p[vendor] || []),project]))}));
      form.reset(); setVendor(""); setAsking(""); setDiscount(""); setTransferDiscount(""); setBooking(""); setAllocation(""); setSchedule(milestones()); setCashback("");setProjectCode("");setBonusType("Fixed");setSalesperson("Amit Passi");setStamp(undefined); request.current="";
      setMessage(saved); onReview(copy, saved);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Keep this form open and retry."); }
    finally { clearTimeout(saveTimeout); setBusy(false); }
  }
  return <section className={styles.financePanel}><h2>Sale Input</h2>
    <form ref={formRef} onSubmit={submit} onInvalid={()=>setMessage("Complete the highlighted required field before saving.")}><fieldset disabled={busy} className={styles.saleFields}>
      <h3>Buyer and property</h3><div className={styles.financeForm}>
        <label>Developer<select required value={vendor} onChange={e=>setVendor(e.target.value as Developer)}><option value="">Choose developer</option>{Object.entries(profiles).filter(([key]) => key !== "canvaz").map(([key,p])=><option key={key} value={key}>{p.name}</option>)}</select></label>
        <label>Project<input key={vendor} name="project" required list="settle-projects" placeholder="Choose or type a project" maxLength={160}/><datalist id="settle-projects">{(projects[vendor]||[]).map(p=><option key={p} value={p}/>)}</datalist></label>
        <label>Project code (3 letters)<input value={projectCode} required pattern="[A-Za-z]{3}" maxLength={3} placeholder="CAZ / BRI / THG" onChange={e=>setProjectCode(e.target.value.toUpperCase())}/></label>
        <label>Unit<input name="unit" required maxLength={80} type="text"/></label>
        <Salesperson value={salesperson} onChange={setSalesperson}/>
        <label>Buyer name<input name="buyer" required maxLength={200}/></label>
        <label>Tenure<select name="tenure"><option value="">Choose if known</option><option>Freehold</option><option>Leasehold</option></select></label>
        <label>Expected handover month<input name="handover" type="month"/></label>
      </div><h3>Price and fees</h3><div className={styles.financeForm}>
        <label>Asking price (THB)<input required type="number" min=".01" max="999999999999" step=".01" value={asking} onChange={e=>setAsking(e.target.value)}/></label>
        <label>Initial discount (THB)<input type="number" min="0" step=".01" placeholder="0" value={discount} onChange={e=>setDiscount(e.target.value)}/></label>
        <label>SPA price after initial discount<output>{asking ? amount(net/100)+" THB":"—"}</output></label>
        <label>Transfer discount at handover (THB)<input type="number" min="0" step=".01" placeholder="0" value={transferDiscount} onChange={e=>setTransferDiscount(e.target.value)}/></label>
        {(transferCredit > 0 || vendor === "sansiri") && asking && <label>{vendor === "sansiri" ? "Sansiri commission base after both discounts" : "Buyer price after both discounts"}<output>{amount((net-transferCredit)/100)} THB</output></label>}
        {vendor === "sansiri" && <p>Commission, incentive and cash bonus include VAT. Expected withholding is 3% of fees before VAT.</p>}
        {[["Commission (%)","commission"],["Incentive (%)","incentive"],["Other cash bonus (THB)","cashBonus"]].map(([label,name],i)=><label key={name}>{label}<input type="number" min="0" max={i<2?100:999999999999} step=".01" name={name} required={i===0}/></label>)}
      </div><label>Cash bonus type<select value={bonusType} onChange={e=>setBonusType(e.target.value)}><option>Fixed</option><option>Special</option></select></label>
      {bonusType==="Special" && <label>Special bonus reason<textarea name="bonusNote" required maxLength={600}/></label>}
      <h3>Booking and instalments</h3><div className={styles.financeForm}>
        <label>Booking fee (THB)<input type="number" min="0" step=".01" value={booking} onChange={e=>setBooking(e.target.value)}/></label>
        {Number(booking)>0 && <><label>How is the booking fee used?<select required value={allocation} onChange={e=>setAllocation(e.target.value)}><option value="">Choose allocation</option><option value="Contract">Credit the first contract payment</option><option value="Expenses">Offset expenses at handover</option></select></label><label>Booking payment status<select name="bookingStatus"><option>Unconfirmed</option><option>Transfer initiated</option><option>Developer confirmed receipt</option></select></label></>}
      </div>
      {schedule.map((row,i)=><div className={styles.financeForm} key={i}>
        <label>Milestone<input value={row.label} readOnly={i===0 || row.isTransfer} maxLength={80} onChange={e=>changeRow(i,"label",e.target.value)}/></label>
        <label>Share (%)<input type="number" min="0.01" max="100" step=".01" value={row.percent} onChange={e=>changeRow(i,"percent",e.target.value)}/></label>
        <label>Tentative due date<input type="date" value={row.date} onChange={e=>changeRow(i,"date",e.target.value)}/></label>
        <label>Quoted balance (optional)<input type="number" min="0" step=".01" value={row.quoted} onChange={e=>changeRow(i,"quoted",e.target.value)}/></label>
        <output>{row.percent && asking ? "Due THB "+amount(due(i)/100):""}{row.isTransfer && transferCredit>0 && row.percent && <> · SPA transfer THB {amount((due(i)+transferCredit)/100)} less discount THB {amount(transferCredit/100)}</>}</output>
      </div>)}
      <button type="button" onClick={()=>setSchedule(rows => [...rows.slice(0,-1),{label:"",isTransfer:false,percent:"",date:"",quoted:""},rows[rows.length-1]])}>Add instalment</button>
      <details><summary>Promotions and package details</summary><fieldset className={styles.perks}><legend>Included in this sale</legend>{promotions.map(p=><label key={p}><input type="checkbox" name="promotions" value={p}/>{p}</label>)}</fieldset>
        <label>Package contents, duration or eligibility<input name="promotionNotes" maxLength={1800} placeholder="e.g. One year of concierge service, visa processing for FQ buyers"/></label></details>
      <details><summary>Agents, cashback and evidence</summary><div className={styles.financeForm}>
        <label>Agency<input name="agent" defaultValue="Subata Holdings Co., Ltd."/></label>
        {!["Amit Passi","Aneesh Passi"].includes(salesperson) && <>
        {[["Phone","subPhone"],["Email","subEmail"],["Tax ID","subTaxId"],["Agreed agency fee (THB)","subFee"],["Withholding rate (%) — confirm with accountant","subWht"],["Internal payment notes","subNotes"]].map(([label,name])=><label key={name}>{label}<input name={name} maxLength={250}/></label>)}
        <label>Sub-agent payment method<select name="subMethod"><option>Unconfirmed</option><option>Bank transfer</option><option>Cash</option></select></label></>}
        <label>Developer-side agent<input name="developerAgent" placeholder="e.g. IB Billy"/></label>
        <label>Buyer cashback<input type="number" min="0" step=".01" value={cashback} onChange={e=>setCashback(e.target.value)}/></label>
        {Number(cashback)>0 && <><label>Original currency<input name="currency" required pattern="[A-Z]{3}" placeholder="THB or INR"/></label><label>Funded by<input name="funder" required/></label></>}
        <label>Payment evidence or reference<input name="evidence" maxLength={500}/></label></div></details>
      <details><summary>Optional company stamp</summary><div id="sale-stamp-editor"/><DirectorStamp editorId="sale-stamp-editor" onChange={setStamp}/></details>
      <button type="button" onClick={printSale}>Print sale form / Save PDF</button>
      <button type="submit">{busy?"Saving…":"Save sale and review invoice"}</button>
    </fieldset><p ref={feedback} tabIndex={-1} role="alert" className={styles.saleFeedback}>{message}</p></form>
    <article className={styles.salePrint}><h1>Subata Settle · Sale Input</h1><table><tbody>{printFields.map((field,i)=><tr key={i}><th>{field.label}</th><td>{field.value}</td></tr>)}</tbody></table></article>
    </section>;
}
