import { hasSettleAccess } from "../../access";

export const maxDuration = 60;
export async function POST(request: Request) {
  const reply = (value: unknown, status = 200) => Response.json(value, {status, headers: {"Cache-Control":"private, no-store"}});
  if (!(await hasSettleAccess())) return reply({error:"Unlock Subata Settle to open private records."},403);
  if (request.headers.get("origin") !== new URL(request.url).origin) return reply({error:"Open the form from Subata Settle."},403);
  const url=process.env.SETTLE_OFFICE_URL, secret=process.env.SETTLE_OFFICE_SECRET;
  if (!url || !secret) return reply({error:"Private Drive storage is awaiting connection."},503);
  try {
    const payload=await request.json();
    if (!["customers","customer","saveCustomer","filing","saveFiling","start","chunk"].includes(payload.op))
      return reply({error:"Unknown records action."},400);
    const upstream=await fetch(url,{method:"POST",cache:"no-store",body:JSON.stringify({secret,payload}),signal:AbortSignal.timeout(50000)});
    if (!upstream.ok) throw new Error();
    const result=await upstream.json();
    return reply(result,result.error?400:200);
  } catch {return reply({error:"Could not confirm the Drive operation. Retry using the same form."},502);}
}
