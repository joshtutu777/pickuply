/** Blank message template. Only the driver's name is filled in. */
export function suggestedDriverMessage(driverName: string | null): string {
  const name = driverName?.trim() ?? "";
  const greeting = name ? `Hi ${name}!` : "Hi!";
  return `${greeting} Here are my delivery details:

Pickup address:
Drop-off address:
Preferred pickup time:
Item details:
Additional instructions:`;
}

export function bookingChatStorageKey(jobId: string): string {
  return `pickuply-booking-chat:${jobId}`;
}

/** True when the customer typed something that is not already in the blank template. */
export function bookingMessageHasAddedDetail(text: string, driverName: string | null): boolean {
  const compact = (value: string) => value.replace(/\s+/g, "");
  const message = compact(text);
  const original = compact(suggestedDriverMessage(driverName));
  if (!message || message === original) return false;
  return !original.includes(message);
}

export function bookingSendBlocked(input: {
  text: string;
  driverName: string | null;
  threadId: string | null;
  sending: boolean;
  hasContact: boolean;
}): boolean {
  return (
    input.sending ||
    input.hasContact ||
    !input.threadId ||
    !bookingMessageHasAddedDetail(input.text, input.driverName)
  );
}

export async function submitBookingMessage(input: {
  text: string;
  driverName: string | null;
  threadId: string | null;
  sending: boolean;
  hasContact: boolean;
  post: (threadId: string, body: string) => Promise<boolean>;
}): Promise<"ignored" | "failed" | "sent"> {
  if (bookingSendBlocked(input) || !input.threadId) return "ignored";
  try {
    return (await input.post(input.threadId, input.text)) ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** A successful send opens the chat. A failure or a blocked click stays on the prompt. */
export function bookingSendFollowUp(result: "ignored" | "failed" | "sent"): "chat" | "stay" {
  return result === "sent" ? "chat" : "stay";
}

/** Closing the prompt does not send a message or change the booking. */
export function bookingDismissEffect(): {
  closePrompt: true;
  messageSent: false;
  bookingChanged: false;
  priceChanged: false;
} {
  return { closePrompt: true, messageSent: false, bookingChanged: false, priceChanged: false };
}
