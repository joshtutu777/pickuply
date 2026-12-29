import assert from "node:assert/strict";
import test from "node:test";
import { inboundKeyword, inboundReply, inboundSaveResponse } from "./center";
import { parseInboundSmsPayload } from "./inbound";

const sid = "SMffffffffffffffffffffffffffffffff";

function keywordFor(body: string, extra: Record<string, string> = {}) {
  const parsed = parseInboundSmsPayload(new URLSearchParams({ From: "+14045550100", MessageSid: sid, Body: body, ...extra }));
  assert.ok(parsed.ok);
  return parsed.keyword;
}

test("each opt-out keyword counts as the whole message", () => {
  for (const word of ["stop", "quit", "end", "revoke", "opt out", "cancel", "unsubscribe", "stopall"]) {
    for (const body of [word, word.toUpperCase(), `  ${word}  `, `${word}.`, `${word}!!!`, `"${word}"`, `\n${word}\t`, `(${word})`]) {
      assert.equal(inboundKeyword(body), "stop", body);
    }
  }
  for (const body of ["Opt-out", "OPT   OUT", "optout", "Opt Out.", "stop all"]) assert.equal(inboundKeyword(body), "stop", body);
});

test("natural-language opt-out requests are honored", () => {
  for (const body of [
    "please stop texting me",
    "Please stop texting me!",
    "stop texting",
    "quit texting me",
    "can you stop messaging me?",
    "stop sending me these texts",
    "Stop sending messages",
    "remove me",
    "Remove me please",
    "please remove me from your list",
    "remove my number",
    "don't text me",
    "Don’t text me again",
    "do not contact me",
    "never text this number again",
    "take me off your list",
    "take me off of this list",
    "unsubscribe me",
    "I want to unsubscribe",
    "how do I unsubscribe?",
    "I would like to opt out",
    "opt me out",
    "I revoke my consent",
    "no more texts",
    "I don't want these messages anymore",
    "I no longer wish to receive text messages",
    "turn off text alerts",
    "cancel my text messages",
    "please stop",
    "STOP STOP STOP",
    "wrong number",
    "leave me alone",
    "Who is this? Stop texting me.",
  ]) {
    assert.equal(inboundKeyword(body), "stop", body);
  }
});

test("ordinary conversation is not an opt-out", () => {
  for (const body of [
    "cancel my pickup?",
    "end of the driveway",
    "It's at the end of the driveway",
    "please cancel",
    "I need to cancel",
    "Can the driver stop by at 3?",
    "stop at the gate",
    "bus stop",
    "I quit my job so I'm moving",
    "nonstop",
    "remove me from this job",
    "Can you remove the couch?",
    "take me off the 3pm pickup",
    "don't stop texting me",
    "I don't want to unsubscribe",
    "don't text me until after 5",
    "The driver stopped texting me",
    "did the driver stop texting me?",
    "I'll stop texting",
    "can I opt out of the disposal fee?",
    "I gave you the wrong number for the gate",
    "Text me when you arrive",
    "no more boxes",
    "send me a message",
    "stop texting the driver",
    "Is this the end?",
    "👍",
  ]) {
    assert.equal(inboundKeyword(body), "message", body);
  }
});

test("start and help keep their exact matching", () => {
  assert.equal(inboundKeyword("START"), "start");
  assert.equal(inboundKeyword("unstop"), "start");
  assert.equal(inboundKeyword("YES"), "start");
  assert.equal(inboundKeyword("HELP"), "help");
  assert.equal(inboundKeyword("yes please start"), "message");
});

test("Twilio's OptOutType is followed", () => {
  assert.equal(keywordFor("ARRET", { OptOutType: "STOP" }), "stop");
  assert.equal(keywordFor("COMMENCER", { OptOutType: "START" }), "start");
  assert.equal(keywordFor("AIDE", { OptOutType: "HELP" }), "help");
  assert.equal(keywordFor("STOP", { OptOutType: "STOP" }), "stop");
  assert.equal(keywordFor("please stop texting me", { OptOutType: "HELP" }), "stop");
  assert.equal(keywordFor("Hello", { OptOutType: "OTHER" }), "message");
  assert.equal(keywordFor("STOP", { OptOutType: "" }), "stop");
});

test("a new kind of opt-out gets the one existing confirmation", () => {
  const keyword = keywordFor("take me off your list");
  assert.deepEqual(inboundSaveResponse({ keyword, saveFailed: false, duplicate: false }), { status: 200, message: inboundReply("stop") });
  assert.deepEqual(inboundSaveResponse({ keyword, saveFailed: false, duplicate: true }), { status: 200, message: null });
  assert.deepEqual(inboundSaveResponse({ keyword, saveFailed: true, duplicate: false }), { status: 500, message: null });
});

test("malformed input is still refused when it asks to opt out", () => {
  assert.equal(parseInboundSmsPayload(new URLSearchParams({ From: "nope", MessageSid: sid, Body: "revoke", OptOutType: "STOP" })).ok, false);
  assert.equal(keywordFor("", { NumMedia: "1" }), "message");
});
