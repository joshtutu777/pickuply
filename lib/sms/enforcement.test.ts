// Every provider call here is a fake. Nothing leaves this process.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { channelPlan } from "@/lib/notifications/channels";
import { deliverPlans, planLifecycle, runTransactionalPass, type BookingNotice, type PlannedSms, type TransactionalIo, type TransactionalSettings } from "@/lib/notifications/transactional";
import { inboundKeyword, runSmsDispatch, type DispatchCampaign, type DispatchRecipient } from "./center";
import { smsGateway } from "./gateway";
import { inboundConsent } from "./inbound";
import { failureLabel, optOutsByThread, optOutSourceLabel } from "./opt-out-status";
import { openOptOuts, readTwilioHistory, storedEvents, twilioEvents } from "./reconcile";

const alice = "+14045550101";
const bob = "+12145550102";
const sender = "+14045550100";
const keys = { sid: "ACtest", token: "test-token", from: sender };

function fake() {
  const state = { blocked: new Set<string>(), posted: [] as string[], recorded: [] as string[], down: false, reply: null as null | { status: number; code: number } };
  const gateway = smsGateway({
    credentials: () => keys,
    async blocked(to) {
      if (state.down) throw new Error("down");
      return state.blocked.has(to);
    },
    async recordBlock(to) {
      state.recorded.push(to);
      state.blocked.add(to);
    },
    async post(_url, init) {
      state.posted.push((init.body as URLSearchParams).get("To") ?? "");
      if (state.reply) return Response.json({ code: state.reply.code }, { status: state.reply.status });
      return Response.json({ sid: "SM1" }, { status: 201 });
    },
  });
  return { state, gateway };
}

const settings: TransactionalSettings = {
  enabledAt: "2026-11-26T18:00:00.000Z", audience: "eligible", adminPhone: null, platformSms: true,
  platformBps: 1500, site: "https://pickuplyapp.com", pilotOnly: false, pilotProfileIds: [],
};
const plan = (key: string, phone: string, extra: Partial<PlannedSms> = {}): PlannedSms => ({
  dedupeKey: key, sourceId: null, profileId: key, jobId: "job", kind: "delivered", body: "Pickuply: update", phone, status: "queued", reason: null, ...extra,
});

function queue(gateway: ReturnType<typeof smsGateway>, plans: PlannedSms[]) {
  const marks: string[] = [];
  const emails: string[] = [];
  const io: TransactionalIo = {
    settings: async () => settings,
    notices: async () => [],
    timers: async () => [],
    pending: async () => plans,
    claim: async () => true,
    checked: async () => undefined,
    async send(to, body) {
      const result = await gateway.sendTransactional(to, body);
      return { ok: result.ok, sid: result.sid, error: result.errorCode, outcome: result.outcome };
    },
    async mark(key, status, _sid, error) { marks.push(`${key}:${status}${error ? `:${error}` : ""}`); },
    async sendEmail(item) { emails.push(item.email ?? ""); return true; },
  };
  return { io, marks, emails };
}

test("an opted-out number never reaches Twilio on any sending path", async () => {
  const { state, gateway } = fake();
  state.blocked.add(alice);
  assert.deepEqual(await gateway.send(alice, "Pickuply: hi"), { ok: false, sid: null, errorCode: "opted_out" });
  assert.equal((await gateway.sendTransactional(alice, "Pickuply: hi")).outcome, "rejected");
  assert.deepEqual(state.posted, []);
  assert.equal((await gateway.send(bob, "Pickuply: hi")).ok, true);
  assert.equal((await gateway.sendTransactional(bob, "Pickuply: hi")).outcome, "accepted");
});

test("nothing is sent when opt-out status cannot be checked", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { state, gateway } = fake();
  state.down = true;
  assert.equal((await gateway.send(alice, "x")).errorCode, "opt_out_check_unavailable");
  assert.equal((await gateway.sendTransactional(alice, "x")).outcome, "temporary");
  assert.deepEqual(state.posted, []);
});

test("a Twilio 21610 refusal is recorded and stops later attempts", async () => {
  const { state, gateway } = fake();
  state.reply = { status: 400, code: 21610 };
  assert.equal((await gateway.sendTransactional(alice, "x")).outcome, "rejected");
  assert.equal((await gateway.send(bob, "x")).errorCode, "21610");
  assert.deepEqual(state.recorded, [alice, bob]);
  await gateway.sendTransactional(alice, "x");
  assert.equal(state.posted.length, 2);
});

