import "server-only";

import { embeddedTimeZone } from "@/lib/time/zone";

import { after } from "next/server";
import { publicSiteUrl } from "@/lib/blog/site";
import { cityFromArea } from "@/lib/jobs/next-action";
import { sendEmail } from "@/lib/email";
import { optedOutProfiles, sendTransactionalSms } from "@/lib/sms";
import { createServiceClient } from "@/lib/supabase/service";
import {
  alertDispatchBlock,
  messageConversationReason,
  offerStateFor,
  reminderDispatchBlock,
  unreadEpisode,
  type MessageOffer,
} from "@/lib/notifications/message-sms";
import {
  planDeliveryReminders,
  planLowerOffer,
  planOfferReminders,
  planPickupReminders,
  planScheduledAck,
  planSupportCase,
  planUnreadReminder,
  type LowerOffer,
  type SupportParty,
} from "@/lib/notifications/reminders";
import {
  deliverPlans,
  followupWindow,
  followupWindowStart,
  knownDriverEarnings,
  planAckReminder,
  planAdminAck,
  planFollowup,
  planLifecycle,
  planNoOffer,
  drainShouldContinue,
  drainShouldHandOff,
  runTransactionalPass,
  bulkChainIsActive,
  smsMinuteIsIdle,
  type AudienceMode,
  type BookingNotice,
  type PlannedSms,
  type SmsIdleSignals,
  type TimerJob,
  type TransactionalIo,
  type TransactionalSettings,
} from "@/lib/notifications/transactional";
import { isJobAvailabilityAlert, prelaunchLookup } from "@/lib/notifications/prelaunch";
import { assignedAckDue, pickupReminderDue } from "@/lib/notifications/sms-due";

type ServiceClient = ReturnType<typeof createServiceClient>;

type Person = {
  role: BookingNotice["role"];
  isTest: boolean;
  online: boolean;
  smsEnabled: boolean;
  optedOut: boolean;
  hasConsent: boolean;
  phone: string | null;
  email: string | null;
  emailEnabled: boolean;
};

type JobRow = {
  id: string;
  service: string;
  pickup_area: string | null;
  preferred_date: string | null;
  pricing_method: string;
  offer_cents: number | null;
  price_cents?: number | null;
  payment_due_at?: string | null;
  driver_pay_cents: number | null;
  is_test: boolean;
  status: string;
  customer_id: string;
  assigned_driver_id: string | null;
  customer_confirmed_at: string | null;
  created_at: string;
  markets?: unknown;
};

const audiences = new Set<AudienceMode>(["eligible", "online", "off"]);

function roleOf(value: string | null): BookingNotice["role"] {
  if (value === "customer" || value === "driver" || value === "admin") return value;
  return "other";
}

async function loadPeople(supabase: ServiceClient, ids: string[]): Promise<Map<string, Person>> {
  const unique = [...new Set(ids)];
  const people = new Map<string, Person>();
  if (unique.length === 0) return people;
  const [{ data: profiles }, { data: drivers }, { data: prefs }, { data: consents }, stopped] = await Promise.all([
    supabase.from("profiles").select("id, role, is_test, email").in("id", unique),
    supabase.from("drivers").select("profile_id, is_online").in("profile_id", unique),
    supabase.from("notification_preferences").select("profile_id, sms_enabled, email_enabled").in("profile_id", unique),
    supabase.from("sms_consents").select("profile_id, opted_out_at, consented_at").in("profile_id", unique),
    optedOutProfiles(unique),
  ]);
  const online = new Map((drivers ?? []).map((row) => [row.profile_id as string, Boolean(row.is_online)]));
  const enabled = new Map((prefs ?? []).map((row) => [row.profile_id as string, Boolean(row.sms_enabled)]));
  const emailEnabled = new Map(
    (prefs ?? []).map((row) => [row.profile_id as string, row.email_enabled !== false]),
  );
  const latestConsent = new Map<string, { opted_out_at: string | null; consented_at: string }>();
  for (const row of consents ?? []) {
    const current = latestConsent.get(row.profile_id as string);
    if (!current || String(row.consented_at) > current.consented_at) {
      latestConsent.set(row.profile_id as string, {
        opted_out_at: row.opted_out_at as string | null,
        consented_at: String(row.consented_at),
      });
    }
  }
  const phones = new Map<string, string | null>();
  await Promise.all(
    unique.map(async (id) => {
      const { data } = await supabase.auth.admin.getUserById(id);
      phones.set(id, data.user?.phone ?? null);
    }),
  );
  for (const profile of profiles ?? []) {
    const consent = latestConsent.get(profile.id as string);
    const optedOut = Boolean(consent?.opted_out_at) || stopped.has(profile.id as string);
    people.set(profile.id as string, {
      role: roleOf(profile.role as string | null),
      isTest: Boolean(profile.is_test),
      online: online.get(profile.id as string) ?? false,
      smsEnabled: enabled.get(profile.id as string) ?? false,
      optedOut,
      hasConsent: Boolean(consent) && !optedOut,
      phone: phones.get(profile.id as string) ?? null,
      email: (profile.email as string | null) ?? null,
      emailEnabled: emailEnabled.get(profile.id as string) ?? true,
    });
  }
  return people;
}

async function loadJobs(supabase: ServiceClient, ids: string[]): Promise<Map<string, JobRow>> {
  const unique = [...new Set(ids)];
  const jobs = new Map<string, JobRow>();
  if (unique.length === 0) return jobs;
  const { data } = await supabase
    .from("jobs")
    .select("id, service, pickup_area, preferred_date, pricing_method, offer_cents, price_cents, payment_due_at, driver_pay_cents, is_test, status, customer_id, assigned_driver_id, customer_confirmed_at, created_at, markets(timezone)")
    .in("id", unique);
  for (const row of data ?? []) jobs.set(row.id as string, row as JobRow);
  return jobs;
}

async function marketplaceRemovalIds(supabase: ServiceClient, ids: string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const { data, error } = await supabase
    .from("job_events")
    .select("job_id")
    .in("job_id", unique)
    .eq("type", "removed_from_marketplace");
  if (error) return new Set();
  return new Set((data ?? []).map((row) => row.job_id as string));
}

function asNotice(person: Person, profileId: string, jobId: string | null, service: string, city: string | null, timeZone?: string): BookingNotice {
  return {
    timeZone,
    id: profileId,
    profileId,
    jobId,
    kind: "reminder",
    role: person.role === "other" ? "customer" : person.role,
    isTest: person.isTest,
    jobIsTest: false,
    online: person.online,
    smsEnabled: person.smsEnabled,
    optedOut: person.optedOut,
    hasConsent: person.hasConsent,
    phone: person.phone,
    service,
    city,
    urgency: "",
    priceCents: null,
    earningsCents: null,
    createdAt: new Date(0).toISOString(),
    checkedAt: null,
  };
}

function deliveryWindowPassed(preferred: string | null, pickupEnd: string | null, quoteExpires: string | null, now: Date, timeZone: string): boolean {
  if (pickupEnd && new Date(pickupEnd).getTime() <= now.getTime()) return true;
  if (quoteExpires && new Date(quoteExpires).getTime() <= now.getTime()) return true;
  if (preferred && /^\d{4}-\d{2}-\d{2}$/.test(preferred)) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
    return preferred < today;
  }
  return false;
}

