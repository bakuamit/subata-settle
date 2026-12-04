"use client";
import {createPortal} from "react-dom";
import {useEffect,useState} from "react";
import styles from "./preview.module.css";
export function DirectorStamp({editorId,initial,onChange}:{editorId:string;initial?:{image:string;size:number};onChange?:(stamp:{image:string;size:number})=>void}){
  const [host,setHost]=useState<HTMLElement|null>(null);
  useEffect(()=>setHost(document.getElementById(editorId)),[editorId]);
  const [image,setImage]=useState(initial?.image || ""),[size,setSize]=useState(Math.max(initial?.size || 40,40)),[error,setError]=useState("");
  return <div className={styles.director} style={{position:"relative"}}>
    {image && <img src={image} alt="Company stamp" style={{position:"absolute",bottom:"6mm",right:"4mm",width:size+"mm",height:size*0.6+"mm",objectFit:"contain"}}/>}
    <span>กรรมการ / Director</span>
    {host && createPortal(<div className={styles.stampControls}><label>Optional company stamp / signed seal<input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e=>{
      const f=e.target.files?.[0];if(!f)return;
      try {if(f.size>5_000_000 || !["image/png","image/jpeg","image/webp"].includes(f.type))throw Error("Choose a PNG, JPEG or WebP under 5 MB.");
        const bitmap=await createImageBitmap(f),canvas=document.createElement("canvas"),scale=Math.min(1,160/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();const image=canvas.toDataURL("image/webp",0.5);setImage(image);onChange?.({image,size});setError("");
      } catch(err){setError((err as Error).message)} e.target.value="";
    }}/></label>{image && <><label>Stamp size<input type="range" min="12" max="80" value={size} onChange={e=>{setSize(Number(e.target.value));onChange?.({image,size:Number(e.target.value)})}}/></label><button type="button" onClick={()=>{setImage("");onChange?.({image:"",size})}}>Remove stamp</button></>}{error && <p role="alert">{error}</p>}</div>,host)}</div>
}
