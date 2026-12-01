"use client";

import { useState } from "react";
import { previewReplacement, replaceAssignedDriver } from "@/app/admin/requests/operations-actions";
import { formatCents } from "@/lib/money";
import { replacementNeedsCheckoutHelp, replacementPaymentStatusLabel } from "@/lib/payments/replacement-flow";

const field = "mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4";

export type ConfirmationChoice = { id: string; label: string };

type Preview = {
  path: "same" | "lower" | "higher";
  originalCents: number;
  revisedCents: number;
  additionalCents: number;
  driverEarningsCents: number;
  commissionCents: number;
  processingCents: number;
};

export function ReplaceDriverForm({
  jobId,
  drivers,
  choices,
  paymentStatus,
  paymentDetail,
  checkoutUrl,
}: {
  jobId: string;
  drivers: { id: string; name: string }[];
  choices: ConfirmationChoice[];
  paymentStatus: string | null;
  paymentDetail: string | null;
  checkoutUrl: string | null;
}) {
  const [bid, setBid] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState("");

  async function reviewPrice() {
    setPreviewError("");
    const result = await previewReplacement(jobId, bid);
    if ("error" in result) {
      setPreview(null);
      setPreviewError(result.error);
      return;
    }
    setPreview(result);
  }

  return (
    <form action={replaceAssignedDriver} className="grid gap-3 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
      <h3 className="font-semibold text-ink">Replace driver</h3>
      <p className="text-sm text-muted">The same total reuses the card hold. A lower total reuses it and charges only the new total after delivery. A higher total needs the customer's written approval, then tries to increase the same hold.</p>
      {paymentStatus ? (
        <p role="status" className="text-base font-semibold text-ink">
          {replacementPaymentStatusLabel(paymentStatus)} {paymentDetail}
        </p>
      ) : null}
      {paymentStatus && replacementNeedsCheckoutHelp(paymentStatus) ? (
        <p className="text-sm text-muted">The original authorization stays in place until a new one is authorized. The replacement driver is not assigned before that. Nothing is captured during replacement.</p>
      ) : null}
      {checkoutUrl ? (
        <p className="text-base">
          <a className="font-semibold text-brand underline" href={checkoutUrl}>Customer checkout link</a>
        </p>
      ) : null}
      <input type="hidden" name="jobId" value={jobId} />
      <label className="font-semibold text-ink">Driver
        <select name="driverId" required className={field}>
          <option value="">Choose a driver</option>
          {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
        </select>
      </label>
      <label className="font-semibold text-ink">Bid in dollars
        <input name="bid" inputMode="decimal" required className={field} value={bid} onChange={(event) => { setBid(event.target.value); setPreview(null); }} onBlur={() => { if (bid.trim()) void reviewPrice(); }} />
      </label>
      {previewError ? <p role="alert" className="text-base text-danger">{previewError}</p> : null}
      {preview ? (
        <div className="grid gap-1 text-base text-ink">
          <p>Original authorized amount: {formatCents(preview.originalCents)}</p>
          <p>Revised customer total: {formatCents(preview.revisedCents)}</p>
          <p>Additional amount required: {formatCents(preview.additionalCents)}</p>
          <p>Revised driver earnings: {formatCents(preview.driverEarningsCents)}</p>
          <p>Platform commission: {formatCents(preview.commissionCents)}</p>
          <p>Processing fee: {formatCents(preview.processingCents)}</p>
        </div>
      ) : null}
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
      <fieldset className="grid gap-3">
          <legend className="font-semibold text-ink">Customer approval for a higher total</legend>
          <p className="text-sm text-muted">Required only when the revised total is higher. This approval is only for this booking and this revised total. It cannot be reused for a later increase.</p>
          <label className="font-semibold text-ink">Customer message
            <select name="customerMessage" className={field} defaultValue="">
              <option value="">Select a message, or enter confirmation below</option>
              {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
          </label>
          <label className="font-semibold text-ink">Written confirmation
            <textarea name="confirmationText" className={`${field} min-h-24 py-3`} />
          </label>
          <label className="font-semibold text-ink">Screenshot
            <input name="evidence" type="file" accept="image/jpeg,image/png,image/webp" className={field} />
          </label>
          <label className="flex min-h-12 items-start gap-3 font-semibold text-ink">
            <input name="customerApproved" type="checkbox" className="mt-1" />
            I confirm that the customer explicitly approved the revised total and authorized Pickuply to increase the existing payment authorization.
          </label>
      </fieldset>
      <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white">
        {preview?.path === "higher" ? "Authorize & Replace Driver" : "Replace driver"}
      </button>
    </form>
  );
}