async function loadReminderPlans(supabase: ServiceClient, settings: TransactionalSettings, now: Date): Promise<PlannedSms[]> {
  const probe = await supabase.from("platform_settings").select("reminder_schedules_enabled_at").eq("id", 1).maybeSingle();
  const enabledAt = probe.error ? null : ((probe.data?.reminder_schedules_enabled_at as string | null) ?? null);
  const priceProbe = await supabase.from("platform_settings").select("offer_price_alerts_enabled_at").eq("id", 1).maybeSingle();
  const priceAlertsAt = priceProbe.error ? null : ((priceProbe.data?.offer_price_alerts_enabled_at as string | null) ?? null);
  if (!enabledAt) return [];
  const plans: PlannedSms[] = [];
  const open = await supabase
    .from("jobs")
    .select("id, status, is_test, preferred_date, scheduled_pickup_end, quote_expires_at, offer_reminders_paused_at, customer_id, service, pickup_area, markets(timezone)")
    .eq("status", "open")
    .eq("is_test", false)
    .limit(40);
  if (!open.error) {
    const jobs = open.data ?? [];
    const ids = jobs.map((row) => row.id as string);
    const offers = ids.length
      ? await supabase.from("job_offers").select("id, job_id, created_at, status, expires_at, unavailable_at, needs_reconfirmation, customer_total_cents").in("job_id", ids)
      : { data: [] };
    const sent = ids.length
      ? await supabase.from("transactional_sms").select("job_id, dedupe_key, created_at").in("job_id", ids).in("kind", ["offer_reminder", "offer_lower"])
      : { data: [] };
    const people = await loadPeople(supabase, jobs.map((row) => row.customer_id as string));
    const firstOffer = new Map<string, string>();
    const counts = new Map<string, number>();
    const lowest = new Map<string, number>();
    const priced = new Map<string, LowerOffer[]>();
    for (const offer of offers.data ?? []) {
      const expired = Boolean(offer.expires_at && String(offer.expires_at) <= now.toISOString());
      const available = offer.status === "active" && !expired && !offer.unavailable_at && offer.needs_reconfirmation !== true;
      const id = offer.job_id as string;
      const created = String(offer.created_at);
      const total = typeof offer.customer_total_cents === "number" ? offer.customer_total_cents : null;
      if (available) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        if (!firstOffer.has(id) || created < (firstOffer.get(id) as string)) firstOffer.set(id, created);
        if (total != null) {
          const current = lowest.get(id);
          if (current == null || total < current) lowest.set(id, total);
        }
      }
      if (total == null) continue;
      const list = priced.get(id) ?? [];
      list.push({ id: offer.id as string, createdAt: created, totalCents: total, available });
      priced.set(id, list);
    }
    for (const row of jobs) {
      const person = people.get(row.customer_id as string);
      if (!person) continue;
      const jobId = row.id as string;
      const reminderRows = (sent.data ?? []).filter((item) => item.job_id === jobId && String(item.dedupe_key).startsWith("offer-reminder:"));
      const lowerRows = (sent.data ?? []).filter((item) => item.job_id === jobId && String(item.dedupe_key).startsWith("offer-lower:"));
      const stages = reminderRows.map((item) => String(item.dedupe_key).split(":").pop() ?? "");
      const timeZone = embeddedTimeZone(row.markets);
      const windowPassed = deliveryWindowPassed(
        row.preferred_date as string | null,
        row.scheduled_pickup_end as string | null,
        row.quote_expires_at as string | null,
        now,
        timeZone,
      );
      const customer = asNotice(person, row.customer_id as string, jobId, row.service as string, cityFromArea(row.pickup_area as string | null), timeZone);
      plans.push(
        ...planOfferReminders(
          {
            jobId,
            status: row.status as string,
            paused: Boolean(row.offer_reminders_paused_at),
            windowPassed,
            activeOfferCount: counts.get(jobId) ?? 0,
            lowestCents: lowest.get(jobId) ?? null,
            firstOfferAt: firstOffer.get(jobId) ?? null,
            enabledAt,
            sentStages: stages,
            customer,
          },
          settings,
          now,
        ),
        ...planLowerOffer({
          jobId,
          status: row.status as string,
          paused: Boolean(row.offer_reminders_paused_at),
          windowPassed,
          enabledAt: priceAlertsAt,
          offers: priced.get(jobId) ?? [],
          sentIds: lowerRows.map((item) => String(item.dedupe_key).split(":").pop() ?? ""),
          lastSentAt: lowerRows.reduce<string | null>((latest, item) => {
            const at = String(item.created_at ?? "");
            return !latest || at > latest ? at : latest;
          }, null),
          activeCount: counts.get(jobId) ?? 0,
          customer,
          settings,
          now,
        }),
      );
    }
  }

  const assigned = await supabase
    .from("jobs")
    .select("id, service, pickup_area, preferred_date, is_test, status, assigned_driver_id, scheduled_pickup_start, created_at, offer_cents")
    .eq("status", "assigned")
    .eq("is_test", false)
    .neq("preferred_date", "asap")
    .in("payment_status", ["authorized", "paid"])
    .limit(20);
  if (!assigned.error && (assigned.data ?? []).length > 0) {
    const rows = assigned.data ?? [];
    const ids = rows.map((row) => row.id as string);
    const events = await supabase.from("job_events").select("job_id, type, created_at").in("job_id", ids).in("type", ["payment_authorized", "driver_acknowledged"]);
    const state = new Map<string, { authorizedAt: string | null; acknowledged: boolean }>();
    for (const event of events.data ?? []) {
      const current = state.get(event.job_id as string) ?? { authorizedAt: null, acknowledged: false };
      if (event.type === "driver_acknowledged") current.acknowledged = true;
      if (event.type === "payment_authorized" && (!current.authorizedAt || String(event.created_at) > current.authorizedAt)) {
        current.authorizedAt = String(event.created_at);
      }
      state.set(event.job_id as string, current);
    }
    const drivers = await loadPeople(supabase, rows.map((row) => row.assigned_driver_id as string).filter(Boolean));
    for (const row of rows) {
      const event = state.get(row.id as string);
      const person = row.assigned_driver_id ? drivers.get(row.assigned_driver_id as string) : undefined;
      if (!event?.authorizedAt || !person) continue;
      const timer: TimerJob = {
        id: row.id as string,
        isTest: false,
        status: "assigned",
        urgency: (row.preferred_date as string) ?? "",
        service: row.service as string,
        city: cityFromArea(row.pickup_area as string | null),
        priceCents: row.offer_cents as number | null,
        createdAt: row.created_at as string,
        authorizedAt: event.authorizedAt,
        acknowledged: event.acknowledged,
        offerCount: 1,
        driverId: row.assigned_driver_id as string,
        driver: {
          isTest: person.isTest,
          online: person.online,
          smsEnabled: person.smsEnabled,
          optedOut: person.optedOut,
          hasConsent: person.hasConsent,
          phone: person.phone,
        },
      };
      plans.push(...planScheduledAck(timer, settings, now, enabledAt));
    }
  }

  const pickupHorizon = new Date(now.getTime() + 40 * 60_000).toISOString();
  const pickups = await supabase
    .from("jobs")
    .select("id, service, pickup_area, status, assigned_driver_id, scheduled_pickup_start")
    .in("status", ["assigned", "en_route", "arrived"])
    .eq("is_test", false)
    .is("pickup_confirmed_at", null)
    .in("payment_status", ["authorized", "paid"])
    .gte("scheduled_pickup_start", enabledAt)
    .lte("scheduled_pickup_start", pickupHorizon)
    .limit(20);
  if (!pickups.error && (pickups.data ?? []).length > 0) {
    const rows = pickups.data ?? [];
    const ids = rows.map((row) => row.id as string);
    const texts = await supabase
      .from("transactional_sms")
      .select("job_id, dedupe_key, kind")
      .in("job_id", ids)
      .in("kind", ["pickup_upcoming", "pickup_missed", "pickup_urgent", "admin_pickup_late"]);
    const drivers = await loadPeople(supabase, rows.map((row) => row.assigned_driver_id as string).filter(Boolean));
    for (const row of rows) {
      const person = row.assigned_driver_id ? drivers.get(row.assigned_driver_id as string) : undefined;
      if (!person || !row.scheduled_pickup_start) continue;
      const sent = (texts.data ?? [])
        .filter((item) => item.job_id === row.id)
        .map((item) => (item.kind === "admin_pickup_late" ? "admin" : String(item.dedupe_key).split(":").pop() ?? ""));
      plans.push(
        ...planPickupReminders(
          {
            jobId: row.id as string,
            status: row.status as string,
            isTest: person.isTest,
            pickupAt: row.scheduled_pickup_start as string,
            enabledAt,
            sent,
            driverId: row.assigned_driver_id as string,
            driver: asNotice(person, row.assigned_driver_id as string, row.id as string, row.service as string, cityFromArea(row.pickup_area as string | null)),
            settings,
          },
          now,
        ),
      );
    }
  }

  const marker = await supabase.from("platform_settings").select("message_sms_enabled_at").eq("id", 1).maybeSingle();
  const messageEnabledAt = marker.error ? null : ((marker.data?.message_sms_enabled_at as string | null) ?? null);
  if (messageEnabledAt) {
    const unreadCutoff = new Date(now.getTime() - 30 * 60_000).toISOString();
    const messages = await supabase
      .from("messages")
      .select("id, thread_id, sender_id, created_at")
      .gte("created_at", messageEnabledAt)
      .lte("created_at", unreadCutoff)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(60);
    if (!messages.error && (messages.data ?? []).length > 0) {
      const threadIds = [...new Set((messages.data ?? []).map((row) => row.thread_id as string))];
      const threads = await supabase
        .from("message_threads")
        .select("id, job_id, driver_id, requester_id, archived_at, resolved_at, closes_at, kind")
        .in("id", threadIds);
      const reads = await supabase.from("message_reads").select("thread_id, profile_id, last_read_at").in("thread_id", threadIds);
      const jobIds = [...new Set((threads.data ?? []).map((row) => row.job_id as string).filter(Boolean))];
      const jobs = await loadJobs(supabase, jobIds);
      const offerRows = jobIds.length
        ? await supabase.from("job_offers").select("job_id, driver_id, status, expires_at").in("job_id", jobIds)
        : { data: [] };
      const prior = jobIds.length
        ? await supabase.from("transactional_sms").select("dedupe_key").in("job_id", jobIds).eq("kind", "unread_message")
        : { data: [] };
      const sentKeys = new Set((prior.data ?? []).map((row) => row.dedupe_key as string));
      const people = await loadPeople(
        supabase,
        (threads.data ?? []).flatMap((row) => [row.driver_id as string, row.requester_id as string]).filter(Boolean),
      );
      const knownOffers = new Set(["active", "chosen", "withdrawn", "expired", "declined"]);
      for (const thread of threads.data ?? []) {
        if (!thread.job_id || !thread.driver_id || thread.kind !== "job") continue;
        const job = jobs.get(thread.job_id as string);
        if (!job || job.is_test) continue;
        const driverOffers = (offerRows.data ?? [])
          .filter((offer) => offer.job_id === thread.job_id && offer.driver_id === thread.driver_id && knownOffers.has(String(offer.status)))
          .map((offer) => ({ status: offer.status as MessageOffer["status"], expiresAt: (offer.expires_at as string | null) ?? null }));
        const offer = offerStateFor(driverOffers, now);
        const reason = messageConversationReason({
          kind: String(thread.kind),
          archived: Boolean(thread.archived_at),
          closed: Boolean(thread.resolved_at) || Boolean(thread.closes_at && String(thread.closes_at) <= now.toISOString()),
          jobStatus: job.status,
          assignedDriverId: job.assigned_driver_id,
          threadDriverId: thread.driver_id as string,
          offerState: offer.state,
          offerExpired: offer.expired,
        });
        if (reason) continue;
        const booked = job.assigned_driver_id === thread.driver_id;
        const threadMessages = (messages.data ?? [])
          .filter((row) => row.thread_id === thread.id)
          .map((row) => ({ id: row.id as string, senderId: row.sender_id as string, createdAt: String(row.created_at) }));
        for (const recipientId of [thread.driver_id as string, thread.requester_id as string]) {
          if (!recipientId) continue;
          const person = people.get(recipientId);
          if (!person) continue;
          const read = (reads.data ?? []).find((row) => row.thread_id === thread.id && row.profile_id === recipientId);
          const episode = unreadEpisode(threadMessages, recipientId, (read?.last_read_at as string | null) ?? null);
          if (!episode) continue;
          const planned = planUnreadReminder(
            {
              threadId: thread.id as string,
              jobId: job.id,
              episodeId: episode.id,
              archived: false,
              currentParticipant: true,
              booked,
              enabledAt: messageEnabledAt,
              unreadAt: episode.at,
              sent: sentKeys.has(`unread:${thread.id}:${recipientId}:${episode.id}`),
              recipient: {
                ...asNotice(person, recipientId, job.id, job.service, cityFromArea(job.pickup_area), embeddedTimeZone(job.markets)),
                customerId: thread.requester_id as string,
                jobIsTest: job.is_test,
              },
              settings,
            },
            now,
          );
          if (planned) plans.push(planned);
        }
      }
    }
  }

  const waiting = await supabase
    .from("jobs")
    .select("id, status, delivered_at, customer_confirmed_at, payment_status, customer_id, service, pickup_area, markets(timezone)")
    .eq("status", "delivered")
    .is("customer_confirmed_at", null)
    .eq("is_test", false)
    .gte("delivered_at", enabledAt)
    .limit(20);
  if (!waiting.error && (waiting.data ?? []).length > 0) {
    const rows = waiting.data ?? [];
    const ids = rows.map((row) => row.id as string);
    const [sentRows, disputes, reports, people] = await Promise.all([
      supabase.from("transactional_sms").select("job_id, dedupe_key").in("job_id", ids).eq("kind", "delivery_confirm_reminder"),
      supabase.from("job_disputes").select("job_id, resolved_at").in("job_id", ids),
      supabase.from("job_reports").select("job_id").in("job_id", ids),
      loadPeople(supabase, rows.map((row) => row.customer_id as string)),
    ]);
    const resolved = new Set((disputes.data ?? []).filter((row) => row.resolved_at).map((row) => row.job_id as string));
    const disputed = new Set((disputes.data ?? []).filter((row) => !row.resolved_at).map((row) => row.job_id as string));
    for (const report of reports.data ?? []) {
      if (!resolved.has(report.job_id as string)) disputed.add(report.job_id as string);
    }
    for (const row of rows) {
      const person = people.get(row.customer_id as string);
      if (!person) continue;
      const stages = (sentRows.data ?? [])
        .filter((item) => item.job_id === row.id)
        .map((item) => String(item.dedupe_key).split(":").pop() ?? "");
      plans.push(
        ...planDeliveryReminders(
          {
            jobId: row.id as string,
            status: row.status as string,
            deliveredAt: row.delivered_at as string | null,
            confirmedAt: row.customer_confirmed_at as string | null,
            paymentStatus: row.payment_status as string | null,
            disputed: disputed.has(row.id as string),
            enabledAt,
            sentStages: stages,
            customer: asNotice(person, row.customer_id as string, row.id as string, row.service as string, cityFromArea(row.pickup_area as string | null), embeddedTimeZone(row.markets)),
            settings,
          },
          now,
        ),
      );
    }
  }

  plans.push(...(await loadSupportPlans(supabase, settings, now, enabledAt)));
  return plans;
}

