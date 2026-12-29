import { connection } from "next/server";
import { transactionalProviderStatus } from "@/lib/notifications/transactional";
import { mapTwilioStatus, providerErrorCode } from "@/lib/sms/center";
import { twilioOptedOut } from "@/lib/sms/gateway";
import { twilioSignatureValid } from "@/lib/sms/signature";
import { trustedTwilioWebhookUrl } from "@/lib/sms/webhook";
import { createServiceClient } from "@/lib/supabase/service";

/** Twilio delivery updates. A repeated callback does not create a second message. */
export async function POST(request: Request) {
  await connection();
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return new Response("unavailable", { status: 503 });
  const raw = await request.text();
  const params = new URLSearchParams(raw);
  const signature = request.headers.get("x-twilio-signature") ?? "";
  const webhookUrl = trustedTwilioWebhookUrl("/api/twilio/status");
  if (!webhookUrl || !twilioSignatureValid(webhookUrl, params, token, signature)) {
    return new Response("unauthorized", { status: 401 });
  }
  const sid = params.get("MessageSid") ?? "";
  if (!sid) return new Response("ok");
  try {
    const supabase = createServiceClient();
    const delivery = mapTwilioStatus(params.get("MessageStatus"));
    if (providerErrorCode(params.get("ErrorCode")) === twilioOptedOut) {
      const blocked = await supabase.rpc("record_twilio_opt_out", { target_phone: params.get("To") ?? "", sid });
      if (blocked.error) return new Response("unavailable", { status: 503 });
    }
    await supabase.rpc("record_transactional_delivery", {
      provider_sid: sid,
      next_status: transactionalProviderStatus(params.get("MessageStatus")),
      error_code: providerErrorCode(params.get("ErrorCode")),
    }).then(() => undefined, () => undefined);
    await supabase.rpc("record_sms_delivery", {
      provider_sid: sid,
      next_status: delivery,
      error_code: providerErrorCode(params.get("ErrorCode")),
    });
    await supabase.rpc("record_payment_reminder_delivery", {
      provider_sid: sid,
      next_status: delivery,
    });
  } catch {
    return new Response("unavailable", { status: 503 });
  }
  return new Response("ok");
}
