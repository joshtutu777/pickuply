import assert from "node:assert/strict";
import test from "node:test";
import { nextDeliveryStatus } from "./center";
import { twilioSignature, twilioSignatureValid } from "./signature";
import { trustedTwilioWebhookUrl } from "./webhook";

const PUBLIC_STATUS = "https://pickuplyapp.com/api/twilio/status";
const PUBLIC_SMS = "https://pickuplyapp.com/api/twilio/sms";
const INTERNAL_STATUS = "https://localhost:8080/api/twilio/status";

test("Twilio signatures are checked against the trusted public webhook URL", () => {
  const previous = process.env.NEXT_PUBLIC_SITE_URL;
  delete process.env.NEXT_PUBLIC_SITE_URL;
  try {
    assert.equal(trustedTwilioWebhookUrl("/api/twilio/status"), PUBLIC_STATUS);
    assert.equal(trustedTwilioWebhookUrl("/api/twilio/sms"), PUBLIC_SMS);
    assert.equal(trustedTwilioWebhookUrl("/api/health"), null);
  } finally {
    if (previous == null) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previous;
  }
});

test("a DigitalOcean internal request URL does not validate a Twilio signature", () => {
  const params = new URLSearchParams({
    MessageSid: "SMffffffffffffffffffffffffffffffff",
    MessageStatus: "delivered",
  });
  const publicSignature = twilioSignature(PUBLIC_STATUS, params, "test-token");
  const internalSignature = twilioSignature(INTERNAL_STATUS, params, "test-token");
  assert.equal(twilioSignatureValid(PUBLIC_STATUS, params, "test-token", publicSignature), true);
  assert.equal(twilioSignatureValid(PUBLIC_STATUS, params, "test-token", internalSignature), false);
  assert.equal(twilioSignatureValid(INTERNAL_STATUS, params, "test-token", publicSignature), false);
});

test("unsigned, invalid, and spoofed webhook signatures are rejected", () => {
  const params = new URLSearchParams({ Body: "STOP", From: "+14045550100" });
  const signature = twilioSignature(PUBLIC_SMS, params, "test-token");
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", ""), false);
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", "AAAAAAAAAAAAAAAAAAAAAAAAAAA="), false);
  const spoofed = twilioSignature("https://evil.example/api/twilio/sms", params, "test-token");
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", spoofed), false);
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", signature), true);
});

test("local development can sign against the configured public site URL", () => {
  const previous = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = "http://127.0.0.1:3000";
  try {
    assert.equal(trustedTwilioWebhookUrl("/api/twilio/sms"), "http://127.0.0.1:3000/api/twilio/sms");
  } finally {
    if (previous == null) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previous;
  }
});

test("later delivery callbacks do not rewrite a final status", () => {
  assert.equal(nextDeliveryStatus("delivered", "sent"), "delivered");
  assert.equal(nextDeliveryStatus("failed", "delivered"), "failed");
  assert.equal(nextDeliveryStatus("accepted", "delivered"), "delivered");
  assert.equal(nextDeliveryStatus("sent", "accepted"), "sent");
});