async function loadSupportPlans(supabase: ServiceClient, settings: TransactionalSettings, now: Date, enabledAt: string): Promise<PlannedSms[]> {
  const [help, tickets] = await Promise.all([
    supabase.from("help_requests").select("id, case_number, profile_id, status, created_at").gte("updated_at", enabledAt).neq("status", "resolved").limit(20),
    supabase.from("support_tickets").select("id, reference, first_name, profile_id, status, is_test, created_at").gte("updated_at", enabledAt).not("status", "in", "(resolved,closed)").eq("is_test", false).limit(20),
  ]);
  if (help.error && tickets.error) return [];
  if ((help.data ?? []).length === 0 && (tickets.data ?? []).length === 0) return [];
  const helpIds = (help.data ?? []).map((row) => row.id as string);
  const ticketIds = (tickets.data ?? []).map((row) => row.id as string);
  const profileIds = [
    ...(help.data ?? []).map((row) => row.profile_id as string),
    ...(tickets.data ?? []).map((row) => row.profile_id as string).filter(Boolean),
  ];
  const [helpMessages, ticketMessages, names, prior] = await Promise.all([
    helpIds.length ? supabase.from("help_messages").select("id, request_id, sender_id, created_at").in("request_id", helpIds) : Promise.resolve({ data: [] }),
    ticketIds.length ? supabase.from("support_ticket_messages").select("id, ticket_id, author_id, kind, created_at").in("ticket_id", ticketIds) : Promise.resolve({ data: [] }),
    profileIds.length ? supabase.from("profiles").select("id, full_name, role, is_test").in("id", profileIds) : Promise.resolve({ data: [] }),
    supabase.from("transactional_sms").select("dedupe_key").in("kind", ["support_new", "support_reply", "support_admin_reply", "support_wait"]).gte("created_at", enabledAt).limit(300),
  ]);
  const sentKeys = (prior.data ?? []).map((row) => row.dedupe_key as string);
  const nameOf = new Map((names.data ?? []).map((row) => [row.id as string, String(row.full_name ?? "").split(" ")[0] || "A customer"]));
  const roleOfProfile = new Map((names.data ?? []).map((row) => [row.id as string, row.role as string]));
  const testOf = new Map((names.data ?? []).map((row) => [row.id as string, Boolean(row.is_test)]));
  const ownerIds = [
    ...(help.data ?? []).map((row) => row.profile_id as string),
    ...(tickets.data ?? []).map((row) => row.profile_id as string).filter(Boolean),
  ];
  const people = await loadPeople(supabase, ownerIds);
  const plans: PlannedSms[] = [];
  for (const row of help.data ?? []) {
    const owner = people.get(row.profile_id as string);
    const role = roleOfProfile.get(row.profile_id as string) === "driver" ? "driver" : "customer";
    const events = [
      { id: "opened", at: String(row.created_at), party: role as SupportParty, firstName: nameOf.get(row.profile_id as string) ?? "A customer" },
      ...(helpMessages.data ?? [])
        .filter((message) => message.request_id === row.id)
        .map((message) => ({
          id: message.id as string,
          at: String(message.created_at),
          party: (roleOfProfile.get(message.sender_id as string) === "admin" ? "admin" : role) as SupportParty,
          firstName: nameOf.get(message.sender_id as string) ?? nameOf.get(row.profile_id as string) ?? "A customer",
        })),
    ];
    plans.push(
      ...planSupportCase(
        {
          id: row.id as string,
          label: row.case_number as string,
          linkPath: `/admin/help/${row.id}`,
          isTest: testOf.get(row.profile_id as string) ?? false,
          status: row.status as string,
          enabledAt,
          owner: owner ? asNotice(owner, row.profile_id as string, null, "delivery", null) : null,
          ownerRole: role,
          events,
          sentKeys,
          settings,
        },
        now,
      ),
    );
  }
  for (const row of tickets.data ?? []) {
    const owner = row.profile_id ? people.get(row.profile_id as string) : undefined;
    const role = roleOfProfile.get(row.profile_id as string) === "driver" ? "driver" : "customer";
    const events = [
      { id: "opened", at: String(row.created_at), party: "customer" as const, firstName: (row.first_name as string) || "A customer" },
      ...(ticketMessages.data ?? [])
        .filter((message) => message.ticket_id === row.id && message.kind !== "internal")
        .map((message) => ({
          id: message.id as string,
          at: String(message.created_at),
          party: (message.kind === "admin" ? "admin" : "customer") as SupportParty,
          firstName: message.kind === "admin" ? "Admin" : ((row.first_name as string) || "A customer"),
        })),
    ];
    plans.push(
      ...planSupportCase(
        {
          id: row.id as string,
          label: row.reference as string,
          linkPath: `/admin/support/${row.id}`,
          isTest: Boolean(row.is_test),
          status: row.status as string,
          enabledAt,
          owner: owner ? asNotice(owner, row.profile_id as string, null, "delivery", null) : null,
          ownerRole: role,
          events,
          sentKeys,
          settings,
        },
        now,
      ),
    );
  }
  return plans;
}

