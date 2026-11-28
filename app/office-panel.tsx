"use client";
import { useEffect, useRef, useState } from "react";
import { emptyFiling,emptyProfile,office,upload,type Target,type OfficeFile,type Filing,type Profile,type RecordDetail } from "./office-client";
import styles from "./preview.module.css";

function Documents({target,categories,files,refresh}:{target:Target;categories:string[];files:OfficeFile[];refresh:()=>Promise<void>}) {
  const [category,setCategory]=useState(categories[0]),[file,setFile]=useState<File>(),[busy,setBusy]=useState(false),[msg,setMsg]=useState("");
  const key=useRef(""),picker=useRef<HTMLInputElement>(null);
  return <section><h3>Documents</h3><ul>{files.map(f=><li key={f.id}><a href={"https://drive.google.com/open?id="+encodeURIComponent(f.id)} target="_blank" rel="noreferrer">{f.name}</a></li>)}</ul>
    <fieldset disabled={busy} className={styles.financeForm}><label>Document type<select value={category} onChange={e=>{setCategory(e.target.value);key.current=""}}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
    <label>PDF or image · up to 100 MB<input ref={picker} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif" onChange={e=>{setFile(e.target.files?.[0]);key.current="";setMsg("")}}/></label>
    <button type="button" disabled={!file} onClick={async()=>{if(!file)return;setBusy(true);setMsg("Uploading…");try{await upload(target,category,file,key.current ||= crypto.randomUUID(),n=>setMsg("Uploading "+n+"%"));await refresh();setFile(undefined);key.current="";if(picker.current)picker.current.value="";setMsg("Saved to Drive.");}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}}>Upload document</button></fieldset><p role="status">{msg}</p></section>
}
type Choice={id:string;name:string};
export function CustomerData() {
  const [list,setList]=useState<Choice[]>([]),[id,select]=useState(""),[ready,setReady]=useState(false),[err,setErr]=useState("");
  const load=async()=>{setList((await office<{items:Choice[]}>("customers")).items);setReady(true)};
  useEffect(()=>{load().catch(e=>setErr(e.message))},[]);
  return <section className={styles.financePanel}><h2>Customer Data</h2>{err && <p role="alert">{err}</p>}
    {ready && <><label>Customer<select value={id} onChange={e=>select(e.target.value)}><option value="">Choose a customer</option><option value="new">Create customer</option>{list.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    {id && <CustomerForm key={id} id={id} saved={async(customer)=>{await load();select(customer)}}/>}</>}</section>
}
function CustomerForm({id,saved}:{id:string;saved:(id:string)=>Promise<void>}) {
  const [legacy,setLegacy]=useState("");
  const [p,set]=useState<Profile>(emptyProfile),[v,version]=useState(0),[files,setFiles]=useState<OfficeFile[]>([]),[ready,setReady]=useState(id==="new"),[busy,setBusy]=useState(false),[msg,setMsg]=useState("");
  const key=useRef("");
  const fetchRecord=()=>office<RecordDetail<Profile> & {legacy?:string}>("customer",{customer:id});
  const load=async()=>{const d=await fetchRecord();set(d.record);setLegacy(d.legacy || "");version(d.version);setFiles(d.files);setReady(true)};
  useEffect(()=>{if(id!=="new")load().catch(e=>setMsg(e.message))},[id]);
  const labels:Record<keyof Profile,string>={name:"Customer name",phone:"Phone",email:"Email",address:"Address",project:"Project",unit:"Unit",notes:"Notes"};
  return <><form onSubmit={async e=>{e.preventDefault();setBusy(true);try{const d=await office<{customer:string;version:number}>("saveCustomer",{customer:id,key:key.current ||= crypto.randomUUID(),version:v,record:p});version(d.version);await saved(d.customer);setMsg("Customer saved.");}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}}>
    <fieldset disabled={!ready || busy} className={styles.financeForm}>{(Object.keys(labels) as (keyof Profile)[]).map(k=><label key={k}>{labels[k]}{k==="notes"||k==="address"?<textarea value={p[k]} maxLength={4000} onChange={e=>set({...p,[k]:e.target.value})}/>:<input required={k==="name"} type={k==="email"?"email":k==="phone"?"tel":"text"} value={p[k]} maxLength={240} onChange={e=>set({...p,[k]:e.target.value})}/>}</label>)}<button>Save customer</button></fieldset></form>
    <p role="status">{msg}</p>{legacy && <p><a href={"https://drive.google.com/drive/folders/"+encodeURIComponent(legacy)} target="_blank" rel="noreferrer">Open existing customer folder</a> · New documents are stored privately.</p>}{id!=="new" && ready && <Documents target={{customer:id}} files={files} categories={["Passport","SPA","Other"]} refresh={async()=>{setFiles((await fetchRecord()).files)}}/>}</>
}

const kinds=["VAT","Withholding PND 3","Withholding PND 53","Other withholding"];
export function TaxFiling({month}:{month:string}) {
  const [kind,setKind]=useState(kinds[0]);
  return <section><h3>Accountant forms and Revenue Department payments</h3><p>Use the amount on the accountant’s return. Withholding deducted by a customer is a separate credit from withholding Subata remits.</p><label>Return<select value={kind} onChange={e=>setKind(e.target.value)}>{kinds.map(k=><option key={k}>{k}</option>)}</select></label>
    <FilingForm key={month+kind} month={month} kind={kind}/></section>
}
function FilingForm({month,kind}:{month:string;kind:string}) {
  const [f,set]=useState<Filing>(emptyFiling),[v,version]=useState(0),[files,setFiles]=useState<OfficeFile[]>([]),[ready,setReady]=useState(false),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false);
  const [stored,setStored]=useState(emptyFiling);
  const target={month,kind};
  const fetchRecord=()=>office<RecordDetail<Filing>>("filing",target);
  useEffect(()=>{fetchRecord().then(d=>{set(d.record);setStored(d.record);version(d.version);setFiles(d.files);setReady(true)}).catch(e=>setMsg(e.message))},[month,kind]);
  const labels={formRef:"Accountant’s form reference",due:"Amount on form (THB)",paid:"Amount paid (THB)",paidOn:"Bank payment date",bankRef:"Bank transaction reference",statementRef:"Statement month / line reference"};
  const has=(category:string)=>files.some(x=>x.name.startsWith(category+" - "));
  const status=stored.matched?"Bank statement reconciled":stored.paidOn?"Payment recorded · reconcile statement":has("Accountant form")?"Accountant form received":"Awaiting accountant form";
  return <>{ready && <><p><strong>{month} · {kind} · {status}</strong></p>
    <p>Form {stored.formRef || "pending"} · Amount due {stored.due || "—"} THB · Paid {stored.paid || "—"} THB {stored.paidOn && "on "+stored.paidOn} · Bank reference {stored.bankRef || "—"} · Statement {stored.statementRef || "—"}</p></>}
    <form onSubmit={async e=>{e.preventDefault();setBusy(true);try{const d=await office<{version:number}>("saveFiling",{...target,version:v,record:f});version(d.version);setStored({...f});setMsg("Filing record saved.");}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}}><fieldset disabled={!ready||busy} className={styles.financeForm}>
      {(Object.keys(labels) as (keyof typeof labels)[]).map(k=><label key={k}>{labels[k]}<input type={k==="paidOn"?"date":k==="due"||k==="paid"?"number":"text"} min="0" step=".01" value={f[k]} maxLength={240} onChange={e=>set({...f,[k]:e.target.value,matched:false})}/></label>)}
      <label><input type="checkbox" checked={f.matched} onChange={e=>set({...f,matched:e.target.checked})}/>I matched the payment to the bank statement</label><button>Save filing record</button>
    </fieldset></form><p role="status">{msg}</p>
    {ready && <Documents target={target} files={files} categories={["Accountant form","Payment proof","Bank statement","Revenue Department receipt"]} refresh={async()=>setFiles((await fetchRecord()).files)}/>}</>
}
