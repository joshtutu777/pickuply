import { editAdminBooking, sendEmergencyDispatch } from "@/app/admin/requests/operations-actions";
import { PersonLink } from "@/components/admin/person-link";
import { ReplaceDriverForm, type ConfirmationChoice } from "@/components/admin/replace-driver-form";
import { displayFullName } from "@/lib/auth/name";
import { createClient } from "@/lib/supabase/server";

const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4";

export async function BookingOperations({
  jobId,
  status,
  checkoutUrl = null,
}: {
  jobId: string;
  status: string;
  checkoutUrl?: string | null;
}) {
  const supabase = await createClient();
  const booking = await supabase.from("jobs").select("customer_id, market_id").eq("id", jobId).maybeSingle();
  // Unresolved historical jobs keep their earlier Georgia access.
  const marketId: string | null =
    booking.data?.market_id ??
    (booking.data ? ((await supabase.from("markets").select("id").eq("legacy_operating", true).maybeSingle()).data?.id ?? null) : null);
  const drivers = marketId
    ? await supabase
        .from("driver_markets")
        .select("driver_id, drivers!inner(status)")
        .eq("market_id", marketId)
        .in("status", ["approved", "follows_account"])
        .in("drivers.status", ["active", "approved_new"])
        .limit(40)
    : { data: [] };
  const ids = (drivers.data ?? []).map((row) => row.driver_id as string);
  const names = ids.length
    ? await supabase.from("profiles").select("id, first_name, last_name, full_name").in("id", ids)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null; full_name: string | null }[] };
  const options = (names.data ?? []).map((row) => ({
    id: row.id,
    name: displayFullName({ firstName: row.first_name, lastName: row.last_name, fullName: row.full_name }) || "Driver",
  }));
  const paymentState = await supabase.from("replacement_payment_states").select("status, detail").eq("job_id", jobId).maybeSingle();
  const choices: ConfirmationChoice[] = [];
  if (booking.data?.customer_id) {
    const threads = await supabase.from("message_threads").select("id").eq("job_id", jobId);
    const threadIds = (threads.data ?? []).map((row) => row.id);
    if (threadIds.length > 0) {
      const messages = await supabase
        .from("messages")
        .select("id, body")
        .in("thread_id", threadIds)
        .eq("sender_id", booking.data.customer_id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(10);
      for (const row of messages.data ?? []) {
        choices.push({ id: `job:${row.id}`, label: `Booking message: ${row.body.slice(0, 80)}` });
      }
    }
    const texts = await supabase
      .from("sms_messages")
      .select("id, body")
      .eq("profile_id", booking.data.customer_id)
      .eq("direction", "in")
      .order("created_at", { ascending: false })
      .limit(10);
    for (const row of texts.data ?? []) {
      choices.push({ id: `sms:${row.id}`, label: `Text: ${row.body.slice(0, 80)}` });
    }
  }

  return (
    <section className="mt-8 grid gap-6">
      <h2 className="font-display text-2xl font-semibold text-ink">Booking operations</h2>
      {status === "assigned" ? (
        <ReplaceDriverForm
          jobId={jobId}
          drivers={options}
          choices={choices}
          paymentStatus={paymentState.data?.status ?? null}
          paymentDetail={paymentState.data?.detail ?? null}
          checkoutUrl={checkoutUrl}
        />
      ) : null}
      <form action={editAdminBooking} className="grid gap-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
        <h3 className="font-semibold text-ink">Edit booking</h3>
        <p className="text-sm text-muted">Leave a field blank to keep it. A changed street address clears the old map pin.</p>
        <input type="hidden" name="jobId" value={jobId} />
        <label className="font-semibold text-ink">Pickup address<input name="pickupAddress" className={field} /></label>
        <label className="font-semibold text-ink">Pickup unit<input name="pickupUnit" className={field} /></label>
        <label className="font-semibold text-ink">Drop-off address<input name="dropoffAddress" className={field} /></label>
        <label className="font-semibold text-ink">Drop-off unit<input name="dropoffUnit" className={field} /></label>
        <label className="font-semibold text-ink">Contact name<input name="contactName" className={field} /></label>
        <label className="font-semibold text-ink">Contact phone<input name="contactPhone" className={field} /></label>
        <label className="font-semibold text-ink">Description<textarea name="description" className={`${field} min-h-24 py-3`} /></label>
        <label className="font-semibold text-ink">Access notes<textarea name="accessNotes" className={`${field} min-h-24 py-3`} /></label>
        <label className="font-semibold text-ink">Delivery notes<textarea name="deliveryNotes" className={`${field} min-h-24 py-3`} /></label>
        <label className="font-semibold text-ink">Pickup date<input name="date" className={field} /></label>
        <label className="flex min-h-12 items-center gap-3 font-semibold text-ink"><input name="asap" type="checkbox" /> ASAP</label>
        <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-ink px-6 font-semibold text-white">Save booking</button>
      </form>
      {status === "assigned" || status === "en_route" ? (
        <form action={sendEmergencyDispatch} className="grid gap-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
          <h3 className="font-semibold text-ink">Emergency dispatch</h3>
          <p className="text-sm text-muted">The text uses the city and ZIP only. The street address is not included.</p>
          <input type="hidden" name="jobId" value={jobId} />
          <label className="font-semibold text-ink">Offer shown to drivers<input name="offer" className={field} /></label>
          <fieldset className="grid gap-2">
            <legend className="font-semibold text-ink">Drivers</legend>
            {options.map((driver) => (
              <div key={driver.id} className="flex min-h-12 items-center gap-3 text-ink">
                <label className="flex min-h-12 items-center gap-3">
                  <input type="checkbox" name="driverId" value={driver.id} />
                  <span className="sr-only">Select {driver.name}</span>
                </label>
                <PersonLink id={driver.id} role="driver" name={driver.name} fallback="Driver" />
              </div>
            ))}
          </fieldset>
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-ink px-6 font-semibold text-white">Send dispatch text</button>
        </form>
      ) : null}
    </section>
  );
}