function toNotice(
  row: { id: string; profile_id: string; job_id: string | null; kind: string; created_at: string },
  person: Person | undefined,
  job: JobRow | undefined,
  platformBps: number,
  marketplaceRemoval: boolean,
): BookingNotice | null {
  if (!person || !job) return null;
  const earnings = knownDriverEarnings({
    pricingMethod: job.pricing_method,
    offerCents: job.offer_cents,
    driverPayCents: job.driver_pay_cents,
    platformBps,
  });
  return {
    id: row.id,
    profileId: row.profile_id,
    jobId: row.job_id,
    kind: row.kind,
    role: person.role,
    customerId: job.customer_id,
    assignedDriverId: job.assigned_driver_id,
    marketplaceRemoval,
    isTest: person.isTest,
    jobIsTest: job.is_test,
    online: person.online,
    smsEnabled: person.smsEnabled,
    optedOut: person.optedOut,
    hasConsent: person.hasConsent,
    phone: person.phone,
    email: person.email,
    emailEnabled: person.emailEnabled,
    service: job.service,
    city: cityFromArea(job.pickup_area),
    urgency: job.preferred_date ?? "",
    priceCents: job.price_cents ?? job.offer_cents,
    dueAt: job.payment_due_at ?? null,
    timeZone: embeddedTimeZone(job.markets),
    jobStatus: job.status,
    customerConfirmedAt: job.customer_confirmed_at,
    earningsCents: earnings,
    createdAt: row.created_at,
    checkedAt: null,
  };
}

