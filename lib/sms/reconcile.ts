import { normalizeUsPhone } from "@/lib/phone";
import { inboundKeyword } from "@/lib/sms/center";
import { twilioOptedOut } from "@/lib/sms/gateway";

/** One past event for a recipient's number. */
export type ConsentEvent = { phone: string; at: string; sid: string | null; kind: "stop" | "start" };
export type OptOutEvidence = { phone: string; at: string; sid: string | null };
export type StoredInbound = { phone: string; at: string; sid: string | null; body: string };
export type TwilioMessage = {
  sid?: string;
  from?: string | null;
  to?: string | null;
  body?: string | null;
  direction?: string;
  error_code?: number | string | null;
  date_created?: string | null;
  date_sent?: string | null;
  messaging_service_sid?: string | null;
};

function inboundEvent(phone: string | null | undefined, body: string | null | undefined, when: string | null | undefined, sid: string | null | undefined): ConsentEvent[] {
  const number = normalizeUsPhone(phone ?? "");
  const time = Date.parse(when ?? "");
  const keyword = inboundKeyword(body ?? "");
  if (!number || Number.isNaN(time) || (keyword !== "stop" && keyword !== "start")) return [];
  return [{ phone: number, at: new Date(time).toISOString(), sid: sid ?? null, kind: keyword }];
}

export function storedEvents(rows: StoredInbound[]): ConsentEvent[] {
  return rows.flatMap((row) => inboundEvent(row.phone, row.body, row.at, row.sid));
}

/** Opt-out and opt-in keywords sent to Pickuply's numbers, and sends Twilio refused as opted out. */
export function twilioEvents(messages: TwilioMessage[], senders: Set<string>): ConsentEvent[] {
  return messages.flatMap((message): ConsentEvent[] => {
    const when = message.date_created ?? message.date_sent;
    const from = normalizeUsPhone(message.from ?? "");
    const to = normalizeUsPhone(message.to ?? "");
    if (message.direction === "inbound") return to && senders.has(to) ? inboundEvent(from, message.body, when, message.sid) : [];
    const time = Date.parse(when ?? "");
    if (String(message.error_code ?? "") !== twilioOptedOut || !to || !from || !senders.has(from) || Number.isNaN(time)) return [];
    return [{ phone: to, at: new Date(time).toISOString(), sid: message.sid ?? null, kind: "stop" }];
  });
}

/** The latest opt-out for each number whose most recent event is an opt-out. A tie counts as an opt-out. */
export function openOptOuts(events: ConsentEvent[]): OptOutEvidence[] {
  const latest = new Map<string, ConsentEvent>();
  // The same message seen in both sources keeps its first (Twilio) time.
  const seen = new Set<string>();
  for (const event of events) {
    if (event.sid) {
      if (seen.has(event.sid)) continue;
      seen.add(event.sid);
    }
    const current = latest.get(event.phone);
    if (!current || event.at > current.at || (event.at === current.at && event.kind === "stop")) latest.set(event.phone, event);
  }
  return [...latest.values()].filter((event) => event.kind === "stop").map(({ phone, at, sid }) => ({ phone, at, sid }));
}

type Get = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Reads Twilio's message history for Pickuply's sender and any other sender in
 * the same messaging service. Only GET requests are made.
 */
export async function readTwilioHistory(keys: { sid: string; token: string; from: string }, get: Get = fetch) {
  const sender = normalizeUsPhone(keys.from);
  if (!sender) throw new Error("TWILIO_FROM_NUMBER is not a US number");
  const base = "https://api.twilio.com";
  const headers = { Authorization: `Basic ${Buffer.from(`${keys.sid}:${keys.token}`).toString("base64")}` };
  const list = async (filter: "To" | "From", number: string) => {
    const found: TwilioMessage[] = [];
    let path: string | null = `/2010-04-01/Accounts/${keys.sid}/Messages.json?${new URLSearchParams({ [filter]: number, PageSize: "1000" })}`;
    while (path) {
      if (!path.startsWith("/2010-04-01/")) throw new Error("Unexpected Twilio page address");
      const response = await get(base + path, { method: "GET", headers });
      if (!response.ok) throw new Error(`Twilio history could not be read (HTTP ${response.status})`);
      const page = (await response.json()) as { messages?: TwilioMessage[]; next_page_uri?: string | null };
      if (!Array.isArray(page.messages)) throw new Error("Twilio history had an unexpected shape");
      found.push(...page.messages);
      path = page.next_page_uri || null;
    }
    return found;
  };

  const messages = [...(await list("From", sender)), ...(await list("To", sender))];
  const senders = new Set([sender]);
  const services = new Set(messages.map((message) => message.messaging_service_sid).filter((id): id is string => /^MG[0-9a-fA-F]{32}$/.test(id ?? "")));
  for (const service of services) {
    const response = await get(`https://messaging.twilio.com/v1/Services/${service}/PhoneNumbers?PageSize=1000`, { method: "GET", headers });
    if (!response.ok) throw new Error(`Twilio messaging service could not be read (HTTP ${response.status})`);
    const page = (await response.json()) as { phone_numbers?: { phone_number?: string }[] };
    for (const entry of page.phone_numbers ?? []) {
      const other = normalizeUsPhone(entry.phone_number ?? "");
      if (!other || senders.has(other)) continue;
      senders.add(other);
      messages.push(...(await list("From", other)), ...(await list("To", other)));
    }
  }
  return { messages, senders };
}
