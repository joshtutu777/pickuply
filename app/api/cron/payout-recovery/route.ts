import { connection } from "next/server";
import { NextResponse } from "next/server";
import { runCron } from "@/lib/cron/record";
import { restoreManagedSchedules } from "@/lib/payments/payouts";

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return runCron("payout-recovery", async () => {
    const result = await restoreManagedSchedules();
    return { ok: true, ...result };
  });
}