function createIo(supabase: ServiceClient): TransactionalIo {
  let cached: TransactionalSettings | null = null;
  return {
    async settings() {
      if (cached) return cached;
      const [{ data, error }, { data: privateSettings }] = await Promise.all([
        supabase
          .from("platform_settings")
          .select("transactional_sms_enabled_at, driver_job_sms_audience, sms_enabled, platform_bps, transactional_pilot_only")
          .eq("id", 1)
          .single(),
        supabase.from("booking_text_private").select("admin_alert_phone, pilot_profile_ids").eq("id", 1).maybeSingle(),
      ]);
      if (error || !data) throw new Error("transactional settings unavailable");
      const audience = audiences.has(data.driver_job_sms_audience as AudienceMode)
        ? (data.driver_job_sms_audience as AudienceMode)
        : "eligible";
      cached = {
        enabledAt: (data.transactional_sms_enabled_at as string | null) ?? null,
        audience,
        adminPhone: (privateSettings?.admin_alert_phone as string | null) ?? null,
        platformSms: Boolean(data.sms_enabled),
        platformBps: Number(data.platform_bps ?? 1500),
        site: publicSiteUrl(),
        pilotOnly: data.transactional_pilot_only !== false,
        pilotProfileIds: ((privateSettings?.pilot_profile_ids ?? []) as string[]).filter(Boolean),
      };
      return cached;
    },
    async notices(enabledAt) {
      const { data } = await supabase
        .from("notifications")
        .select("id, profile_id, job_id, kind, body, created_at")
        .gte("created_at", enabledAt)
        .is("transactional_checked_at", null)
        .not("job_id", "is", null)
        .neq("kind", "new_job")
        .order("created_at", { ascending: true })
        .limit(40);
      const rows = data ?? [];
      const jobIds = rows.map((row) => row.job_id as string);
      const { data: payoutRows } = await supabase
        .from("notifications")
        .select("id, profile_id, job_id, kind, body, created_at")
        .gte("created_at", enabledAt)
        .is("transactional_checked_at", null)
        .in("kind", ["payout_initiated", "payout_paid", "payout_failed"])
        .order("created_at", { ascending: true })
        .limit(20);
      const payouts = payoutRows ?? [];
      const [people, jobs, removed] = await Promise.all([
        loadPeople(supabase, [...rows.map((row) => row.profile_id as string), ...payouts.map((row) => row.profile_id as string)]),
        loadJobs(supabase, jobIds),
        marketplaceRemovalIds(supabase, jobIds),
      ]);
      const current = await this.settings();
      const offerIds = [...new Set(rows.map((row) => row.job_id as string).filter(Boolean))];
      const offerStats = new Map<string, { count: number; lowest: number | null }>();
      if (offerIds.length > 0) {
        const { data: activeOffers } = await supabase
          .from("job_offers")
          .select("job_id, customer_total_cents, expires_at")
          .in("job_id", offerIds)
          .eq("status", "active");
        for (const offer of activeOffers ?? []) {
          if (offer.expires_at && String(offer.expires_at) <= new Date().toISOString()) continue;
          const id = offer.job_id as string;
          const total = typeof offer.customer_total_cents === "number" ? offer.customer_total_cents : null;
          const currentStat = offerStats.get(id) ?? { count: 0, lowest: null };
          currentStat.count += 1;
          if (total != null && (currentStat.lowest == null || total < currentStat.lowest)) currentStat.lowest = total;
          offerStats.set(id, currentStat);
        }
      }
      const booking = rows.flatMap((row) => {
        const jobId = row.job_id as string;
        const notice = toNotice(
          row as { id: string; profile_id: string; job_id: string | null; kind: string; created_at: string },
          people.get(row.profile_id as string),
          jobs.get(jobId),
          current.platformBps,
          removed.has(jobId),
        );
        if (!notice) return [];
        const stats = offerStats.get(jobId);
        if (notice.kind === "offer" && stats) {
          notice.offerCount = stats.count;
          notice.lowestCents = stats.lowest;
        }
        if (notice.kind === "tip") notice.text = typeof row.body === "string" ? row.body : null;
        return [notice];
      });
      const payoutNotices = payouts.flatMap((row) => {
        const person = people.get(row.profile_id as string);
        if (!person || person.role !== "driver") return [];
        return [{
          id: row.id as string,
          profileId: row.profile_id as string,
          jobId: (row.job_id as string | null) ?? null,
          kind: row.kind as string,
          role: "driver" as const,
          isTest: person.isTest,
          jobIsTest: person.isTest,
          online: person.online,
          smsEnabled: person.smsEnabled,
          optedOut: person.optedOut,
          hasConsent: person.hasConsent,
          phone: person.phone,
          email: person.email,
          emailEnabled: person.emailEnabled,
          service: "delivery",
          city: null,
          urgency: "",
          priceCents: null,
          earningsCents: null,
          text: row.body as string,
          createdAt: row.created_at as string,
          checkedAt: null,
        }];
      });
      return [...booking, ...payoutNotices];
    },
    async timers(enabledAt, now) {
      const current = await this.settings();
      const plans: PlannedSms[] = [];
      const offerCutoff = new Date(now.getTime() - 15 * 60_000).toISOString();
      const priceProbe = await supabase.from("platform_settings").select("offer_price_alerts_enabled_at").eq("id", 1).maybeSingle();
      const alertsEnabledAt = priceProbe.error ? null : ((priceProbe.data?.offer_price_alerts_enabled_at as string | null) ?? null);
      const { data: openJobs } = await supabase
        .from("jobs")
        .select("id, service, pickup_area, preferred_date, pricing_method, offer_cents, driver_pay_cents, is_test, status, customer_id, assigned_driver_id, created_at")
        .eq("status", "open")
        .eq("is_test", false)
        .gte("created_at", enabledAt)
        .lte("created_at", offerCutoff)
        .order("created_at", { ascending: false })
        .limit(40);
      const openIds = (openJobs ?? []).map((row) => row.id as string);
      const offerCounts = new Map<string, number>();
      if (openIds.length > 0) {
        const { data: offers } = await supabase.from("job_offers").select("job_id").in("job_id", openIds);
        for (const offer of offers ?? []) {
          const id = offer.job_id as string;
          offerCounts.set(id, (offerCounts.get(id) ?? 0) + 1);
        }
      }
      for (const row of openJobs ?? []) {
        const job = row as JobRow;
        const plan = planNoOffer(
          {
            id: job.id,
            isTest: job.is_test,
            status: job.status,
            urgency: job.preferred_date ?? "",
            service: job.service,
            city: cityFromArea(job.pickup_area),
            priceCents: job.offer_cents,
            createdAt: job.created_at,
            authorizedAt: null,
            acknowledged: false,
            offerCount: offerCounts.get(job.id) ?? 0,
            alertsEnabledAt,
            driverId: null,
            driver: null,
          },
          current,
          now,
        );
        if (plan) plans.push(plan);
      }

      const { data: assigned } = await supabase
        .from("jobs")
        .select("id, service, pickup_area, preferred_date, pricing_method, offer_cents, driver_pay_cents, is_test, status, customer_id, assigned_driver_id, created_at")
        .eq("status", "assigned")
        .eq("preferred_date", "asap")
        .eq("is_test", false)
        .in("payment_status", ["authorized", "paid", "captured"])
        .limit(20);
      const assignedRows = (assigned ?? []) as JobRow[];
      const assignedIds = assignedRows.map((row) => row.id);
      const events = new Map<string, { authorizedAt: string | null; acknowledged: boolean }>();
      if (assignedIds.length > 0) {
        const { data: eventRows } = await supabase
          .from("job_events")
          .select("job_id, type, created_at")
          .in("job_id", assignedIds)
          .in("type", ["payment_authorized", "driver_acknowledged"]);
        for (const event of eventRows ?? []) {
          const currentEvent = events.get(event.job_id as string) ?? { authorizedAt: null, acknowledged: false };
          if (event.type === "driver_acknowledged") currentEvent.acknowledged = true;
          if (event.type === "payment_authorized" && (!currentEvent.authorizedAt || String(event.created_at) > currentEvent.authorizedAt)) {
            currentEvent.authorizedAt = String(event.created_at);
          }
          events.set(event.job_id as string, currentEvent);
        }
      }
      const drivers = await loadPeople(
        supabase,
        assignedRows.map((row) => row.assigned_driver_id).filter((id): id is string => Boolean(id)),
      );
      for (const row of assignedRows) {
        const event = events.get(row.id);
        if (!event?.authorizedAt || event.authorizedAt < enabledAt) continue;
        const person = row.assigned_driver_id ? drivers.get(row.assigned_driver_id) : undefined;
        const timer: TimerJob = {
          id: row.id,
          isTest: row.is_test,
          status: row.status,
          urgency: row.preferred_date ?? "",
          service: row.service,
          city: cityFromArea(row.pickup_area),
          priceCents: row.offer_cents,
          createdAt: row.created_at,
          authorizedAt: event.authorizedAt,
          acknowledged: event.acknowledged,
          offerCount: 1,
          driverId: row.assigned_driver_id,
          driver: person
            ? {
                isTest: person.isTest,
                online: person.online,
                smsEnabled: person.smsEnabled,
                optedOut: person.optedOut,
                hasConsent: person.hasConsent,
                phone: person.phone,
              }
            : null,
        };
        const reminder = planAckReminder(timer, current, now);
        const admin = planAdminAck(timer, current, now);
        if (reminder) plans.push(reminder);
        if (admin) plans.push(admin);
      }
      try {
        plans.push(...(await loadReminderPlans(supabase, current, now)));
      } catch {
        console.error(JSON.stringify({ scope: "sms_drain", reason: "reminders_unavailable" }));
      }
      return plans;
    },
    async claim(plan) {
      const { data: existing } = await supabase
        .from("transactional_sms")
        .select("id, status, claimed_at")
        .eq("dedupe_key", plan.dedupeKey)
        .maybeSingle();
      if (existing) {
        if (existing.claimed_at != null || existing.status !== "queued") return false;
        const patch =
          plan.status === "skipped"
            ? { status: "skipped", skip_reason: plan.reason, claimed_at: new Date().toISOString() }
            : { claimed_at: new Date().toISOString(), attempt_count: 1 };
        const { data } = await supabase
          .from("transactional_sms")
          .update(patch)
          .eq("id", existing.id)
          .is("claimed_at", null)
          .select("id");
        return Array.isArray(data) && data.length > 0;
      }
      const { data, error } = await supabase.rpc("claim_transactional_sms", {
        target_key: plan.dedupeKey,
        target_profile: plan.profileId,
        target_job: plan.jobId,
        target_kind: plan.kind,
        target_body: plan.body,
        target_phone: plan.phone,
        target_status: plan.status,
        target_reason: plan.reason,
        target_notification: plan.sourceId,
      });
      if (error) throw new Error("claim failed");
      return Boolean(data);
    },
    async send(phone, body) {
      const result = await sendTransactionalSms(phone, body);
      return { ok: result.ok, sid: result.sid, error: result.errorCode, outcome: result.outcome };
    },
    async sendEmail(plan) {
      if (!plan.email || !plan.sourceId) return false;
      const { data: existing } = await supabase
        .from("notifications")
        .select("email_sent_at")
        .eq("id", plan.sourceId)
        .maybeSingle();
      if (existing?.email_sent_at) return false;
      const sent = await sendEmail(plan.email, "Pickuply update", plan.body);
      if (!sent) return false;
      await supabase
        .from("notifications")
        .update({ email_sent_at: new Date().toISOString() })
        .eq("id", plan.sourceId)
        .is("email_sent_at", null);
      return true;
    },
    async mark(dedupeKey, status, sid, error) {
      const { error: updateError } = await supabase.rpc("finish_transactional_sms", {
        target_key: dedupeKey,
        target_status: status,
        target_sid: sid,
        target_error: error,
      });
      if (updateError) throw new Error("status update failed");
    },
    async started(dedupeKey) {
      await supabase.rpc("mark_transactional_send_started", { target_key: dedupeKey });
    },
    async retries() {
      const { data } = await supabase.rpc("reclaim_transactional_sms");
      return ((data ?? []) as {
        dedupe_key: string;
        profile_id: string | null;
        job_id: string | null;
        kind: string;
        body: string;
        to_phone: string | null;
        attempt_count: number;
      }[]).map((row) => ({
        dedupeKey: row.dedupe_key,
        sourceId: null,
        profileId: row.profile_id,
        jobId: row.job_id,
        kind: row.kind,
        body: row.body,
        phone: row.to_phone,
        status: "queued" as const,
        reason: null,
        attempt: row.attempt_count,
        alreadyClaimed: true,
      }));
    },
    async checked(noticeId) {
      await supabase.from("notifications").update({ transactional_checked_at: new Date().toISOString() }).eq("id", noticeId);
    },
    async suspendUnsent() {
      await supabase
        .from("transactional_sms")
        .update({ status: "skipped", skip_reason: "texts_disabled", retryable: false })
        .eq("status", "queued")
        .is("provider_sid", null);
    },
    async pending() {
      const { data } = await supabase
        .from("transactional_sms")
        .select("dedupe_key, profile_id, job_id, kind, body, to_phone")
        .eq("status", "queued")
        .is("claimed_at", null)
        .is("provider_sid", null)
        .order("created_at", { ascending: true })
        .limit(200);
      return (data ?? []).map((row) => ({
        dedupeKey: row.dedupe_key as string,
        sourceId: null,
        profileId: (row.profile_id as string | null) ?? null,
        jobId: (row.job_id as string | null) ?? null,
        kind: row.kind as string,
        body: row.body as string,
        phone: (row.to_phone as string | null) ?? null,
        status: "queued" as const,
        reason: null,
      }));
    },
    async jobOpen(jobId) {
      const { data } = await supabase
        .from("jobs")
        .select("status, assigned_driver_id, paused_at")
        .eq("id", jobId)
        .maybeSingle();
      return Boolean(data && data.status === "open" && data.assigned_driver_id == null && data.paused_at == null);
    },
    async lastBulkSentAt() {
      return lastBulkSentAt(supabase);
    },
    async optedOut(profileId) {
      const { data } = await supabase
        .from("sms_consents")
        .select("opted_out_at, consented_at")
        .eq("profile_id", profileId)
        .order("consented_at", { ascending: false })
        .limit(1);
      return Boolean(data?.[0]?.opted_out_at) || (await optedOutProfiles([profileId])).has(profileId);
    },
    async beforeSend(plan) {
      if (plan.kind === "delivered" && plan.jobId) {
        const { data: job, error } = await supabase
          .from("jobs")
          .select("status, customer_confirmed_at")
          .eq("id", plan.jobId)
          .maybeSingle();
        if (error) throw new Error("recheck failed");
        if (!job || job.status !== "delivered" || job.customer_confirmed_at) return "already_completed";
      }
      if (isJobAvailabilityAlert(plan.kind) && plan.profileId) {
        const prelaunch = prelaunchLookup(await supabase.rpc("driver_prelaunch_market", { driver: plan.profileId }));
        if (prelaunch) return "market_prelaunch";
      }
      if (plan.kind !== "message_alert" && plan.kind !== "unread_message") return null;
      return directDispatchBlock(supabase, plan.dedupeKey, plan.kind);
    },
  };
}