test("other provider failures keep their earlier handling", async () => {
  const { state, gateway } = fake();
  state.reply = { status: 503, code: 20500 };
  assert.equal((await gateway.sendTransactional(alice, "x")).outcome, "temporary");
  assert.deepEqual(state.recorded, []);
  const broken = smsGateway({ credentials: () => keys, blocked: async () => false, recordBlock: async () => undefined, post: async () => { throw new Error("net"); } });
  assert.equal((await broken.sendTransactional(alice, "x")).outcome, "ambiguous");
});

test("queued, retried, and admin texts are skipped after a later opt-out in any market", async () => {
  const { state, gateway } = fake();
  const { io, marks } = queue(gateway, [plan("georgia", alice, { jobId: "ga" }), plan("dallas", alice, { jobId: "dfw" }), plan("admin", alice, { profileId: null, kind: "admin_new_request" }), plan("other", bob)]);
  io.retries = async () => [plan("retry", alice, { attempt: 2 })];
  state.blocked.add(alice);
  const result = await runTransactionalPass(io, new Date("2026-12-01T18:00:00Z"));
  assert.deepEqual(state.posted, [bob]);
  assert.equal(result.skipped, 4);
  assert.equal(result.failed, 0);
  assert.ok(marks.includes("retry:skipped:opted_out"));
});

test("an opted-out customer still gets the booking update by email, and push is unaffected", async () => {
  const { state, gateway } = fake();
  const notice: BookingNotice = {
    id: "n1", profileId: "p1", jobId: "j1", kind: "cancelled", role: "customer", isTest: false, jobIsTest: false, online: false,
    smsEnabled: false, optedOut: true, hasConsent: false, phone: alice, service: "free_item", city: "Dallas", urgency: "asap",
    priceCents: 4000, earningsCents: 3400, createdAt: "2026-11-26T18:05:00.000Z", checkedAt: null, email: "c@example.com", emailEnabled: true,
  };
  const { io, emails } = queue(gateway, []);
  await deliverPlans(io, planLifecycle(notice, settings));
  assert.deepEqual(emails, ["c@example.com"]);
  assert.deepEqual(state.posted, []);
  const channels = channelPlan({
    platformSms: true, pushEnabled: true, emailEnabled: true, smsEnabled: false, hasSubscription: true, hasEmail: true, hasPhone: true,
    hasPushKey: true, hasEmailKey: true, hasSmsKey: true, hasConsent: false, pushSent: false, emailSent: false, smsSent: false,
  });
  assert.deepEqual([channels.push, channels.email, channels.sms], ["send", "send", "skip"]);
});

async function campaign(gateway: ReturnType<typeof smsGateway>, purpose: DispatchCampaign["purpose"], people: Partial<DispatchRecipient>[]) {
  const marks: string[] = [];
  let counts = { sent: 0, failed: 0, skipped: 0 };
  let claimed = false;
  await runSmsDispatch({
    claim: async () => (claimed ? null : ((claimed = true), { id: "c", purpose, audience: { kind: "customers" }, body: "Pickuply: news", laneTest: false })),
    defer: async () => undefined,
    recipients: async () => people.map((person) => ({ phone: alice, profileId: "p", optedOut: false, isTest: false, laneTest: false, promotional: true, smsEnabled: true, suspended: false, role: "customer", driverEligible: false, online: false, ...person })),
    reserve: async (_c, phone) => phone,
    mark: async (id, status, _sid, failure) => { marks.push(`${id}:${status}:${failure ?? ""}`); },
    finish: async (_id, result) => { counts = result; },
    send: (to, body) => gateway.send(to, body),
  }, new Date("2026-12-01T18:00:00Z"));
  return { marks, counts };
}

test("marketing and operational campaigns skip someone who opts out mid-send", async () => {
  for (const purpose of ["promotional", "operational"] as const) {
    const { state, gateway } = fake();
    state.blocked.add(alice);
    const { marks, counts } = await campaign(gateway, purpose, [{ phone: alice }, { phone: bob }]);
    assert.deepEqual(state.posted, [bob]);
    assert.deepEqual(counts, { sent: 1, failed: 0, skipped: 1 });
    assert.equal(marks[0], `${alice}:skipped:opted_out`);
  }
});

