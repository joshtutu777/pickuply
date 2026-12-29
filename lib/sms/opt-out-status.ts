export type SmsOptOut = { thread_id: string; opted_out_at: string; source: string };

export function optOutsByThread(rows: unknown): Map<string, SmsOptOut> {
  return new Map((Array.isArray(rows) ? (rows as SmsOptOut[]) : []).map((row) => [row.thread_id, row]));
}

export function optOutSourceLabel(source: string | undefined): string {
  if (source === "inbound") return "They asked by text to stop.";
  if (source === "twilio_block") return "Twilio reported that this number blocked Pickuply texts.";
  if (source === "reconciliation") return "Found while checking earlier text records.";
  return "Recorded in their earlier text settings.";
}

export function failureLabel(reason: string): string {
  if (reason === "opted_out") return "Not sent. This person opted out of texts.";
  if (reason === "21610") return "Not sent. Twilio reports this number opted out.";
  if (reason === "opt_out_check_unavailable") return "Not sent. Opt-out status could not be checked.";
  return reason;
}
