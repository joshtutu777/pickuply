import "server-only";

import { after } from "next/server";
import { postDrain } from "@/lib/notifications/transactional-send";

/** Starts the text chain after the response. A failure here does not change the booking or payment. */
export function scheduleBookingTexts(): void {
  try {
    after(() => postDrain());
  } catch {
    console.error(JSON.stringify({ scope: "sms_drain", reason: "continuation_unavailable" }));
  }
}
