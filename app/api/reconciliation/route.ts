import { hasSettleAccess } from "../../access";
import type { Month } from "../../reconciliation/model";
import { sheetOpenItems, validateMonth } from "../../reconciliation/validation";

export const maxDuration = 60;

const operations = ["reconLoad", "reconSave", "reconStart", "reconChunk", "reconLink", "reconRead"];

export async function POST(request: Request) {
  const reply = (value: unknown, status = 200) => Response.json(value, {
    status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
  if (!(await hasSettleAccess())) return reply({ error: "Unlock Subata Settle to use reconciliation." }, 403);
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return reply({ error: "Open the form in Subata Settle." }, 403);
  }
  const url = process.env.SETTLE_RECON_URL || process.env.SETTLE_OFFICE_URL;
  const secret = process.env.SETTLE_RECON_SECRET;
  if (!url || !secret) return reply({ error: "Reconciliation Drive storage needs SETTLE_RECON_URL and SETTLE_RECON_SECRET." }, 503);
  try {
    const body = await request.text();
    if (body.length > 3_100_000) return reply({ error: "This request is too large." }, 413);
    const payload = JSON.parse(body);
    if (!operations.includes(payload?.op) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(payload?.month)) {
      return reply({ error: "Invalid reconciliation action or month." }, 400);
    }
    if (payload.op === "reconSave") {
      const data = payload.data as Month;
      if (body.length > 1_900_000) return reply({ error: "This month draft is too large to save in one revision." }, 413);
      const problem = validateMonth(data, payload.month);
      if (problem) return reply({ error: problem }, 400);
      payload.openItems = sheetOpenItems(data);
    }
    const response = await fetch(url, {
      method: "POST", cache: "no-store", body: JSON.stringify({ secret, payload }),
      signal: AbortSignal.timeout(51000),
    });
    if (!response.ok) throw Error();
    const result = await response.json();
    return reply(result, result.code === "conflict" ? 409 : result.error ? 400 : 200);
  } catch {
    return reply({ error: "Google did not confirm the operation. Retry the same action." }, 502);
  }
}
