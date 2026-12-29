import { connection } from "next/server";
import { inboundSaveResponse } from "@/lib/sms/center";
import { parseInboundSmsPayload } from "@/lib/sms/inbound";
import { twilioSignatureValid } from "@/lib/sms/signature";
import { trustedTwilioWebhookUrl } from "@/lib/sms/webhook";
import { createServiceClient } from "@/lib/supabase/service";

function reply(message: string) {
  const body = message.replace(/[<>&]/g, (character) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[character] ?? character);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${body}</Message></Response>`, {
    headers: { "Content-Type": "text/xml" },
  });
}

function emptyReply() {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response/>`, {
    headers: { "Content-Type": "text/xml" },
  });
}

/** Inbound texts. Sign-in codes are not sent from here. */
export async function POST(request: Request) {
  await connection();
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return reply("Text help is not available. Email info@pickuplyapp.com.");

  const raw = await request.text();
  const params = new URLSearchParams(raw);
  const signature = request.headers.get("x-twilio-signature") ?? "";
  const webhookUrl = trustedTwilioWebhookUrl("/api/twilio/sms");
  if (!webhookUrl || !twilioSignatureValid(webhookUrl, params, token, signature)) {
    return new Response("unauthorized", { status: 401 });
  }

  const inbound = parseInboundSmsPayload(params);
  if (!inbound.ok) return new Response("invalid", { status: 400 });

  const { keyword, phone, sid, body } = inbound;
  try {
    const supabase = createServiceClient();
    // Consent changes in the same step that saves the message, so a repeated
    // delivery cannot apply an old STOP or START again.
    const { data, error } = await supabase.rpc("record_inbound_sms", {
      target_phone: phone,
      body,
      provider_sid: sid,
      keyword,
    });
    // An opt-out is kept even when the message itself could not be saved.
    if (error && keyword === "stop") await supabase.rpc("record_sms_opt_out", { target_phone: phone });
    const decision = inboundSaveResponse({
      keyword,
      saveFailed: Boolean(error),
      duplicate: data === true,
    });
    if (decision.message) return reply(decision.message);
    if (decision.status === 500) return new Response(null, { status: 500 });
    return emptyReply();
  } catch {
    return new Response(null, { status: 500 });
  }
}
