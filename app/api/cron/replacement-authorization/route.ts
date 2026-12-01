import { connection } from "next/server";
import { NextResponse } from "next/server";
import { runCron } from "@/lib/cron/record";
import { scanReplacementAuthorizations } from "@/lib/payments/replacement-runner";

export const maxDuration = 60;

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return runCron("replacement-authorization", async () => {
    const result = await scanReplacementAuthorizations();
    return { ok: true, ...result };
  });
}
