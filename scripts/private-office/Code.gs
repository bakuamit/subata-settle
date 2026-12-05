// Standalone, owner-controlled project. Deploy separately from the sales workbook.
const VAULT = "10bDdef2txiTWL5r04wXwPbwLCJfU7lNr";
const CLIENTS = "1zsfkH91nOb5ZDnrfcpl3Vlpi-yNx6I4R";
const CUSTOMER_FIELDS = ["name","email","phone","address","notes","project","unit"];
const FILING_FIELDS = ["formRef","due","paid","paidOn","bankRef","statementRef"];
const KINDS = ["VAT","Withholding PND 3","Withholding PND 53","Other withholding"];
const TAX_DOCS = ["Accountant form","Payment proof","Bank statement","Revenue Department receipt"];
const CLIENT_DOCS = ["Passport","SPA","Other"];
const META = ".settle-record.json";
const properties = () => PropertiesService.getScriptProperties();
function requireOffice(condition, message) { if (!condition) throw new Error(message); }
function entries(iterator) { const result=[]; while(iterator.hasNext()) result.push(iterator.next()); return result; }
function norm(s) { return String(s).trim().replace(/\s+/g," ").toLowerCase(); }
function safeName(s) { return String(s || "").replace(/[\\/\x00-\x1f]/g," ").trim().slice(0,180); }
function sameKey(s) { return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s); }
function digest(s) {return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s).map(n=>(n+256).toString(16).slice(-2)).join("");}
function ownerOnly(f) {
  requireOffice(f.getSharingAccess()===DriveApp.Access.PRIVATE && f.getEditors().length===0 && f.getViewers().length===0,"This storage location is shared. Check its Drive permissions before saving private records.");
  return f;
}
function child(parent,name,create) {
  const matches=entries(parent.getFoldersByName(name));
  requireOffice(matches.length<2,"Duplicate storage folders need review in Drive.");
  return matches.length?ownerOnly(matches[0]):create?ownerOnly(parent.createFolder(name)):null;
}
function root() {return ownerOnly(DriveApp.getFolderById(VAULT));}
function blank(fields) {return Object.fromEntries(fields.map(k=>[k,""]));}
function readRecord(folder,defaults) {
  const files=folder?entries(folder.getFilesByName(META)):[];
  requireOffice(files.length<2,"Duplicate profiles need review.");
  return files.length?JSON.parse(files[0].getBlob().getDataAsString()):{version:0,record:defaults};
}
function writeRecord(folder,old,record,version) {
  if(JSON.stringify(old.record)===JSON.stringify(record) && old.version) return old.version;
  requireOffice(version===old.version,"This record changed. Reopen it before saving.");
  const next=version+1, data=JSON.stringify({version:next,record}), files=folder.getFilesByName(META);
  if(files.hasNext()) files.next().setContent(data); else folder.createFile(META,data,MimeType.PLAIN_TEXT);
  return next;
}
function legacyFolders() {return entries(DriveApp.getFolderById(CLIENTS).getFolders());}
function customerChoices() {
  const current=child(root(),"Customers",false);
  const legacy=legacyFolders().map(f=>({id:"existing-"+f.getId(),name:f.getName()}));
  if(current) for(const f of entries(current.getFolders())) {
    const key=f.getDescription();
    if(!key) continue;
    const index=legacy.findIndex(c=>c.id===key);
    const item={id:key,name:f.getName()};
    if(index<0) legacy.push(item); else legacy[index]=item;
  }
  return legacy.sort((a,b)=>a.name.localeCompare(b.name));
}
function customerPlace(id,create,name) {
  const customers=child(root(),"Customers",create);
  const match=customers && entries(customers.getFolders()).find(f=>f.getDescription()===id);
  if(match) return {folder:ownerOnly(match),name:match.getName()};
  let legacy=null;
  if(id.startsWith("existing-")) {
    legacy=legacyFolders().find(f=>"existing-"+f.getId()===id);
    requireOffice(legacy,"Customer folder no longer exists in Client Database.");
    name=legacy.getName();
  } else requireOffice(sameKey(id),"Choose a customer first.");
  if(!create) return {folder:null,name:name||"",legacy:legacy && legacy.getId()};
  requireOffice(!!name,"Save the customer profile before uploading.");
  const f=ownerOnly(customers.createFolder(name)); f.setDescription(id);
  return {folder:f,name,legacy:legacy && legacy.getId()};
}
function taxPlace(p,create) {
  requireOffice(/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month) && KINDS.includes(p.kind),"Choose a month and tax return.");
  let f=root();
  for(const n of ["Tax filings",p.month,p.kind]) {f=child(f,n,create);if(!f)break;}
  return f;
}
function documents(folder) {
  return folder?entries(folder.getFiles()).filter(f=>f.getName()!==META).map(f=>({id:f.getId(),name:f.getName()})):[];
}
function office(p) {
  if(p.op==="customers") return {items:customerChoices()};
  if(p.op==="customer" || p.op==="saveCustomer") {
    const save=p.op==="saveCustomer", record=blank(CUSTOMER_FIELDS);
    if(save) {for(const k of CUSTOMER_FIELDS) record[k]=String(p.record[k]||"").trim().slice(0,k==="notes"||k==="address"?4000:240);
      requireOffice(!!safeName(record.name),"Enter a customer name.");}
    let id=p.customer;
    if(id==="new") {
      requireOffice(save && sameKey(p.key),"Choose a customer first.");
      const existing=customerChoices().filter(c=>norm(c.name)===norm(record.name) || norm(c.name.split("_")[0])===norm(record.name));
      requireOffice(!existing.some(c=>c.id!==p.key),"This customer name already has a folder. Choose it from the customer list.");
      id=p.key;
    }
    const location=customerPlace(id,save,safeName(record.name));
    const defaults=blank(CUSTOMER_FIELDS);defaults.name=location.name;
    const old=readRecord(location.folder,defaults);
    if(!save) return {...old,files:documents(location.folder),legacy:id.startsWith("existing-")?id.slice(9):"",folder:location.folder && location.folder.getId()};
    return {customer:id,version:writeRecord(location.folder,old,record,p.version)};
  }
  if(p.op==="filing" || p.op==="saveFiling") {
    const save=p.op==="saveFiling", folder=taxPlace(p,save), files=documents(folder);
    const old=readRecord(folder,{...blank(FILING_FIELDS),matched:false});
    if(!save) return {...old,files,folder:folder && folder.getId()};
    const f=blank(FILING_FIELDS);for(const k of FILING_FIELDS) f[k]=String(p.record[k]||"").trim().slice(0,240);
    f.matched=p.record.matched===true;
    requireOffice([f.due,f.paid].every(x=>!x || /^\d{1,12}(\.\d{1,2})?$/.test(x)),"Enter valid amounts in baht.");
    if(f.paid || f.bankRef || f.paidOn) requireOffice(f.paid && f.bankRef && /^\d{4}-\d\d-\d\d$/.test(f.paidOn) && f.paidOn<=Utilities.formatDate(new Date(),"Asia/Bangkok","yyyy-MM-dd"),"Enter the paid amount, actual bank date and transaction reference.");
    if(f.matched) requireOffice(f.formRef && f.due && f.statementRef && f.paidOn && Number(f.due)===Number(f.paid) && ["Accountant form","Payment proof"].every(c=>files.some(x=>x.name.startsWith(c+" - "))),"To reconcile, attach the accountant form and payment proof, enter matching amounts and the statement reference.");
    return {version:writeRecord(folder,old,f,p.version)};
  }
  return uploadOffice(p);
}
function googleFetch(url,options) {
  return UrlFetchApp.fetch(url,{...options,muteHttpExceptions:true,headers:{Authorization:"Bearer "+ScriptApp.getOAuthToken(),...options.headers}});
}
function uploadOffice(p) {
  requireOffice(sameKey(p.key),"Invalid upload reference.");
  const prop="upload-"+p.key, saved=properties().getProperty(prop);
  let s=saved?JSON.parse(saved):null;
  if(p.op==="start" || p.op==="reconStart") {
    requireOffice(p.target && Number.isInteger(p.size) && p.size>0 && p.size<=104857600 && (p.op==="reconStart" || ["application/pdf","image/jpeg","image/png","image/webp","image/heic"].includes(p.mime)),"Unsupported file type or size.");
    const reconciliation=p.op==="reconStart";
    const isClient=!!p.target.customer;
    if (reconciliation) requireOffice(["image/png","image/jpeg","image/webp","application/pdf","text/csv","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(p.mime),"Unsupported reconciliation file.");
    const dest=reconciliation?reconMonth(p.month,true):isClient?customerPlace(p.target.customer,true,"").folder:taxPlace(p.target,true);
    if (!reconciliation) requireOffice((isClient?CLIENT_DOCS:TAX_DOCS).includes(p.category),"Choose a document category.");
    const name=reconciliation?safeName(p.name):p.category+" - "+safeName(p.name);

    if (reconciliation && entries(dest.getFilesByName(name)).some(f=>!f.isTrashed() && f.getDescription()===p.key)) {
      properties().deleteProperty(prop);
      return {offset:p.size};
    }
    if(s) {
      requireOffice(s.folder===dest.getId() && s.name===name && s.size===p.size,"Choose the file again to start a new upload.");
      if(s.offset===s.size) return {offset:s.size};
      const probe=googleFetch(s.url,{method:"put",headers:{"Content-Range":"bytes */"+s.size},payload:[]});
      if([200,201].includes(probe.getResponseCode())) s.offset=s.size;
      else if(probe.getResponseCode()===308) s.offset=byteOffset(probe);
      else if(probe.getResponseCode()===404 || probe.getResponseCode()===410) {
        const complete=entries(dest.getFilesByName(name)).some(f=>f.getDescription()===p.key);
        if(complete) s.offset=s.size; else s=null;
      } else throw Error("Could not resume upload. Try again.");
      if(s) {properties().setProperty(prop,JSON.stringify(s));return {offset:s.offset};}
    }
    const r=googleFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",{method:"post",contentType:"application/json",headers:{"X-Upload-Content-Type":p.mime,"X-Upload-Content-Length":String(p.size)},payload:JSON.stringify({name,description:p.key,parents:[dest.getId()],mimeType:p.mime})});
    const url=r.getHeaders().Location || r.getHeaders().location;
    requireOffice(r.getResponseCode()===200 && url,"Drive could not start the upload.");
    s={url,name,size:p.size,folder:dest.getId(),mime:p.mime,offset:0,at:Date.now(),reconciliation};
    for(const [k,v] of Object.entries(properties().getProperties())) if(k.startsWith("upload-") && Date.now()-JSON.parse(v).at>7*86400000)properties().deleteProperty(k);
    properties().setProperty(prop,JSON.stringify(s));return {offset:0};
  }
  requireOffice((p.op==="chunk" || p.op==="reconChunk") && s,"Start or resume the upload first.");
  ownerOnly(DriveApp.getFolderById(s.folder));
  requireOffice((p.op==="reconChunk")===!!s.reconciliation,"Unknown upload.");
  if (p.op==="reconChunk") requireOffice(reconMonth(p.month,false)?.getId()===s.folder,"Unknown month upload.");
  if(p.offset<s.offset)return {offset:s.offset};
  requireOffice(p.offset===s.offset && typeof p.bytes==="string" && p.bytes.length<3000000,"Invalid upload offset.");
  const bytes=Utilities.base64Decode(p.bytes), end=p.offset+bytes.length;
  requireOffice(bytes.length>0 && end<=s.size && (end===s.size || bytes.length%262144===0),"Invalid upload size.");
  if(!p.offset) {
    const sig=bytes.slice(0,16).map(n=>String.fromCharCode(n&255)).join("");
    const ok={"application/pdf":sig.startsWith("%PDF-"),"image/jpeg":sig.startsWith("\xff\xd8\xff"),"image/png":sig.startsWith("\x89PNG\r\n\x1a\n"),"image/webp":sig.startsWith("RIFF")&&sig.slice(8,12)==="WEBP","image/heic":/^ftyp(heic|heix|mif1|hevc)/.test(sig.slice(4))};
    ok["text/csv"]=!sig.includes("\x00");
    ok["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]=sig.startsWith("PK\x03\x04");
    requireOffice(ok[s.mime],"The file contents do not match its document type.");
  }
  const r=googleFetch(s.url,{method:"put",contentType:s.mime,headers:{"Content-Range":"bytes "+p.offset+"-"+(end-1)+"/"+s.size},payload:bytes});
  requireOffice([200,201,308].includes(r.getResponseCode()),"Drive did not confirm this part. Retry the upload.");
  s.offset=r.getResponseCode()===308?byteOffset(r):s.size;
  if (s.reconciliation && s.offset===s.size) properties().deleteProperty(prop);
  else properties().setProperty(prop,JSON.stringify(s));
  return {offset:s.offset};
}
function byteOffset(r) {const range=r.getHeaders().Range || r.getHeaders().range;return range?Number(String(range).split("-")[1])+1:0;}
function doPost(e) {
  let result;
  try {
    const {secret,payload}=JSON.parse(e.postData.contents);
    const recon=typeof payload?.op==="string" && /^recon[A-Z]/.test(payload.op);
    const expected=recon?properties().getProperty("RECON_SECRET_SHA256"):
      typeof OFFICE_AUTH_HASH==="undefined"?null:OFFICE_AUTH_HASH;
    requireOffice(typeof secret==="string" && expected && digest(secret)===expected,"Access denied.");
    const lock=LockService.getScriptLock();requireOffice(lock.tryLock(25000),"Records are busy. Retry shortly.");
    try{result=recon?reconcile(payload):office(payload);}finally{lock.releaseLock();}
  }catch(error){result={error:String(error.message || "Drive request failed.").slice(0,280)};}
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}
