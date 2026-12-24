import { startTip } from "@/app/jobs/tip-actions";
import { PendingButton } from "@/components/pending-button";
import { formatCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { suggestedTipCents } from "@/lib/tips/amounts";

type TipRow = {
  id: string;
  amount_cents: number;
  status: string;
  paid_at: string | null;
  refunded_cents: number;
};

export async function TipPanel({
  jobId,
  driverFirstName,
  tipNotice,
  processing = false,
}: {
  jobId: string;
  driverFirstName: string | null;
  tipNotice?: string | null;
  processing?: boolean;
}) {
  const supabase = await createClient();
  const [{ data: eligibility }, { data: tips }] = await Promise.all([
    supabase.rpc("tip_eligibility", { target_job: jobId }),
    supabase
      .from("job_tips")
      .select("id, amount_cents, status, paid_at, refunded_cents")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false }),
  ]);
  const info = (eligibility ?? {}) as {
    eligible?: boolean;
    reason?: string | null;
    amount_cents?: number;
    status?: string;
    refunded_cents?: number;
  };
  const paid = ((tips ?? []) as TipRow[]).find((tip) => tip.paid_at);
  const driver = driverFirstName?.trim() || "your driver";

  if (paid) {
    const kept = paid.amount_cents - paid.refunded_cents;
    return (
      <section className="mx-auto mt-6 w-full max-w-xl px-4">
        <h2 className="text-lg font-semibold text-ink">Tip</h2>
        <p className="mt-2 text-base text-ink">
          You tipped {driver} {formatCents(paid.amount_cents)}.
          {paid.refunded_cents > 0 ? ` ${formatCents(paid.refunded_cents)} was refunded.` : ""}
          {kept > 0 ? " 100% of the tip goes to the driver." : ""}
        </p>
      </section>
    );
  }

  if (processing) {
    return (
      <section className="mx-auto mt-6 w-full max-w-xl px-4" id="tip">
        <h2 className="text-lg font-semibold text-ink">Tip</h2>
        <p className="mt-2 text-base text-ink">Your tip is being processed.</p>
      </section>
    );
  }

  if (!info.eligible) {
    if (info.reason === "the tip window has closed") {
      return (
        <section className="mx-auto mt-6 w-full max-w-xl px-4">
          <h2 className="text-lg font-semibold text-ink">Tip</h2>
          <p className="mt-2 text-base text-ink">The 7-day tip window for this booking has closed.</p>
        </section>
      );
    }
    return null;
  }

  return (
    <section className="mx-auto mt-6 w-full max-w-xl px-4" id="tip">
      <h2 className="text-lg font-semibold text-ink">Leave a tip</h2>
      <p className="mt-1 text-base text-muted">
        Optional. 100% of the tip goes to {driver}. Pickuply does not take a commission. This is a separate payment from the booking.
      </p>
      {tipNotice ? <p className="mt-2 text-base text-danger">{tipNotice}</p> : null}
      <form action={startTip} className="mt-3 grid gap-3">
        <input type="hidden" name="jobId" value={jobId} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {suggestedTipCents.map((cents) => (
            <PendingButton
              key={cents}
              idle={formatCents(cents)}
              pendingLabel="Opening"
              name="suggested"
              value={String(cents)}
              className="inline-flex min-h-12 items-center justify-center rounded-full bg-paper-raised px-4 font-semibold text-ink ring-1 ring-line"
            />
          ))}
        </div>
        <label className="text-base font-semibold text-ink">
          Custom amount
          <input
            name="custom"
            inputMode="decimal"
            placeholder="1 to 200"
            className="mt-1 min-h-12 w-full rounded-2xl border border-line px-3"
          />
        </label>
        <PendingButton
          idle="Leave a tip"
          pendingLabel="Opening checkout"
          className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white"
        />
      </form>
    </section>
  );
}
