import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUsPhone } from "../phone";
import { inboundKeyword, inboundSaveResponse } from "./center";
import { mediaOnlyBody, parseInboundSmsPayload, parseNumMedia } from "./inbound";
import { twilioSignature, twilioSignatureValid } from "./signature";

const PUBLIC_SMS = "https://pickuplyapp.com/api/twilio/sms";
const validSid = "SMffffffffffffffffffffffffffffffff";
const validMmsSid = "MMffffffffffffffffffffffffffffffff";
const validPhone = "+14045550100";

function payload(fields: Record<string, string>) {
  return new URLSearchParams(fields);
}

test("inbound phone validation matches Pickuply US normalization", () => {
  assert.equal(normalizeUsPhone("+1 404 555 0100"), validPhone);
  assert.equal(normalizeUsPhone("4045550100"), validPhone);
  const parsed = parseInboundSmsPayload(
    payload({ From: "+1 404 555 0100", MessageSid: validSid, Body: "Hello" }),
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.phone, validPhone);
  assert.equal(parseInboundSmsPayload(payload({ From: "+44 20 7946 0958", MessageSid: validSid, Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: "555-0100", MessageSid: validSid, Body: "Hello" })).ok, false);
});

test("MessageSid validation follows the Twilio SM and MM format", () => {
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: "Hello" })).ok, true);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validMmsSid, Body: "Hello" })).ok, true);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: "ACffffffffffffffffffffffffffffffff", Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: "SMfffffffffffffffffffffffffffffff", Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: "SMzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", Body: "Hello" })).ok, false);
});

test("NumMedia must be a nonnegative integer when Twilio sends it", () => {
  assert.equal(parseNumMedia(null), 0);
  assert.equal(parseNumMedia(""), 0);
  assert.equal(parseNumMedia("0"), 0);
  assert.equal(parseNumMedia("1"), 1);
  assert.equal(parseNumMedia("10"), 10);
  assert.equal(parseNumMedia("-1"), null);
  assert.equal(parseNumMedia("1.5"), null);
  assert.equal(parseNumMedia("abc"), null);
  assert.equal(
    parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: "Hello", NumMedia: "-1" })).ok,
    false,
  );
  assert.equal(
    parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validMmsSid, Body: "", NumMedia: "1.0" })).ok,
    false,
  );
});

test("malformed signed inbound payloads are rejected", () => {
  assert.equal(parseInboundSmsPayload(payload({ MessageSid: validSid, Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: "", MessageSid: validSid, Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: "not-a-phone", MessageSid: validSid, Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: "short", Body: "Hello" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: "" })).ok, false);
  assert.equal(parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: "   " })).ok, false);
});

test("a valid inbound text is accepted", () => {
  const parsed = parseInboundSmsPayload(
    payload({ From: validPhone, MessageSid: validSid, Body: "Can you pick this up today?" }),
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.phone, validPhone);
  assert.equal(parsed.sid, validSid);
  assert.equal(parsed.body, "Can you pick this up today?");
  assert.equal(parsed.keyword, "message");
  assert.equal(parsed.mediaOnly, false);
  assert.deepEqual(inboundSaveResponse({ keyword: parsed.keyword, saveFailed: false, duplicate: false }), {
    status: 200,
    message: null,
  });
});

test("a media-only MMS with an empty Body is accepted without claiming the file was stored", () => {
  const parsed = parseInboundSmsPayload(
    payload({
      From: validPhone,
      MessageSid: validMmsSid,
      Body: "",
      NumMedia: "1",
      MediaUrl0: "https://api.twilio.com/2010-04-01/Accounts/ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/Messages/MMffffffffffffffffffffffffffffffff/Media/MExxxx",
    }),
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.mediaOnly, true);
  assert.equal(parsed.body, mediaOnlyBody);
  assert.match(parsed.body, /not stored/i);
  assert.equal(parsed.keyword, "message");
  assert.equal(parsed.sid, validMmsSid);
});

test("an empty Body without media is still rejected", () => {
  assert.equal(
    parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: "", NumMedia: "0" })).ok,
    false,
  );
});

test("consent keywords keep their existing meaning", () => {
  for (const [body, keyword] of [
    ["STOP", "stop"],
    ["START", "start"],
    ["UNSTOP", "start"],
    ["HELP", "help"],
  ] as const) {
    const parsed = parseInboundSmsPayload(payload({ From: validPhone, MessageSid: validSid, Body: body }));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.keyword, keyword);
    assert.equal(inboundKeyword(body), keyword);
    const decision = inboundSaveResponse({ keyword, saveFailed: false, duplicate: false });
    assert.equal(decision.status, 200);
    assert.ok(decision.message);
  }
});

test("a duplicate inbound save stays successful and silent", () => {
  assert.deepEqual(inboundSaveResponse({ keyword: "message", saveFailed: false, duplicate: true }), {
    status: 200,
    message: null,
  });
  assert.equal(inboundSaveResponse({ keyword: "stop", saveFailed: false, duplicate: true }).message, null);
});

test("signature validation still uses the public webhook URL", () => {
  const params = payload({ From: validPhone, MessageSid: validSid, Body: "Hello" });
  const signature = twilioSignature(PUBLIC_SMS, params, "test-token");
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", signature), true);
  assert.equal(twilioSignatureValid(PUBLIC_SMS, params, "test-token", ""), false);
});
