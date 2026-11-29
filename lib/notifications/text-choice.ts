export const optionalAlertLabel =
  "Text me about optional job alerts. Booking, payment, and delivery texts are separate. This does not include promotional texts. Message and data rates may apply.";

export function bookingTextMessage(input: { available: boolean; optedOut: boolean; optedIn: boolean }): string {
  if (input.optedOut) {
    return "You opted out by replying STOP. Check the box and save, then reply START to the Pickuply number. The checkbox alone cannot remove Twilio's block. Sign-in codes stay separate.";
  }
  if (!input.available) {
    return "Booking texts are not turned on yet. You can choose them now. Pickuply will not text you until an admin turns booking texts on.";
  }
  if (input.optedIn) {
    return "Booking, payment, and delivery texts stay on while you have agreed and have not replied STOP. The checkbox below is only for optional job alerts. Promotional texts are separate.";
  }
  return "Check the box to agree to booking, payment, and delivery texts. That choice does not include promotional texts. Reply STOP to opt out.";
}
