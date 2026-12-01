import { editAdminBooking, replaceAssignedDriver, sendEmergencyDispatch } from "@/app/admin/requests/operations-actions";
import { displayFullName } from "@/lib/auth/name";
import { createClient } from "@/lib/supabase/server";

const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4";

export async function BookingOperations({ jobId, status }: { jobId: string; status: string }) {
  const supabase = await createClient();
  const drivers = await supabase.from("drivers").select("profile_id").in("status", ["active", "approved_new"]).limit(40);
  const ids = (drivers.data ?? []).map((row) => row.profile_id);
  const names = ids.length
    ? await supabase.from("profiles").select("id, first_name, last_name, full_name").in("id", ids)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null; full_name: string | null }[] };
  const options = (names.data ?? []).map((row) => ({
    id: row.id,
    name: displayFullName({ firstName: row.first_name, lastName: row.last_name, fullName: row.full_name }) || "Driver",
  }));

  return (
    <section className="mt-8 grid gap-6">
      <h2 className="font-display text-2xl font-semibold text-ink">Booking operations</h2>
      {status === "assigned" ? (
        <form action={replaceAssignedDriver} className="grid gap-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
          <h3 className="font-semibold text-ink">Replace driver</h3>
          <p className="text-sm text-muted">The same customer total keeps the current card hold. A lower total is not changed yet. A higher total starts a new card checkout and keeps the old hold until the new one is authorized.</p>
          <input type="hidden" name="jobId" value={jobId} />
          <label className="font-semibold text-ink">Driver
            <select name="driverId" required className={field}>
              <option value="">Choose a driver</option>
              {options.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
            </select>
          </label>
          <label className="font-semibold text-ink">Bid in dollars
            <input name="bid" inputMode="decimal" required className={field} />
          </label>
          <label className="font-semibold text-ink">Reason
            <input name="reason" required minLength={3} className={field} />
          </label>
          <label className="font-semibold text-ink">Pickup date
            <input name="date" className={field} />
          </label>
          <label className="flex min-h-12 items-center gap-3 font-semibold text-ink">
            <input name="asap" type="checkbox" /> ASAP
          </label>
          <label className="font-semibold text-ink">Delivery notes
            <textarea name="instructions" className={`${field} min-h-24 py-3`} />
          </label>
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">Replace driver</button>
        </form>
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
              <label key={driver.id} className="flex min-h-12 items-center gap-3 text-ink">
                <input type="checkbox" name="driverId" value={driver.id} /> {driver.name}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-ink px-6 font-semibold text-white">Send dispatch text</button>
        </form>
      ) : null}
    </section>
  );
}
