import { inboundKeyword } from "./center";
import { normalizeUsPhone } from "../phone";

/** Twilio Message SIDs are SM or MM plus 32 hexadecimal characters. */
const messageSidPattern = /^(SM|MM)[0-9a-fA-F]{32}$/;
/** Stored text only. Pickuply does not download or keep the media file. */
export const mediaOnlyBody = "Media message received. Attachment was not stored.";

export type InboundSmsPayload =
  | {
      ok: true;
      phone: string;
      sid: string;
      body: string;
      keyword: ReturnType<typeof inboundKeyword>;
      mediaOnly: boolean;
    }
  | { ok: false };

/**
 * NumMedia is optional on a plain SMS. When Twilio sends it, it must be a
 * nonnegative integer. An invalid value is not treated as zero.
 */
export function parseNumMedia(value: string | null): number | null {
  if (value == null || value.trim() === "") return 0;
  const trimmed = value.trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/**
 * Twilio's Advanced Opt-Out reports what it did in OptOutType, including for
 * custom keywords. An opt-out seen by either side wins.
 */
export function inboundConsent(body: string, optOutType: string | null): ReturnType<typeof inboundKeyword> {
  const keyword = inboundKeyword(body);
  const native = (optOutType ?? "").trim().toUpperCase();
  if (keyword === "stop" || native === "STOP") return "stop";
  if (native === "START") return "start";
  if (native === "HELP") return "help";
  return keyword;
}

/**
 * Validate a signed Twilio inbound payload before any consent or save step.
 * Phone numbers use the same US normalization as inbound SMS storage.
 */
export function parseInboundSmsPayload(params: URLSearchParams): InboundSmsPayload {
  const phone = normalizeUsPhone(params.get("From") ?? "");
  const sid = (params.get("MessageSid") ?? "").trim();
  const rawBody = params.get("Body") ?? "";
  const trimmedBody = rawBody.trim();
  const mediaCount = parseNumMedia(params.get("NumMedia"));
  if (!phone || !messageSidPattern.test(sid) || mediaCount == null) return { ok: false };
  const mediaOnly = trimmedBody === "" && mediaCount > 0;
  if (trimmedBody === "" && !mediaOnly) return { ok: false };
  const body = mediaOnly ? mediaOnlyBody : rawBody;
  return {
    ok: true,
    phone,
    sid,
    body,
    keyword: inboundConsent(body, params.get("OptOutType")),
    mediaOnly,
  };
}
