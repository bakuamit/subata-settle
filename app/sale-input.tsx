"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { openEditableInvoices } from "./history-actions";
import { savedOnDevice, saveToInvoiceHistory } from "./invoice-history-panel";
import { profiles, type Developer } from "./vendors";
import type { SalesCopy } from "./history-types";
import { Salesperson } from "./salesperson";
import { DirectorStamp } from "./stamp";
import { cents, fixedDiscount, paymentSchedule } from "./sale-pricing";
import styles from "./preview.module.css";

const promotions = ["Home essentials", "Furniture package", "RFH package", "Home appliances", "Concierge / welcome experience", "Long-stay visa processing"];
const milestones = () => ["Contract", "Down payment", "Transfer"].map(label => ({ label, isTransfer: label === "Transfer", percent: "", date: "", paymentDifference: "" }));
const amount = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 2 });
const normalize = (value: string) => {
  const name = value.trim().replace(/\s+/g, " ").toLowerCase();
  return /^(?:canvaz|caz) palette(?: cherngtalay)?$/.test(name) ? "canvaz palette cherngtalay" : name;
};
const knownProjects: Record<string, string[]> = { sansiri: ["Brisa Patong", "Canvaz Palette Cherngtalay"], origin: ["So Origin Bangtao Beach"], title: ["The Title Heritage Bang Tao"] };