const offerStatuses = new Set(["active", "chosen", "withdrawn", "expired", "declined"]);

async function directDispatchBlock(supabase: ServiceClient, key: string, kind: string): Promise<string | null> {
  const parts = key.split(":");
  if (parts.length !== 4) return "conversation_inactive";
  const threadId = parts[1];
  const profileId = parts[2];
  const episodeId = parts[3];
  const { data: thread, error } = await supabase
    .from("message_threads")
    .select("id, job_id, driver_id, requester_id, archived_at, resolved_at, closes_at, kind")
    .eq("id", threadId)
    .maybeSingle();
  if (error) throw new Error("recheck failed");
  if (!thread?.job_id || !thread.driver_id) return "conversation_inactive";
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .select("status, assigned_driver_id, is_test")
    .eq("id", thread.job_id)
    .maybeSingle();
  if (jobError) throw new Error("recheck failed");
  if (!job) return "conversation_inactive";
  if (job.is_test) return "test_account";
  const { data: offerRows, error: offerError } = await supabase
    .from("job_offers")
    .select("status, expires_at")
    .eq("job_id", thread.job_id)
    .eq("driver_id", thread.driver_id);
  if (offerError) throw new Error("recheck failed");
  const now = new Date();
  const offers = (offerRows ?? [])
    .filter((offer) => offerStatuses.has(String(offer.status)))
    .map((offer) => ({ status: offer.status as MessageOffer["status"], expiresAt: (offer.expires_at as string | null) ?? null }));
  const offer = offerStateFor(offers, now);
  const reason = messageConversationReason({
    kind: String(thread.kind),
    archived: Boolean(thread.archived_at),
    closed: Boolean(thread.resolved_at) || Boolean(thread.closes_at && String(thread.closes_at) <= now.toISOString()),
    jobStatus: job.status as string,
    assignedDriverId: (job.assigned_driver_id as string | null) ?? null,
    threadDriverId: thread.driver_id as string,
    offerState: offer.state,
    offerExpired: offer.expired,
  });
  const { data: message, error: messageError } = await supabase
    .from("messages")
    .select("created_at, sender_id, deleted_at")
    .eq("id", episodeId)
    .maybeSingle();
  if (messageError) throw new Error("recheck failed");
  if (message?.deleted_at) return "message_deleted";
  if (kind === "message_alert") return alertDispatchBlock(reason);
  const { data: read, error: readError } = await supabase
    .from("message_reads")
    .select("last_read_at")
    .eq("thread_id", threadId)
    .eq("profile_id", profileId)
    .maybeSingle();
  if (readError) throw new Error("recheck failed");
  const alreadyRead =
    !message ||
    message.sender_id === profileId ||
    Boolean(read?.last_read_at && String(read.last_read_at) >= String(message.created_at));
  return reminderDispatchBlock({ conversationReason: reason, read: alreadyRead });
}

