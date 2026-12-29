"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { requireAdmin } from "@/lib/auth/session";
import { clearanceExpiry, coordinate, isUuid, marketActionError, requirementKey } from "@/lib/markets/admin";
import {
  activationStageProblem,
  launchStageColumns,
  stageAuthorized,
  stageBlockedMessage,
  type LaunchStages,
} from "@/lib/markets/launch-stages";
import { createClient } from "@/lib/supabase/server";

function text(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

function checked(formData: FormData, name: string): boolean {
  return formData.get(name) === "on";
}

function fail(page: string, message: string): never {
  redirect(`${page}?error=${encodeURIComponent(message)}`);
}

/** Runs one market function as the signed-in admin. The database checks the permission again. */
async function run(page: string, fn: string, args: Record<string, unknown>): Promise<never> {
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  revalidatePath(page);
  if (error) fail(page, marketActionError(error));
  redirect(`${page}?saved=1`);
}

async function marketPage(formData: FormData): Promise<{ page: string; marketId: string }> {
  await connection();
  await requireAdmin("/admin/markets");
  const marketId = text(formData, "marketId");
  if (!isUuid(marketId)) fail("/admin/markets", "Choose a market.");
  return { page: "/admin/markets", marketId };
}

async function driverPage(formData: FormData): Promise<{ page: string; marketId: string; driverId: string }> {
  await connection();
  await requireAdmin("/admin/drivers");
  const marketId = text(formData, "marketId");
  const driverId = text(formData, "driverId");
  if (!isUuid(marketId) || !isUuid(driverId)) fail("/admin/markets", "Choose a driver and a market.");
  return { page: `/admin/drivers/${driverId}`, marketId, driverId };
}

/** Null when it cannot be read. The database then gives the answer. */
async function launchStages(marketId: string): Promise<LaunchStages | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("markets").select(launchStageColumns).eq("id", marketId).maybeSingle();
  return (data as LaunchStages | null) ?? null;
}

export async function saveMarketActivation(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  const requests = checked(formData, "requests");
  const paidBookings = checked(formData, "paidBookings");
  if (requests || paidBookings) {
    const stages = await launchStages(marketId);
    const problem = stages ? activationStageProblem(stages, { requests, paidBookings }) : null;
    if (problem) fail(page, problem);
  }
  await run(page, "set_market_activation", {
    target_market: marketId,
    recruitment: checked(formData, "recruitment"),
    requests,
    paid_bookings: paidBookings,
  });
}

export async function recordMarketClearance(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  const day = text(formData, "expires");
  let expires: string | null = null;
  if (day) {
    const supabase = await createClient();
    const { data } = await supabase.from("markets").select("timezone").eq("id", marketId).maybeSingle();
    expires = data ? clearanceExpiry(day, data.timezone) : null;
    if (!expires) fail(page, "Enter a valid expiration date.");
  }
  await run(page, "record_market_clearance", {
    target_market: marketId,
    legal: text(formData, "legal"),
    insurance: text(formData, "insurance"),
    legal_ref: text(formData, "legalRef"),
    insurance_ref: text(formData, "insuranceRef"),
    expires,
    review_notes: text(formData, "notes"),
  });
}

export async function revokeMarketClearance(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  await run(page, "revoke_market_clearance", { target_market: marketId, reason: text(formData, "reason") });
}

export async function endLegacyTransition(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  if (!checked(formData, "confirm")) fail(page, "Confirm that this market should follow the clearance rules from now on.");
  await run(page, "end_legacy_market_transition", { target_market: marketId, reason: text(formData, "reason") });
}

export async function addMarketZip(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  await run(page, "add_market_zip", {
    target_market: marketId,
    zip_value: text(formData, "zip"),
    city_name: text(formData, "city"),
    latitude: coordinate(text(formData, "latitude")),
    longitude: coordinate(text(formData, "longitude")),
  });
}

export async function saveMarketRequirement(formData: FormData) {
  const { page, marketId } = await marketPage(formData);
  const title = text(formData, "title");
  await run(page, "set_market_requirement", {
    target_market: marketId,
    credential: text(formData, "requirement") || requirementKey(title),
    title,
    is_required: checked(formData, "required"),
    has_expiration: checked(formData, "hasExpiration"),
  });
}

export async function reviewDriverMarket(formData: FormData) {
  const { page, marketId, driverId } = await driverPage(formData);
  if (text(formData, "decision") === "approved") {
    const stages = await launchStages(marketId);
    if (stages && !stageAuthorized(stages, "driver_approval")) fail(page, stageBlockedMessage.driver_approval);
  }
  await run(page, "review_driver_market", {
    target_driver: driverId,
    target_market: marketId,
    decision: text(formData, "decision"),
    note: text(formData, "note"),
  });
}

export async function reviewMarketCredential(formData: FormData) {
  const { page, marketId, driverId } = await driverPage(formData);
  await run(page, "review_driver_market_credential", {
    target_driver: driverId,
    target_market: marketId,
    credential: text(formData, "requirement"),
    decision: text(formData, "decision"),
    expires: text(formData, "expires") || null,
    review_notes: text(formData, "notes"),
    other_document_ref: text(formData, "documentRef") || null,
    state_issued: text(formData, "issued") || null,
    commercial_delivery: checked(formData, "commercial"),
    market_area: checked(formData, "area"),
  });
}
