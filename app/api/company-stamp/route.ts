import { NextResponse } from "next/server";
import { hasSettleAccess } from "../../access";

export const dynamic = "force-dynamic";

type CachedStamp = { bytes: Uint8Array; mime: string; fetchedAt: number };
let cachedStamp: CachedStamp | null = null;
const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour in-memory cache per server instance

export async function GET() {
  if (!(await hasSettleAccess())) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  if (cachedStamp && Date.now() - cachedStamp.fetchedAt < CACHE_TTL_MS) {
    return new NextResponse(Buffer.from(cachedStamp.bytes), {
      status: 200,
      headers: {
        "Content-Type": cachedStamp.mime,
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  const url = process.env.FINANCE_SHEETS_URL;
  const secret = process.env.FINANCE_SHEETS_SECRET;
  if (!url || !secret) {
    return NextResponse.json({ error: "Finance Master connection is not configured." }, { status: 503 });
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ secret, payload: { action: "getCompanyStamp" } }),
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: "Could not load company stamp from Google Drive." }, { status: 502 });
    }
    const data = (await res.json()) as { ok?: boolean; base64?: string; mime?: string; error?: string };
    if (!data.ok || !data.base64) {
      return NextResponse.json({ error: data.error || "Company stamp unavailable." }, { status: 404 });
    }
    const bytes = new Uint8Array(Buffer.from(data.base64, "base64"));
    const mime = data.mime || "image/png";
    cachedStamp = { bytes, mime, fetchedAt: Date.now() };
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return NextResponse.json({ error: "Timed out loading company stamp." }, { status: 504 });
  }
}