async function lastBulkSentAt(supabase: ServiceClient): Promise<number | null> {
  const { data } = await supabase
    .from("transactional_sms")
    .select("send_started_at")
    .in("kind", ["new_job", "admin_followup"])
    .not("send_started_at", "is", null)
    .order("send_started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.send_started_at ? Date.parse(String(data.send_started_at)) : null;
}

const queuedPhone = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;

function drainLog(reason: string, code?: string): void {
  console.error(JSON.stringify(code ? { scope: "sms_drain", reason, code } : { scope: "sms_drain", reason }));
}

function outboxRow(plan: PlannedSms) {
  const phone = plan.phone && queuedPhone.test(plan.phone) ? plan.phone : null;
  if (plan.status === "queued" && !phone) return null;
  return {
    dedupe_key: plan.dedupeKey,
    profile_id: plan.profileId,
    job_id: plan.jobId,
    kind: plan.kind.slice(0, 80),
    body: plan.body.slice(0, 640),
    to_phone: phone,
    status: plan.status === "skipped" ? "skipped" : "queued",
    skip_reason: plan.status === "skipped" ? plan.reason : null,
    claimed_at: plan.status === "skipped" ? new Date().toISOString() : null,
    attempt_count: 0,
    retryable: false,
  };
}

async function existingDedupeKeys(supabase: ServiceClient, keys: string[]): Promise<Set<string> | null> {
  const found = new Set<string>();
  for (let index = 0; index < keys.length; index += 80) {
    const slice = keys.slice(index, index + 80);
    const { data, error } = await supabase.from("transactional_sms").select("dedupe_key").in("dedupe_key", slice);
    if (error) return null;
    for (const row of data ?? []) found.add(row.dedupe_key as string);
  }
  return found;
}

/** Writes every eligible driver for a new open request into the text outbox before any carrier wait. */
export async function enqueueOpenDriverTexts(supabase: ServiceClient): Promise<void> {
  const io = createIo(supabase);
  let settings: TransactionalSettings;
  try {
    settings = await io.settings();
  } catch {
    drainLog("settings_unavailable");
    return;
  }
  if (!settings.enabledAt) return;
  const { data: freshJobs, error: jobsError } = await supabase
    .from("jobs")
    .select("id, service, pickup_area, preferred_date, pricing_method, offer_cents, driver_pay_cents, is_test, status, customer_id, assigned_driver_id, created_at")
    .eq("status", "open")
    .is("assigned_driver_id", null)
    .is("paused_at", null)
    .eq("is_test", false)
    .gte("created_at", settings.enabledAt)
    .order("created_at", { ascending: false })
    .limit(20);
  if (jobsError) {
    drainLog("enqueue_failed", "jobs");
    return;
  }
  for (const row of (freshJobs ?? []) as JobRow[]) {
    const { data: driverRows, error: driverError } = await supabase.rpc("transactional_job_drivers", { target_job: row.id });
    if (driverError) {
      drainLog("enqueue_failed", "drivers");
      continue;
    }
    const ids = ((driverRows ?? []) as { profile_id: string }[]).map((item) => item.profile_id);
    const keys = ids.map((id) => `sms:new_job:${row.id}:${id}`);
    const done = await existingDedupeKeys(supabase, keys);
    if (!done) {
      drainLog("enqueue_failed", "keys");
      continue;
    }
    const missing = ids.filter((id) => !done.has(`sms:new_job:${row.id}:${id}`));
    if (missing.length === 0) continue;
    const people = await loadPeople(supabase, missing);
    const rows = missing.flatMap((id) => {
      const person = people.get(id);
      if (!person) return [];
      const notice: BookingNotice = {
        id: `new-job:${row.id}:${id}`,
        profileId: id,
        jobId: row.id,
        kind: "new_job",
        role: "driver",
        isTest: person.isTest,
        jobIsTest: row.is_test,
        online: person.online,
        smsEnabled: person.smsEnabled,
        optedOut: person.optedOut,
        hasConsent: person.hasConsent,
        phone: person.phone,
        service: row.service,
        city: cityFromArea(row.pickup_area),
        urgency: row.preferred_date ?? "",
        priceCents: row.offer_cents,
        earningsCents: knownDriverEarnings({
          pricingMethod: row.pricing_method,
          offerCents: row.offer_cents,
          driverPayCents: row.driver_pay_cents,
          platformBps: settings.platformBps,
        }),
        createdAt: row.created_at,
        checkedAt: null,
      };
      return planLifecycle(notice, settings).flatMap((plan) => {
        const stored = outboxRow({ ...plan, sourceId: null });
        return stored ? [stored] : [];
      });
    });
    for (let index = 0; index < rows.length; index += 50) {
      const { error } = await supabase.from("transactional_sms").upsert(rows.slice(index, index + 50), {
        onConflict: "dedupe_key",
        ignoreDuplicates: true,
      });
      if (error) {
        const code = typeof error.code === "string" && /^[0-9A-Za-z]{4,8}$/.test(error.code) ? error.code : "unknown";
        drainLog("enqueue_failed", code);
      }
    }
  }
}

/** Asks the drain route for the next slice. The scheduled text job is only the fallback. */
export async function postDrain(options?: { force?: boolean }): Promise<void> {
  const secret = process.env.CRON_SECRET;
  const site = publicSiteUrl();
  if (!secret) {
    drainLog("missing_secret");
    return;
  }
  if (!site) {
    drainLog("missing_site");
    return;
  }
  const headers: Record<string, string> = { authorization: `Bearer ${secret}` };
  if (options?.force) headers["x-pickuply-sms-continue"] = "1";
  try {
    const response = await fetch(`${site}/api/notifications/drain`, {
      method: "POST",
      headers,
      cache: "no-store",
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      drainLog("http_redirect");
      return;
    }
    if (!response.ok) drainLog(`http_${response.status}`);
  } catch {
    drainLog("request_failed");
  }
}

async function continueDrain(): Promise<void> {
  try {
    after(() => postDrain({ force: true }));
  } catch {
    drainLog("continuation_unavailable");
    await postDrain({ force: true });
  }
}

async function sendSliceAndContinue(): Promise<{ sent: number; skipped: number; failed: number }> {
  const started = Date.now();
  const totals = { sent: 0, skipped: 0, failed: 0 };
  try {
    let result = { sent: 0, skipped: 0, failed: 0, remaining: false };
    do {
      result = await runTransactionalPass(createIo(createServiceClient()), new Date());
      totals.sent += result.sent;
      totals.skipped += result.skipped;
      totals.failed += result.failed;
    } while (drainShouldContinue(result, Date.now() - started));
    if (drainShouldHandOff(result, Date.now() - started)) await continueDrain();
    return totals;
  } catch {
    drainLog("pass_failed");
    return totals;
  }
}

/** Saves the driver outbox, then keeps sending until this request's deadline. The next request starts only then. */
export async function beginSmsDrain(options?: { force?: boolean }): Promise<void> {
  const supabase = createServiceClient();
  // A continuation already has the outbox. Reloading every eligible driver on each slice
  // was holding the broadcast far behind the carrier pace and repeating the same database reads.
  if (!options?.force) {
    try {
      await enqueueOpenDriverTexts(supabase);
    } catch {
      drainLog("enqueue_failed", "unknown");
    }
    const last = await lastBulkSentAt(supabase).catch(() => null);
    if (bulkChainIsActive(last, Date.now())) return;
  }
  try {
    after(async () => {
      await sendSliceAndContinue();
    });
  } catch {
    drainLog("continuation_unavailable");
    await sendSliceAndContinue();
  }
}

/** Sends queued message texts without waiting for a driver-broadcast pause. */
export async function dispatchDirectTexts(): Promise<void> {
  const supabase = createServiceClient();
  try {
    const io = createIo(supabase);
    const settings = await io.settings();
    if (!settings.enabledAt) return;
    const { data, error } = await supabase
      .from("transactional_sms")
      .select("dedupe_key, profile_id, job_id, kind, body, to_phone")
      .eq("status", "queued")
      .is("claimed_at", null)
      .is("provider_sid", null)
      .in("kind", ["message_alert", "unread_message"])
      .order("created_at", { ascending: true })
      .limit(20);
    if (error) {
      drainLog("message_dispatch_failed");
      return;
    }
    const plans: PlannedSms[] = (data ?? []).map((row) => ({
      dedupeKey: row.dedupe_key as string,
      sourceId: null,
      profileId: (row.profile_id as string | null) ?? null,
      jobId: (row.job_id as string | null) ?? null,
      kind: row.kind as string,
      body: row.body as string,
      phone: (row.to_phone as string | null) ?? null,
      status: "queued" as const,
      reason: null,
    }));
    if (plans.length > 0) await deliverPlans(io, plans);
  } catch {
    drainLog("message_dispatch_failed");
  }
}

/** Starts message texts after the response. The five-minute text job sends anything still queued. */
export function scheduleMessageTexts(): void {
  try {
    after(() => dispatchDirectTexts());
  } catch {
    drainLog("continuation_unavailable");
  }
}

type IdleQuery = PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function hasRow(query: IdleQuery): Promise<boolean | null> {
  try {
    const { data, error } = await query;
    if (error) return null;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return null;
  }
}

/**
 * True only when the minute text job has nothing to send or mark.
 * A probe error returns null so the caller keeps the full path.
 * Campaign sends stay in dispatchDueSms and are not decided here.
 */
export async function smsDrainIsIdle(supabase: ServiceClient): Promise<boolean | null> {
  let settings: TransactionalSettings;
  try {
    settings = await createIo(supabase).settings();
  } catch {
    return null;
  }
  const queued = await hasRow(
    supabase.from("transactional_sms").select("id").eq("status", "queued").limit(1),
  );
  if (queued === null) return null;
  if (!settings.enabledAt) return smsMinuteIsIdle(idleSignals({ textsEnabled: false, queued }));
  const enabledAt = settings.enabledAt;
  const messageMarker = await supabase.from("platform_settings").select("message_sms_enabled_at").eq("id", 1).maybeSingle();
  if (messageMarker.error) return null;
  const messageTextsOn = Boolean(messageMarker.data?.message_sms_enabled_at);
  const [openJobs, assignedAuthorized, uncheckedNotices, payoutNotices, upcomingPickups, pendingMessages, otherDue] =
    await Promise.all([
      hasRow(
        supabase
          .from("jobs")
          .select("id")
          .eq("status", "open")
          .eq("is_test", false)
          .gte("created_at", enabledAt)
          .limit(1),
      ),
      assignedAckWorkDue(supabase, enabledAt),
      hasRow(
        supabase
          .from("notifications")
          .select("id")
          .gte("created_at", enabledAt)
          .is("transactional_checked_at", null)
          .not("job_id", "is", null)
          .neq("kind", "new_job")
          .limit(1),
      ),
      hasRow(
        supabase
          .from("notifications")
          .select("id")
          .gte("created_at", enabledAt)
          .is("transactional_checked_at", null)
          .in("kind", ["payout_initiated", "payout_paid", "payout_failed"])
          .limit(1),
      ),
      pickupWorkDue(supabase),
      messageTextsOn
        ? hasRow(
            supabase
              .from("messages")
              .select("id")
              .is("deleted_at", null)
              .gte("created_at", new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
              .lte("created_at", new Date(Date.now() - 30 * 60 * 1000).toISOString())
              .limit(1),
          )
        : Promise.resolve(false),
      otherReminderWorkDue(supabase),
    ]);
  const flags = [openJobs, assignedAuthorized, uncheckedNotices, payoutNotices, upcomingPickups, pendingMessages, otherDue];
  if (flags.some((flag) => flag === null)) return null;
  return smsMinuteIsIdle({
    textsEnabled: true,
    queued,
    openJobs: openJobs === true,
    assignedAuthorized: assignedAuthorized === true,
    uncheckedNotices: uncheckedNotices === true || payoutNotices === true,
    upcomingPickups: upcomingPickups === true,
    pendingMessages: pendingMessages === true,
    otherDue: otherDue === true,
  });
}

async function assignedAckWorkDue(supabase: ServiceClient, enabledAt: string): Promise<boolean | null> {
  const jobs = await supabase
    .from("jobs")
    .select("id, preferred_date, payment_status, assigned_driver_id")
    .eq("status", "assigned")
    .eq("is_test", false)
    .in("payment_status", ["authorized", "paid", "captured"])
    .limit(200);
  if (jobs.error) return null;
  const rows = jobs.data ?? [];
  if (rows.length === 0) return false;
  if (rows.length === 200) return null;
  const ids = rows.map((row) => row.id as string);
  const schedule = await supabase.from("platform_settings").select("reminder_schedules_enabled_at").eq("id", 1).maybeSingle();
  if (schedule.error) return null;
  const scheduledEnabledAt = (schedule.data?.reminder_schedules_enabled_at as string | null) ?? null;
  const [events, texts] = await Promise.all([
    supabase.from("job_events").select("job_id, type, created_at").in("job_id", ids).in("type", ["payment_authorized", "driver_acknowledged"]),
    supabase.from("transactional_sms").select("dedupe_key").in("job_id", ids).in("kind", ["ack_reminder", "admin_no_ack"]),
  ]);
  if (events.error || texts.error) return null;
  const keys = new Set((texts.data ?? []).map((row) => row.dedupe_key as string));
  const now = Date.now();
  for (const row of rows) {
    const jobEvents = (events.data ?? []).filter((event) => event.job_id === row.id);
    const authorizedAt = jobEvents
      .filter((event) => event.type === "payment_authorized")
      .map((event) => String(event.created_at))
      .sort()
      .at(-1) ?? null;
    const driverId = (row.assigned_driver_id as string | null) ?? null;
    if (
      assignedAckDue({
        urgency: (row.preferred_date as string) ?? "",
        paymentStatus: (row.payment_status as string | null) ?? null,
        authorizedAt,
        acknowledged: jobEvents.some((event) => event.type === "driver_acknowledged"),
        driverId,
        enabledAt,
        scheduledEnabledAt,
        now,
        driverKeyPresent: driverId ? keys.has(`ack-reminder:${row.id}:${driverId}`) : true,
        adminKeyPresent: keys.has(`admin:no-ack:${row.id}`),
      })
    ) {
      return true;
    }
  }
  return false;
}

async function pickupWorkDue(supabase: ServiceClient): Promise<boolean | null> {
  const schedule = await supabase.from("platform_settings").select("reminder_schedules_enabled_at").eq("id", 1).maybeSingle();
  if (schedule.error) return null;
  const enabledAt = (schedule.data?.reminder_schedules_enabled_at as string | null) ?? null;
  if (!enabledAt) return false;
  const jobs = await supabase
    .from("jobs")
    .select("id, scheduled_pickup_start")
    .in("status", ["assigned", "en_route", "arrived"])
    .eq("is_test", false)
    .is("pickup_confirmed_at", null)
    .in("payment_status", ["authorized", "paid"])
    .not("scheduled_pickup_start", "is", null)
    .limit(200);
  if (jobs.error) return null;
  const rows = jobs.data ?? [];
  if (rows.length === 0) return false;
  if (rows.length === 200) return null;
  const ids = rows.map((row) => row.id as string);
  const texts = await supabase
    .from("transactional_sms")
    .select("job_id, dedupe_key, kind")
    .in("job_id", ids)
    .in("kind", ["pickup_upcoming", "pickup_missed", "pickup_urgent", "admin_pickup_late"]);
  if (texts.error) return null;
  const now = Date.now();
  for (const row of rows) {
    const sent = new Set(
      (texts.data ?? [])
        .filter((item) => item.job_id === row.id)
        .map((item) => (item.kind === "admin_pickup_late" ? "admin" : String(item.dedupe_key).split(":").pop() ?? "")),
    );
    if (pickupReminderDue({ pickupAt: row.scheduled_pickup_start as string, enabledAt, now, sent })) return true;
  }
  return false;
}

/** Delivery and support reminders are not covered by the assigned-booking check. */
async function otherReminderWorkDue(supabase: ServiceClient): Promise<boolean | null> {
  const schedule = await supabase.from("platform_settings").select("reminder_schedules_enabled_at").eq("id", 1).maybeSingle();
  if (schedule.error) return null;
  const enabledAt = (schedule.data?.reminder_schedules_enabled_at as string | null) ?? null;
  if (!enabledAt) return false;
  const [delivered, help, tickets] = await Promise.all([
    hasRow(
      supabase
        .from("jobs")
        .select("id")
        .eq("status", "delivered")
        .is("customer_confirmed_at", null)
        .eq("is_test", false)
        .gte("delivered_at", enabledAt)
        .limit(1),
    ),
    hasRow(supabase.from("help_requests").select("id").gte("updated_at", enabledAt).neq("status", "resolved").limit(1)),
    hasRow(
      supabase
        .from("support_tickets")
        .select("id")
        .gte("updated_at", enabledAt)
        .not("status", "in", "(resolved,closed)")
        .eq("is_test", false)
        .limit(1),
    ),
  ]);
  if (delivered === null || help === null || tickets === null) return null;
  return delivered || help || tickets;
}

function idleSignals(partial: Pick<SmsIdleSignals, "textsEnabled" | "queued">): SmsIdleSignals {
  return {
    textsEnabled: partial.textsEnabled,
    queued: partial.queued,
    uncheckedNotices: false,
    openJobs: false,
    assignedAuthorized: false,
    upcomingPickups: false,
    pendingMessages: false,
    otherDue: false,
  };
}

/** One-minute fallback. It does not start a second chain while one is already submitting. */
export async function runScheduledSmsDrain(): Promise<{ sent: number; skipped: number; failed: number }> {
  const supabase = createServiceClient();
  try {
    if (await smsDrainIsIdle(supabase)) return { sent: 0, skipped: 0, failed: 0 };
  } catch {
    // A failed idle check keeps the full sender so a waiting text is not skipped.
  }
  await dispatchDirectTexts();
  try {
    await enqueueOpenDriverTexts(supabase);
  } catch {
    drainLog("enqueue_failed", "unknown");
  }
  const last = await lastBulkSentAt(supabase).catch(() => null);
  if (bulkChainIsActive(last, Date.now())) return { sent: 0, skipped: 0, failed: 0 };
  return sendSliceAndContinue();
}

/** Sends booking texts that are waiting. A full driver list continues immediately instead of waiting for the next schedule. */
export async function flushTransactionalSms(): Promise<{ sent: number; skipped: number; failed: number }> {
  const supabase = createServiceClient();
  try {
    await enqueueOpenDriverTexts(supabase);
  } catch {
    drainLog("enqueue_failed", "unknown");
  }
  const last = await lastBulkSentAt(supabase).catch(() => null);
  if (bulkChainIsActive(last, Date.now())) return { sent: 0, skipped: 0, failed: 0 };
  return sendSliceAndContinue();
}

/** One extra text to each eligible driver on an open request. It does not reuse the first new-job key. */
export async function queueDriverFollowup(jobId: string): Promise<{ sent: number; waiting: number } | { error: string }> {
  const supabase = createServiceClient();
  const io = createIo(supabase);
  const settings = await io.settings();
  if (!settings.enabledAt) return { error: "Booking texts are off." };
  const now = new Date();
  const { count: recent } = await supabase
    .from("transactional_sms")
    .select("id", { count: "exact", head: true })
    .eq("job_id", jobId)
    .eq("kind", "admin_followup")
    .gte("created_at", followupWindowStart(now));
  if ((recent ?? 0) > 0) {
    return { error: "A follow-up already went out for this request. Wait 15 minutes before another." };
  }
  const jobs = await loadJobs(supabase, [jobId]);
  const job = jobs.get(jobId);
  if (!job || job.status !== "open") return { error: "This request is not open." };
  if (job.is_test) return { error: "Test requests are not texted." };
  const { data: driverRows, error: driverError } = await supabase.rpc("transactional_job_drivers", { target_job: jobId });
  if (driverError) return { error: "Eligible drivers could not be loaded." };
  const ids = ((driverRows ?? []) as { profile_id: string }[]).map((item) => item.profile_id);
  const people = await loadPeople(supabase, ids);
  const windowId = followupWindow(now);
  const plans = ids.flatMap((id) => {
    const person = people.get(id);
    if (!person) return [];
    const notice: BookingNotice = {
      id: `followup:${jobId}:${id}`,
      profileId: id,
      jobId,
      kind: "new_job",
      role: "driver",
      isTest: person.isTest,
      jobIsTest: job.is_test,
      online: person.online,
      smsEnabled: person.smsEnabled,
      optedOut: person.optedOut,
      hasConsent: person.hasConsent,
      phone: person.phone,
      service: job.service,
      city: cityFromArea(job.pickup_area),
      urgency: job.preferred_date ?? "",
      priceCents: job.offer_cents,
      earningsCents: knownDriverEarnings({
        pricingMethod: job.pricing_method,
        offerCents: job.offer_cents,
        driverPayCents: job.driver_pay_cents,
        platformBps: settings.platformBps,
      }),
      createdAt: job.created_at,
      checkedAt: null,
    };
    const plan = planFollowup(notice, settings, windowId);
    return plan ? [plan] : [];
  });
  const queued = plans.filter((plan) => plan.status === "queued");
  if (queued.length === 0) {
    return { error: "No eligible driver can be texted. The pilot list, consent, and preferences still apply." };
  }
  await deliverPlans(io, plans.filter((plan) => plan.status === "skipped"));
  for (const plan of queued) {
    const { error: insertError } = await supabase.from("transactional_sms").insert({
      dedupe_key: plan.dedupeKey,
      profile_id: plan.profileId,
      job_id: plan.jobId,
      kind: plan.kind,
      body: plan.body,
      to_phone: plan.phone,
      status: "queued",
      claimed_at: null,
      attempt_count: 0,
    });
    if (insertError && insertError.code !== "23505") return { error: "The follow-up could not be queued." };
  }
  const drained = await flushTransactionalSms();
  return { sent: drained.sent, waiting: Math.max(0, queued.length - drained.sent) };
}
