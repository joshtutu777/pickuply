import { liftDriverRemoval, removeDriverForCause } from "@/app/admin/drivers/removal-actions";
import { formatInNewYork } from "@/lib/account/restriction";
import { removalCategories, removalCategoryLabel, removalLengths } from "@/lib/admin/phone-protection";
import { createClient } from "@/lib/supabase/server";

const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4 font-normal";
const button = "inline-flex min-h-12 items-center justify-center rounded-full bg-ink px-6 font-semibold text-white";

export async function DisciplinaryRemoval({ driverId }: { driverId: string }) {
  const supabase = await createClient();
  const { data: current, error } = await supabase
    .from("driver_disciplinary_removals")
    .select("category, reason, expires_at")
    .eq("driver_id", driverId)
    .is("lifted_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  return (
    <section className="mt-8 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
      <h2 className="font-display text-2xl font-semibold text-ink">Disciplinary removal</h2>
      {error ? (
        <p className="mt-2 text-base text-danger">Disciplinary removal is not available right now.</p>
      ) : current ? (
        <form action={liftDriverRemoval} className="mt-2 space-y-3">
          <input type="hidden" name="driverId" value={driverId} />
          <p className="text-base font-semibold text-ink">
            {removalCategoryLabel(current.category)} · until {formatInNewYork(current.expires_at)}
          </p>
          <p className="text-base text-ink">{current.reason}</p>
          <p className="text-base text-ink">
            If this account is deleted before then, the phone number stays blocked until that date. Reopening the
            application keeps this restriction. Approving the driver again ends it.
          </p>
          <label className="block text-base font-semibold text-ink" htmlFor="lift-explanation">
            Why lift this restriction?
            <textarea id="lift-explanation" name="explanation" required minLength={3} maxLength={500} className={`${field} min-h-20 py-3`} />
          </label>
          <button type="submit" className={button}>Lift restriction</button>
        </form>
      ) : (
        <form action={removeDriverForCause} className="mt-2 space-y-3">
          <input type="hidden" name="driverId" value={driverId} />
          <p className="text-base text-ink">
            Use this only for misconduct. It removes the driver. If the account is deleted before the restriction ends,
            the phone number stays blocked until then. For missing documents or an unsuccessful application, use Decline.
          </p>
          <label className="block text-base font-semibold text-ink" htmlFor="removal-category">
            Category
            <select id="removal-category" name="category" required defaultValue="" className={field}>
              <option value="" disabled>Choose a category</option>
              {removalCategories.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <p className="text-sm text-muted">
            Someone who was never approved can be removed here only for fraud, abuse, or safety.
          </p>
          <label className="block text-base font-semibold text-ink" htmlFor="removal-length">
            How long the restriction lasts
            <select id="removal-length" name="length" required defaultValue="" className={field}>
              <option value="" disabled>Choose a length</option>
              {removalLengths.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-base font-semibold text-ink" htmlFor="removal-explanation">
            What happened (the driver can see this)
            <textarea id="removal-explanation" name="explanation" required minLength={3} maxLength={500} className={`${field} min-h-24 py-3`} />
          </label>
          <button type="submit" className={button}>Remove for misconduct</button>
        </form>
      )}
    </section>
  );
}
