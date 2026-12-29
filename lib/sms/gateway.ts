/**
 * The only path from Pickuply to Twilio. Every text, whatever sent it and
 * whatever market it belongs to, is checked against the opt-out record
 * immediately before it is handed over. Sign-in codes do not pass through here.
 */

export type SmsResult = { ok: boolean; sid: string | null; errorCode: string | null };
export type TransactionalSmsResult = SmsResult & {
  outcome: "accepted" | "temporary" | "rejected" | "ambiguous";
};

export const smsOptedOut = "opted_out";
export const smsCheckUnavailable = "opt_out_check_unavailable";
/** Twilio's answer when the recipient has blocked this sender. */
export const twilioOptedOut = "21610";

export type SmsGatewayIo = {
  credentials(): { sid: string; token: string; from: string } | null;
  /** True when the number is opted out. Throws when that cannot be determined. */
  blocked(to: string): Promise<boolean>;
  recordBlock(to: string): Promise<void>;
  post(url: string, init: RequestInit): Promise<Response>;
};

async function gate(io: SmsGatewayIo, to: string): Promise<string | null> {
  try {
    return (await io.blocked(to)) === false ? null : smsOptedOut;
  } catch {
    console.error(JSON.stringify({ scope: "sms_gateway", reason: smsCheckUnavailable }));
    return smsCheckUnavailable;
  }
}

async function noteBlock(io: SmsGatewayIo, to: string, code: string | null) {
  if (code !== twilioOptedOut) return;
  try {
    await io.recordBlock(to);
  } catch {
    // Twilio keeps blocking. The next attempt records it again.
    console.error(JSON.stringify({ scope: "sms_gateway", reason: "opt_out_not_recorded" }));
  }
}

function submit(io: SmsGatewayIo, keys: { sid: string; token: string; from: string }, to: string, body: string, callback?: string) {
  const payload = new URLSearchParams({ To: to, From: keys.from, Body: body });
  if (callback) payload.set("StatusCallback", callback);
  return io.post(`https://api.twilio.com/2010-04-01/Accounts/${keys.sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${keys.sid}:${keys.token}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: payload,
  });
}

export function smsGateway(io: SmsGatewayIo) {
  return {
    async send(to: string, body: string, statusCallback?: string): Promise<SmsResult> {
      const keys = io.credentials();
      if (!keys) return { ok: false, sid: null, errorCode: null };
      const refused = await gate(io, to);
      if (refused) return { ok: false, sid: null, errorCode: refused };
      const response = await submit(io, keys, to, body, statusCallback);
      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as { code?: number } | null;
        const errorCode = failure?.code ? String(failure.code) : null;
        await noteBlock(io, to, errorCode);
        return { ok: false, sid: null, errorCode };
      }
      const saved = (await response.json()) as { sid?: string };
      return { ok: true, sid: saved.sid ?? null, errorCode: null };
    },

    /** A thrown network error is ambiguous and must not be sent again. */
    async sendTransactional(to: string, body: string, callback?: string): Promise<TransactionalSmsResult> {
      const keys = io.credentials();
      if (!keys) return { ok: false, sid: null, errorCode: "not_configured", outcome: "rejected" };
      const refused = await gate(io, to);
      if (refused) {
        return { ok: false, sid: null, errorCode: refused, outcome: refused === smsCheckUnavailable ? "temporary" : "rejected" };
      }
      try {
        const response = await submit(io, keys, to, body, callback);
        if (response.ok) {
          const saved = (await response.json()) as { sid?: string };
          if (!saved.sid) return { ok: false, sid: null, errorCode: "no_sid", outcome: "ambiguous" };
          return { ok: true, sid: saved.sid, errorCode: null, outcome: "accepted" };
        }
        const failure = (await response.json().catch(() => null)) as { code?: number } | null;
        const errorCode = failure?.code ? String(failure.code) : String(response.status);
        await noteBlock(io, to, errorCode);
        // 21610 and other 4xx answers are final. Do not clear Twilio's block from here.
        const outcome = response.status === 429 || response.status >= 500 ? "temporary" : "rejected";
        return { ok: false, sid: null, errorCode, outcome };
      } catch {
        return { ok: false, sid: null, errorCode: "no_response", outcome: "ambiguous" };
      }
    },
  };
}
