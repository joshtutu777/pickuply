"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { interpretReturnedFunds } from "@/lib/payments/payout-allocate";
import { reverseTransferForRecovery } from "@/lib/payments/refunds";
import { getStripeForRecordedMode } from "@/lib/stripe";
import { createClient } from "@/lib/supabase/server";

function back(error: string): never {
  redirect(`/admin/payouts?error=${encodeURIComponent(error)}`);
}

export async function recordOutsidePayment(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_external_payment", {
    target_entry: String(formData.get("entryId") ?? ""),
    method: String(formData.get("method") ?? ""),
    reference: String(formData.get("reference") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });
  if (error) back("The outside payment could not be recorded.");
  redirect("/admin/payouts");
}

export async function recoverReversal(formData: FormData) {
  await connection();
  const obligationId = String(formData.get("obligationId") ?? "");
  const reason = String(formData.get("reason") ?? "");
  const supabase = await createClient();
  const { data } = await supabase
    .from("recovery_obligations")
    .select("ledger_id")
    .eq("id", obligationId)
    .maybeSingle();
  if (!data) back("That recovery was not found.");
  const entry = await supabase.from("ledger_entries").select("stripe_transfer_id").eq("id", data.ledger_id).maybeSingle();
  if (!entry.data?.stripe_transfer_id) back("There is no transfer to reverse.");
  try {
    await reverseTransferForRecovery(obligationId, entry.data.stripe_transfer_id, reason);
  } catch {
    back("The transfer could not be reversed.");
  }
  redirect("/admin/payouts");
}

export async function recoverDeduction(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("apply_recovery_deduction", {
    target_obligation: String(formData.get("obligationId") ?? ""),
    target_entry: String(formData.get("entryId") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });
  if (error) back("That earning could not cover the recovery.");
  redirect("/admin/payouts");
}

export async function setAutomatedPayouts(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_automated_payouts", {
    enabled: formData.get("enabled") === "on",
  });
  if (error) back("Automated bank payouts could not be changed.");
  redirect("/admin/payouts?saved=1");
}

export async function setPayoutOperatingMode(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_payout_operating_mode", {
    target_mode: String(formData.get("mode") ?? ""),
  });
  if (error) back("The payout mode could not be changed.");
  redirect("/admin/payouts?saved=1");
}

export async function setPayoutExclusion(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_payout_exclusion", {
    target_driver: String(formData.get("driverId") ?? ""),
    excluded: formData.get("excluded") === "on",
    reason: String(formData.get("reason") ?? ""),
  });
  if (error) back("That driver's payout exclusion could not be changed.");
  redirect("/admin/payouts?saved=1");
}

export async function setPayoutPilot(formData: FormData) {
  await connection();
  const raw = String(formData.get("driverId") ?? "").trim();
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_payout_pilot", {
    target_driver: raw || null,
  });
  if (error) back("The pilot driver could not be changed.");
  redirect("/admin/payouts?saved=1");
}

export async function matchHistoricalPayout(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const amount = Number(formData.get("amountCents") ?? "");
  const { error } = await supabase.rpc("apply_historical_payout", {
    target_driver: String(formData.get("driverId") ?? ""),
    payout_id: String(formData.get("payoutId") ?? ""),
    amount_cents: amount,
    arrival_date: String(formData.get("arrivalDate") ?? "") || null,
    automatic: formData.get("automatic") === "on",
    destination_last4: String(formData.get("last4") ?? "") || null,
    destination_bank: String(formData.get("bank") ?? "") || null,
  });
  if (error) back("That payout could not be matched. Nothing was paid out.");
  redirect("/admin/payouts?saved=1");
}

export async function checkReturnedFunds(formData: FormData) {
  await connection();
  const payoutId = String(formData.get("payoutId") ?? "");
  const supabase = await createClient();
  const { data: payout } = await supabase
    .from("driver_bank_payouts")
    .select("stripe_payout_id, driver_id, amount_cents, status, previous_status, failure_balance_transaction, livemode")
    .eq("stripe_payout_id", payoutId)
    .maybeSingle();
  if (
    !payout ||
    payout.status !== "failed" ||
    payout.previous_status !== "paid" ||
    !payout.failure_balance_transaction ||
    payout.amount_cents == null
  ) {
    back("This payout does not have returned funds to check.");
  }
  const { data: account } = await supabase
    .from("driver_connect_accounts")
    .select("stripe_account_id")
    .eq("driver_id", payout.driver_id)
    .eq("livemode", payout.livemode === true)
    .maybeSingle();
  if (!account?.stripe_account_id) back("The driver's Stripe account was not found.");
  let decision: ReturnType<typeof interpretReturnedFunds>;
  try {
    const stripe = getStripeForRecordedMode(payout.livemode === true);
    const transaction = await stripe.balanceTransactions.retrieve(
      payout.failure_balance_transaction,
      {},
      { stripeAccount: account.stripe_account_id },
    );
    const source = transaction.source;
    decision = interpretReturnedFunds({
      payoutId: payout.stripe_payout_id,
      payoutAmountCents: payout.amount_cents,
      failureTransactionId: payout.failure_balance_transaction,
      transaction: {
        id: transaction.id,
        type: transaction.type,
        status: transaction.status,
        amountCents: transaction.amount,
        sourceId: typeof source === "string" ? source : source?.id ?? null,
      },
    });
  } catch {
    back("Stripe could not confirm the returned funds. Nothing was changed.");
  }
  if ("error" in decision) back(decision.error);
  const { error } = await supabase.rpc("confirm_returned_funds", {
    payout_id: payout.stripe_payout_id,
    transaction_id: payout.failure_balance_transaction,
    funds_available: decision.available,
  });
  if (error) back("The returned funds could not be recorded. No payout was started.");
  redirect("/admin/payouts?saved=1");
}

export async function resolvePayoutException(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("resolve_payout_exception", {
    target_exception: String(formData.get("exceptionId") ?? ""),
  });
  if (error) back("The exception could not be resolved.");
  redirect("/admin/payouts?saved=1");
}

export async function releasePayoutBlock(formData: FormData) {
  await connection();
  const supabase = await createClient();
  const { error } = await supabase.rpc("release_payout_block", {
    target_claim: String(formData.get("claimId") ?? ""),
  });
  if (error) back("The payout block could not be released.");
  redirect("/admin/payouts?saved=1");
}
