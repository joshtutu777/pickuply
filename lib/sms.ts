import "server-only";

import { publicSiteUrl } from "@/lib/blog/site";
import { smsGateway, type SmsResult, type TransactionalSmsResult } from "@/lib/sms/gateway";
import { createServiceClient } from "@/lib/supabase/service";

export type { TransactionalSmsResult };

// Each send asks the database again, so an opt-out that arrived after the
// text was queued still stops it.
const gateway = smsGateway({
  credentials() {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM_NUMBER;
    return sid && token && from ? { sid, token, from } : null;
  },
  async blocked(to) {
    const { data, error } = await createServiceClient().rpc("sms_send_blocked", { target_phone: to });
    if (error || typeof data !== "boolean") throw new Error("opt-out check failed");
    return data;
  },
  async recordBlock(to) {
    const { error } = await createServiceClient().rpc("record_twilio_opt_out", { target_phone: to });
    if (error) throw new Error("opt-out was not recorded");
  },
  post: (url, init) => fetch(url, init),
});

/** Which of these people have opted out. If the lookup fails, the check at send time still applies. */
export async function optedOutProfiles(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await createServiceClient().rpc("sms_opted_out_profiles", { targets: ids });
  if (error) {
    console.error(JSON.stringify({ scope: "sms_gateway", reason: "opt_out_lookup_failed" }));
    return new Set();
  }
  return new Set((data ?? []) as string[]);
}

/** Sends one text only when the caller has already checked the platform switch. */
export async function sendSms(to: string, body: string): Promise<boolean> {
  const result = await gateway.send(to, body);
  return result.ok;
}

/** Admin and campaign texts. Delivery updates come back to the status webhook. */
export async function sendAdminSms(to: string, body: string, statusCallback?: string): Promise<SmsResult> {
  return gateway.send(to, body, statusCallback);
}

/** Booking texts. A thrown network error is ambiguous and must not be sent again. */
export async function sendTransactionalSms(to: string, body: string): Promise<TransactionalSmsResult> {
  const site = publicSiteUrl();
  const callback = site.startsWith("https://") ? `${site}/api/twilio/status` : undefined;
  return gateway.sendTransactional(to, body, callback);
}