export function SaleInput({ onReview, onSaveStatus }: {
  onReview: (copy: SalesCopy) => void;
  onSaveStatus: (message: string) => void;
}) {
  const [salesperson,setSalesperson]=useState("Amit Passi");
  const [projectCode,setProjectCode]=useState("");
  const [bonusType,setBonusType]=useState("Fixed");
  const [stamp,setStamp]=useState<{image:string;size:number}>();
  const [vendor, setVendor] = useState<Developer | "">("");
  const [projects, setProjects] = useState(knownProjects);
  const [asking, setAsking] = useState("");
  const [discount, setDiscount] = useState("");
  const [discountMode, setDiscountMode] = useState<"fixed" | "percent">("fixed");
  const [transferDiscount, setTransferDiscount] = useState("");
  const [booking, setBooking] = useState("");
  const [bookingDifference, setBookingDifference] = useState("");
  const [bookingExcessTarget, setBookingExcessTarget] = useState("Next");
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
  const discountAmount = fixedDiscount(asking, discount, discountMode);
  const net = cents(asking) - discountAmount;
  const transferCredit = cents(transferDiscount);
  const bookingAdjustment = Number(booking) > 0 ? bookingDifference : "";
  const bookingTarget = Number(bookingAdjustment) < 0 && bookingExcessTarget !== "Next"
    ? bookingExcessTarget === "Transfer" ? schedule.findIndex(row => row.isTransfer) : 1
    : schedule.findIndex(row => Boolean(row.percent));
  const rows = schedule.map((row, index) => ({
    ...row,
    applyBookingDifference: Boolean(Number(bookingAdjustment)) && index === bookingTarget,
  }));
  const payments = paymentSchedule(net, rows, booking, allocation, transferDiscount, bookingAdjustment);
  const due = (index: number) => payments[index].due;
  const closingBalance = payments.at(-1)?.carry || 0;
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
    const entered = rows.filter(row => row.percent || row.date || row.paymentDifference);
    const bookingAppliedToPrice = Number(booking) > 0 && (allocation === "Contract" || allocation === "Transfer");
    if (entered.length || bookingAppliedToPrice || transferCredit || Number(bookingAdjustment)) {
      if (entered.some(row => !Number(row.percent) || !row.label.trim()) || entered.reduce((sum, row) => sum + cents(row.percent), 0) !== 10000)
        return setMessage("Enter a name and percentage for each scheduled payment. The percentages must total 100%.");
      if (bookingAppliedToPrice && allocation === "Contract" && !rows[0].percent)
        return setMessage("Enter the contract payment percentage to apply the booking credit.");
      if ((transferCredit || (bookingAppliedToPrice && allocation === "Transfer")) && !entered.some(row => row.isTransfer))
        return setMessage("Enter the transfer payment percentage to apply the transfer discount or booking credit.");
      if (Number(bookingAdjustment) && !entered.some(row => row.applyBookingDifference))
        return setMessage("Enter a payment percentage for the instalment receiving the booking difference.");
      if (payments.some(payment => payment.scheduled < 0))
        return setMessage("The booking credit and any transfer discount exceed the scheduled payment.");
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
      saleInput:{ asking,discount:(discountAmount/100).toFixed(2),discountPercent:discountMode === "percent" ? discount : undefined,transferDiscount,booking,bookingDifference:bookingAdjustment,allocation:Number(booking)>0?allocation:"",schedule:entered, tenure:get("tenure"),handover:get("handover"),developerAgent:get("developerAgent"),promotions:data.getAll("promotions").map(String),promotionNotes:get("promotionNotes"),cashback,currency:get("currency"),funder:get("funder"),evidence:get("evidence"),bookingStatus:get("bookingStatus") }
    };
    setBusy(true);
    setMessage("Saving sale draft…");
    onReview(copy);
    try {
      const saved = await saveToInvoiceHistory(copy);
      setProjects(p => ({...p,[vendor]:Array.from(new Set([...(p[vendor] || []),project]))}));
      form.reset(); setVendor(""); setAsking(""); setDiscount(""); setDiscountMode("fixed"); setTransferDiscount(""); setBooking(""); setBookingDifference(""); setBookingExcessTarget("Next"); setAllocation(""); setSchedule(milestones()); setCashback("");setProjectCode("");setBonusType("Fixed");setSalesperson("Amit Passi");setStamp(undefined); request.current="";
      setMessage(saved);
      onSaveStatus(saved);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Could not save the sale.";
      setMessage(reason);
      onSaveStatus(`${reason} Your draft is open. Use Save Draft in Invoices to retry.`);
    } finally {
      setBusy(false);
    }
  }
  return <section className={styles.financePanel}><h2>Sale Input</h2>
    <form ref={formRef} onSubmit={submit} onInvalid={()=>setMessage("Complete the highlighted required field before saving.")}><fieldset disabled={busy} className={styles.saleFields}>
      <h3>Buyer and property</h3><div className={styles.financeForm}>
        <label>Developer<select required value={vendor} onChange={e=>setVendor(e.target.value as Developer)}><option value="">Choose developer</option>{Object.entries(profiles).filter(([key]) => key !== "canvaz" && key !== "prosper").map(([key,p])=><option key={key} value={key}>{p.name}</option>)}</select></label>
        <label>Project<input key={vendor} name="project" required list="settle-projects" placeholder="Choose or type a project" maxLength={160}/><datalist id="settle-projects">{(projects[vendor]||[]).map(p=><option key={p} value={p}/>)}</datalist></label>
        <label>Project code (3 letters)<input value={projectCode} required pattern="[A-Za-z]{3}" maxLength={3} placeholder="CAZ / BRI / THG" onChange={e=>setProjectCode(e.target.value.toUpperCase())}/></label>
        <label>Unit<input name="unit" required maxLength={80} type="text"/></label>
        <Salesperson value={salesperson} onChange={setSalesperson}/>
        <label>Buyer name<input name="buyer" required maxLength={200}/></label>
        <label>Tenure<select name="tenure"><option value="">Choose if known</option><option>Freehold</option><option>Leasehold</option></select></label>
        <label>Expected handover month<input name="handover" type="month"/></label>
      </div><h3>Price and fees</h3><div className={styles.financeForm}>
        <label>Asking price (THB)<input required type="number" min=".01" max="999999999999" step=".01" value={asking} onChange={e=>setAsking(e.target.value)}/></label>
        <label>Initial discount type<select value={discountMode} onChange={event => {
          setDiscountMode(event.target.value === "percent" ? "percent" : "fixed");
          setDiscount("");
        }}><option value="fixed">Fixed amount</option><option value="percent">Percentage</option></select></label>
        <label>Initial discount ({discountMode === "percent" ? "%" : "THB"})<input type="number" min="0" max={discountMode === "percent" ? "100" : asking || undefined} step=".01" placeholder="0" value={discount} onChange={event => setDiscount(event.target.value)}/></label>
        {discountMode === "percent" && asking && <label>Discount amount<output>THB {amount(discountAmount / 100)}</output></label>}
        <label>SPA price after initial discount<output>{asking ? amount(net/100)+" THB":"—"}</output></label>
        <label>Transfer discount at handover (THB)<input type="number" min="0" step=".01" placeholder="0" value={transferDiscount} onChange={e=>setTransferDiscount(e.target.value)}/></label>
        {(transferCredit > 0 || vendor === "sansiri") && asking && <label>{vendor === "sansiri" ? "Sansiri commission base after both discounts" : "Buyer price after both discounts"}<output>{amount((net-transferCredit)/100)} THB</output></label>}
        {vendor === "sansiri" && <p>Commission, incentive and cash bonus include VAT. Expected withholding is 3% of fees before VAT.</p>}
        {[["Commission (%)","commission"],["Incentive (%)","incentive"],["Other cash bonus (THB)","cashBonus"]].map(([label,name],i)=><label key={name}>{label}<input type="number" min="0" max={i<2?100:999999999999} step=".01" name={name} required={i===0}/></label>)}
      </div><label>Cash bonus type<select value={bonusType} onChange={e=>setBonusType(e.target.value)}><option>Fixed</option><option>Special</option></select></label>
      {bonusType==="Special" && <label>Special bonus reason<textarea name="bonusNote" required maxLength={600}/></label>}
      <h3>Booking and instalments</h3><div className={styles.financeForm}>
        <label>Booking fee (THB)<input type="number" min="0" step=".01" value={booking} onChange={e=>setBooking(e.target.value)}/></label>
        {Number(booking)>0 && <><label>How is the booking fee used?<select required value={allocation} onChange={e=>setAllocation(e.target.value)}><option value="">Choose allocation</option><option value="Contract">Credit the first contract payment</option><option value="Expenses">Offset expenses at handover</option><option value="Transfer">Offset at transfer</option></select></label><label>Booking payment status<select name="bookingStatus"><option>Unconfirmed</option><option>Transfer initiated</option><option>Developer confirmed receipt</option></select></label></>}
      </div>
      {Number(booking) > 0 && <div className={styles.financeForm}>
        <label>Booking payment difference (THB)<input type="number" min={-999999999999} max={999999999999} step=".01" value={bookingDifference} onChange={event => setBookingDifference(event.target.value)}/></label>
        {Number(bookingDifference) < 0 && <label>Apply booking excess to<select value={bookingExcessTarget} onChange={event => setBookingExcessTarget(event.target.value)}><option value="Next">Next instalment</option><option value="Down payment">Down payment</option><option value="Transfer">Transfer</option></select></label>}
      </div>}
      <p>Enter a positive amount for a shortfall or a negative amount for an excess. Compare what the developer received in THB with the adjusted amount due. Each difference carries to the next instalment.</p>
      {schedule.map((row,i)=><div className={styles.financeForm} key={i}>
        <label>Milestone<input value={row.label} readOnly={i===0 || row.isTransfer} maxLength={80} onChange={e=>changeRow(i,"label",e.target.value)}/></label>
        <label>Share (%)<input type="number" min="0.01" max="100" step=".01" value={row.percent} onChange={e=>changeRow(i,"percent",e.target.value)}/></label>
        <label>Tentative due date<input type="date" value={row.date} onChange={e=>changeRow(i,"date",e.target.value)}/></label>
        <label>Payment difference (THB)<input type="number" min={-999999999999} max={999999999999} step=".01" value={row.paymentDifference} onChange={event => changeRow(i,"paymentDifference",event.target.value)}/></label>
        {row.percent && asking && <output>Scheduled THB {amount(payments[i].scheduled / 100)} · Adjusted due THB {amount(due(i) / 100)}</output>}
      </div>)}
      {closingBalance !== 0 && <p>{closingBalance > 0 ? "Shortfall after final instalment" : "Unapplied credit after final instalment"} · THB {amount(Math.abs(closingBalance) / 100)}</p>}
      <button type="button" onClick={()=>setSchedule(rows => [...rows.slice(0,-1),{label:"",isTransfer:false,percent:"",date:"",paymentDifference:""},rows[rows.length-1]])}>Add instalment</button>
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