test("restored eligibility alone does not allow marketing", async () => {
  const { state, gateway } = fake();
  await campaign(gateway, "promotional", [{ promotional: false }]);
  assert.deepEqual(state.posted, []);
});

test("only recognized opt-in replies restore eligibility", () => {
  for (const word of ["START", "unstop", " Start "]) assert.equal(inboundKeyword(word), "start");
  for (const word of ["ok", "hello", "start my pickup", "maybe", "thanks"]) assert.equal(inboundKeyword(word), "message");
  assert.equal(inboundConsent("anything", "START"), "start");
  assert.equal(inboundConsent("STOP", "START"), "stop");
});

test("reconciliation keeps each number's latest opt-out for Pickuply's senders only", () => {
  const at = (day: number) => `Tue, ${String(day).padStart(2, "0")} Dec 2026 12:00:00 +0000`;
  const events = twilioEvents([
    { sid: "1", direction: "inbound", from: alice, to: sender, body: "please stop texting me", date_created: at(1) },
    { sid: "2", direction: "inbound", from: bob, to: sender, body: "STOP", date_created: at(1) },
    { sid: "3", direction: "inbound", from: bob, to: sender, body: "START", date_created: at(2) },
    { sid: "4", direction: "outbound-api", from: sender, to: "+14045550103", error_code: 21610, date_created: at(3) },
    { sid: "5", direction: "inbound", from: "+14045550104", to: "+19995550100", body: "STOP", date_created: at(3) },
    { sid: "6", direction: "outbound-api", from: sender, to: "+14045550105", error_code: 30003, date_created: at(3) },
  ], new Set([sender]));
  const stored = storedEvents([
    { phone: bob, at: "2026-12-02T12:00:05Z", sid: "2", body: "STOP" },
    { phone: "+14045550106", at: "2026-12-04T00:00:00Z", sid: "7", body: "I want to unsubscribe" },
  ]);
  assert.deepEqual(openOptOuts([...events, ...stored]).map((item) => item.sid), ["1", "4", "7"]);
});

test("reading Twilio history uses GET only and follows the messaging service", async () => {
  const service = `MG${"a".repeat(32)}`;
  const methods = new Set<string>();
  const history = await readTwilioHistory(keys, async (url, init) => {
    methods.add(init.method ?? "");
    if (url.includes("messaging.twilio.com")) return Response.json({ phone_numbers: [{ phone_number: sender }, { phone_number: bob }] });
    if (url.includes("Page=1")) return Response.json({ messages: [{ sid: "b" }], next_page_uri: null });
    return Response.json({ messages: [{ sid: "a", messaging_service_sid: service }], next_page_uri: "/2010-04-01/Accounts/ACtest/Messages.json?Page=1" });
  });
  assert.deepEqual([...methods], ["GET"]);
  assert.deepEqual([...history.senders], [sender, bob]);
  assert.equal(history.messages.length, 8);
  await assert.rejects(readTwilioHistory(keys, async () => new Response("", { status: 401 })));
  await assert.rejects(readTwilioHistory(keys, async () => Response.json({ messages: [], next_page_uri: "@evil.example/" })));
});

test("inbox wording", () => {
  assert.equal(optOutsByThread(null).size, 0);
  assert.ok(optOutsByThread([{ thread_id: "t", opted_out_at: "x", source: "inbound" }]).has("t"));
  assert.match(optOutSourceLabel("twilio_block"), /Twilio/);
  assert.match(failureLabel("opted_out"), /opted out/);
  assert.equal(failureLabel("30003"), "30003");
});

test("no other code sends texts or restores consent around these checks", () => {
  const files = ["app", "lib", "components"].flatMap((dir) =>
    (readdirSync(dir, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file)).map((file) => join(dir, file).replaceAll("\\", "/")));
  const using = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(file, "utf8"))).sort();
  assert.deepEqual(using(/api\.twilio\.com/), ["lib/sms/gateway.ts", "lib/sms/reconcile.ts"]);
  assert.deepEqual(using(/smsGateway\(/), ["lib/sms.ts", "lib/sms/gateway.ts"]);
  assert.deepEqual(using(/record_sms_opt_in|record_sms_resubscribe/), []);
  assert.doesNotMatch(readFileSync("lib/sms/reconcile.ts", "utf8"), /"POST"/);
});
