import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { listingDescription, redactListingText } from "./listing-text";

const sofa = "Bonus sofa 4-seater with small  ottoman";

test("an existing item description stays readable", () => {
  assert.equal(redactListingText(sofa), "Bonus sofa 4-seater with small ottoman");
  assert.equal(listingDescription(sofa), "Bonus sofa 4-seater with small ottoman");
  assert.equal(listingDescription("   "), "No item description");
  assert.equal(listingDescription(null), "No item description");
});

test("cities, ZIP codes, sizes, and quantities stay in the description", () => {
  const text = "Sofa from Marietta, 30008 to College Park, 30349. 4-seater, 2 pieces, large.";
  assert.equal(redactListingText(text), text);
});

test("phone numbers, email, street addresses, gate codes, and unit numbers are removed", () => {
  const text =
    "Bonus sofa 4-seater. Call 404-555-0199 or (770) 555-0100 or text 4045550199. Write pat@example.com. " +
    "Meet at 100 Market Street, apt 4B, gate code 1234. Area Marietta, 30008. Call me at 555-0100.";
  const cleaned = redactListingText(text);
  assert.equal(cleaned?.includes("404"), false);
  assert.equal(cleaned?.includes("770"), false);
  assert.equal(cleaned?.includes("555"), false);
  assert.equal(cleaned?.includes("@"), false);
  assert.equal(cleaned?.includes("Market"), false);
  assert.equal(cleaned?.includes("apt"), false);
  assert.equal(cleaned?.includes("1234"), false);
  assert.equal(cleaned?.includes("Marietta, 30008"), true);
  assert.equal(cleaned?.includes("4-seater"), true);
  assert.equal(cleaned?.includes("[private details removed]"), true);
  assert.equal(redactListingText(cleaned), cleaned);
});

test("the driver feeds return sanitized item text and no private contact fields", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0161_driver_listing_text.sql", import.meta.url), "utf8");
  assert.equal(sql.includes("public.redact_listing_text(j.description)"), true);
  assert.equal(sql.includes("public.redact_listing_text(j.notes)"), true);
  assert.equal(sql.includes("public.redact_listing_text(j.junk_materials)"), true);
  assert.equal(sql.includes("public.listing_special_items(j.junk_special_items)"), true);
  for (const forbidden of ["customer_phone", "customer_email", "customer_name", "access_notes", "pickup_address", "job_private", "listing_url", "store_order_number"]) {
    assert.equal(sql.includes(forbidden), false, forbidden);
  }
  assert.equal(sql.includes("drop function if exists public.driver_browse_jobs() cascade"), true);
  assert.equal(sql.includes("public.driver_home_miles(uid, j.pickup_area)"), true);
});

test("a junk description and a blank description both have a safe result", () => {
  assert.equal(redactListingText("Old mattress and a broken dresser"), "Old mattress and a broken dresser");
  const phoneOnly = redactListingText("call me at 404-555-0199");
  assert.equal(phoneOnly?.includes("404"), false);
  assert.equal(phoneOnly?.includes("[private details removed]"), true);
  assert.equal(listingDescription(""), "No item description");
});
