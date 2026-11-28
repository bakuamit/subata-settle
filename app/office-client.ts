export type Profile = {name:string;email:string;phone:string;address:string;notes:string;project:string;unit:string};
export type Filing = {formRef:string;due:string;paid:string;paidOn:string;bankRef:string;statementRef:string;matched:boolean};
export type OfficeFile = {id:string;name:string};
export type Target = {customer:string} | {month:string;kind:string};
export type RecordDetail<T> = {record:T;version:number;files:OfficeFile[];folder:string};
export const emptyProfile: Profile = {name:"",email:"",phone:"",address:"",notes:"",project:"",unit:""};
export const emptyFiling: Filing = {formRef:"",due:"",paid:"",paidOn:"",bankRef:"",statementRef:"",matched:false};

export async function office<T>(op:string, input:Record<string,unknown>={}):Promise<T> {
  const response=await fetch("/api/office",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op,...input})});
  const data=await response.json();
  if(!response.ok || data.error) throw Error(data.error || "Drive request failed.");
  return data;
}

export async function upload(target:Target,category:string,file:File,key:string,onProgress:(n:number)=>void) {
  const head=new Uint8Array(await file.slice(0,16).arrayBuffer());
  const sig=String.fromCharCode(...head);
  let mime="";
  if(sig.startsWith("%PDF-")) mime="application/pdf";
  else if(sig.startsWith("\x89PNG\r\n\x1a\n")) mime="image/png";
  else if(head[0]===255 && head[1]===216 && head[2]===255) mime="image/jpeg";
  else if(sig.startsWith("RIFF") && sig.slice(8,12)==="WEBP") mime="image/webp";
  else if(/^ftyp(heic|heix|mif1|hevc)/.test(sig.slice(4))) mime="image/heic";
  if(!mime || file.size>100*1024*1024) throw Error("Choose a PDF, JPEG, PNG, WebP or HEIC file up to 100 MB.");
  let {offset}=await office<{offset:number}>("start",{target,category,key,name:file.name,size:file.size,mime});
  while(offset<file.size) {
    const bytes=new Uint8Array(await file.slice(offset,offset+2*1024*1024).arrayBuffer());
    let raw="";
    for(let i=0;i<bytes.length;i+=32768) raw+=String.fromCharCode(...bytes.subarray(i,i+32768));
    const next=await office<{offset:number}>("chunk",{key,offset,bytes:btoa(raw)});
    if(next.offset<=offset || next.offset>file.size) throw Error("Upload interrupted. Retry this file.");
    offset=next.offset;onProgress(Math.round(100*offset/file.size));
  }
}
