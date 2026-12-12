import assert from "node:assert/strict";
import test from "node:test";
import {
  parseSupportRequest,
  supportCasePath,
  supportEmailDeliveryLabel,
  supportTextStatusForMessage,
  supportThread,
  supportTopicLabel,
} from "./ticket";

const valid = {
  firstName: "Robin",
  lastName: "",
  email: "robin@example.com",
  topic: "payments",
  message: "The card hold is still showing.",
  jobReference: "",
  honeypot: "",
};

test("a support message needs a name, email, topic, and message", () => {
  assert.equal(parseSupportRequest({ ...valid, firstName: " " }).ok, false);
  assert.equal(parseSupportRequest({ ...valid, email: "not-an-email" }).ok, false);
  assert.equal(parseSupportRequest({ ...valid, topic: "secret" }).ok, false);
  assert.equal(parseSupportRequest(valid).ok, true);
});

test("a filled honeypot is rejected", () => {
  assert.equal(parseSupportRequest({ ...valid, honeypot: "http://spam" }).ok, false);
});

test("topic labels stay plain", () => {
  assert.equal(supportTopicLabel("pickup-delivery"), "Pickup or delivery");
});

test("a public support card opens that case", () => {
  assert.equal(supportCasePath("11111111-1111-4111-8111-111111111111"), "/admin/support/11111111-1111-4111-8111-111111111111");
});

test("the opening request is the conversation when no messages were stored", () => {
  const opening = { id: "opening", kind: "customer", body: "Need help with a pickup.", created_at: "2026-12-03T18:03:21.287Z" };
  assert.deepEqual(supportThread(opening, []), [opening]);
  assert.deepEqual(supportThread(opening, null), [opening]);
  const saved = [{ id: "message-1", kind: "customer", body: "Need help with a pickup.", created_at: opening.created_at }];
  assert.deepEqual(supportThread(opening, saved), saved);
});

test("reply delivery uses the text status and the email record", () => {
  assert.equal(
    supportTextStatusForMessage("message-1", [{ dedupeKey: "support:admin:ticket-1:message-1", status: "delivered" }]),
    "Text delivered",
  );
  assert.equal(supportTextStatusForMessage("message-2", [{ dedupeKey: "support:admin:ticket-1:message-1", status: "delivered" }]), null);
  assert.equal(supportEmailDeliveryLabel("support_email_sent"), "Email sent");
  assert.equal(supportEmailDeliveryLabel("support_email_not_sent"), "Email was not sent");
  assert.equal(supportEmailDeliveryLabel(null), null);
});
