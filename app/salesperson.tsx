"use client";
import {useEffect,useState} from "react";
import {openEditableInvoices} from "./history-actions";
import {savedOnDevice} from "./invoice-history-panel";
export function Salesperson({value,onChange}:{value:string;onChange:(name:string)=>void}){
 const [names,setNames]=useState<string[]>(["Amit Passi","Aneesh Passi"]),[other,setOther]=useState(false);
 useEffect(()=>{openEditableInvoices(savedOnDevice().slice(0,20),true).then(({records})=>{
 const choices=records.flatMap(r=>r.series==="sales"?[r.details.salesperson]:[]).filter(n=>n && n!=="Subata Holdings Co., Ltd.");
 setNames([...new Set(["Amit Passi","Aneesh Passi",...choices])]);}).catch(()=>{});},[]);
 const known=names.includes(value);
 return <><label>Salesperson<select value={other||!known?"Other":value} onChange={e=>{setOther(e.target.value==="Other");onChange(e.target.value==="Other"?"":e.target.value)}}>{names.map(n=><option key={n}>{n}</option>)}<option>Other</option></select></label>
 {(other||!known)&&<label>Other salesperson / sub-agency name<input value={value} required maxLength={160} onChange={e=>onChange(e.target.value)}/></label>}</>;
}
