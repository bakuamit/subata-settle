export type TaxData = {
  invoices: {ref:string; sale:string; customer:string; vat:string|null; wht:string|null; net:string|null; received:string|null; receivedOn:string}[];
  payments: {id:string; sale:string; date:string; amount:string|null; currency:string; note:string}[];
};
type TaxRow = {id:string; ref:string; date:string; customer:string; amount:bigint; vat:bigint; wht:bigint};
type Month = {month:string; rows:TaxRow[]; vat:bigint; wht:bigint};
const zero = BigInt(0);
const validAmount = (s:string|null): s is string => !!s && /^\d+$/.test(s);
const validDate = (s:string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

export function receiptTaxReport(data:TaxData) {
  const months = new Map<string,Month>();
  const review = new Set<string>();
  const groups = new Map<string,TaxData["payments"]>();
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const p of data.payments) { if(ids.has(p.id)) duplicates.add(p.id); ids.add(p.id); }
  for (const p of data.payments) {
    const explicit = p.note.includes(" |") ? p.note.split(" |")[0].trim() : "";
    const matches = data.invoices.filter(i=>explicit ? i.ref===explicit : p.sale && p.sale===i.sale);
    if (matches.length!==1) { review.add(p.id+" · Invoice link needs review"); continue; }
    const ref=matches[0].ref;
    const payments=groups.get(ref) || [];
    payments.push(p); groups.set(ref,payments);
  }
  for(const i of data.invoices) {
    const payments = groups.get(i.ref) || [];
    if(i.receivedOn && !payments.length && validAmount(i.received) && BigInt(i.received)>zero) {
      payments.push({id:i.ref+"-confirmed",sale:i.sale,date:i.receivedOn,amount:i.received,currency:"THB",note:""});
    }
    if(!payments.length) {
      if(validAmount(i.received) && BigInt(i.received)>zero) review.add(i.ref+" · Bank receipt date needed");
      continue;
    }
    if(!validAmount(i.vat) || !validAmount(i.wht) || !validAmount(i.net) || BigInt(i.net)===zero ||
       payments.some(p=>duplicates.has(p.id) || !validDate(p.date) || !validAmount(p.amount) || p.currency.toUpperCase()!=="THB")) {
      review.add(i.ref+" · Check receipt date, currency, duplicates and invoice tax figures"); continue;
    }
    const net=BigInt(i.net), vat=BigInt(i.vat), wht=BigInt(i.wht);
    let settled=zero, priorVat=zero, priorWht=zero;
    for(const p of payments.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id))) {
      const amount=BigInt(p.amount!);
      const charges=/\| Bank charges THB (\d+(?:\.\d{1,2})?)$/.exec(p.note);
      settled+=amount+(charges?BigInt(Math.round(Number(charges[1])*100)):zero);
      const applied=settled>net?net:settled;
      const share=(tax:bigint)=>(tax*applied+net/BigInt(2))/net;
      const row={id:p.id,ref:i.ref,customer:i.customer,date:p.date,amount,vat:share(vat)-priorVat,wht:share(wht)-priorWht};
      priorVat+=row.vat; priorWht+=row.wht;
      const month=p.date.slice(0,7);
      const group=months.get(month) || {month,rows:[],vat:zero,wht:zero};
      group.rows.push(row);group.vat+=row.vat;group.wht+=row.wht;months.set(month,group);
    }
    if(validAmount(i.received) && BigInt(i.received)>payments.reduce((a,p)=>a+BigInt(p.amount!),zero))
      review.add(i.ref+" · Additional bank receipts need dates");
  }
  return {months:[...months.values()].sort((a,b)=>b.month.localeCompare(a.month)),review:[...review]};
}
