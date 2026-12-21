import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { smsSegments } from "@/lib/communications/sms";
import { safeReturnPath } from "@/lib/auth/safe-return-path";
import { customerRequestEntry } from "@/lib/jobs/customer-request";
import {
  awaitingConfirmation,
  canConfirmDelivery,
  confirmationPath,
  confirmationUrl,
  deliveryCompleteSms,
  driverInstructionsSms,
  nextConfirmationReminder,
  repeatConfirmCaptures,
} from "@/lib/jobs/delivery-confirmation";

const jobId = "588c21d4-47e1-4ce9-9897-7a1ee9bf6dcf";
const other = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("the confirmation link is the booking page and does not confirm by itself", () => {
  assert.equal(confirmationPath(jobId), `/jobs/${jobId}`);
  assert.equal(confirmationUrl("https://pickuplyapp.com", jobId), `https://pickuplyapp.com/jobs/${jobId}`);
  const text = deliveryCompleteSms("https://pickuplyapp.com", jobId);
  assert.equal(
    text,
    `Your Pickuply driver has marked your delivery as complete. Please confirm receipt in the app to finalize your transaction: https://pickuplyapp.com/jobs/${jobId}`,
  );
  assert.equal(smsSegments(text) >= 1, true);
  assert.equal(
    driverInstructionsSms(),
    "Pickuply: Update every delivery stage in the app, upload required photos, mark delivery complete, and ask the customer to confirm receipt to finalize payment.",
  );
  assert.equal(text.includes("confirm=1"), false);
  assert.equal(safeReturnPath(confirmationPath(jobId)), `/jobs/${jobId}`);
  assert.equal(customerRequestEntry(jobId, false), "sign-in");
  assert.equal(customerRequestEntry(jobId, true), "show");
});

test("only that customer can confirm, and a repeat click does not capture again", () => {
  assert.equal(canConfirmDelivery("customer", "customer"), true);
  assert.equal(canConfirmDelivery("other", "customer"), false);
  assert.equal(canConfirmDelivery(null, "customer"), false);
  assert.equal(repeatConfirmCaptures(false, false), true);
  assert.equal(repeatConfirmCaptures(true, false), false);
  assert.equal(repeatConfirmCaptures(false, true), false);
  const sql = readFileSync(new URL("../../supabase/migrations/0022_job_execution.sql", import.meta.url), "utf8");
  assert.match(sql, /only the customer can confirm delivery/);
  assert.match(sql, /if job_row.customer_confirmed_at is not null then\s+return;/);
  const capture = readFileSync(new URL("../payments/capture.ts", import.meta.url), "utf8");
  assert.match(capture, /idempotencyKey: `capture:/);
});

test("each waiting delivery stays separate until it is confirmed or captured", () => {
  const open = {
    status: "delivered",
    confirmedAt: null,
    paymentStatus: "authorized",
    disputed: false,
    deliveredAt: "2026-12-02T01:31:39.040Z",
  };
  assert.equal(awaitingConfirmation(open), true);
  assert.equal(awaitingConfirmation({ ...open, confirmedAt: "2026-12-02T01:39:05.462Z" }), false);
  assert.equal(awaitingConfirmation({ ...open, paymentStatus: "captured" }), false);
  assert.equal(awaitingConfirmation({ ...open, disputed: true }), false);
  assert.equal(awaitingConfirmation({ ...open, status: "completed" }), false);
  assert.notEqual(confirmationPath(jobId), confirmationPath(other));
  const next = nextConfirmationReminder({
    deliveredAt: open.deliveredAt,
    sentStages: [],
    now: "2026-12-02T01:40:00.000Z",
    stillWaiting: true,
  });
  assert.equal(next?.id, "30m");
  assert.equal(nextConfirmationReminder({ ...{ deliveredAt: open.deliveredAt, sentStages: ["30m", "2h", "12h"], now: "2026-12-02T20:00:00.000Z", stillWaiting: true } }), null);
});

test("the migration links the delivery text to the booking and does not change a completed job", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0158_confirmation_and_payout_hold.sql", import.meta.url), "utf8");
  assert.match(sql, /https:\/\/pickuplyapp\.com\/jobs\//);
  assert.equal(sql.includes("update public.jobs"), false);
  assert.match(sql, /interval '24 hours'/);
});
