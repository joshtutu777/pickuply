/** Customer confirmation. Opening a link does not confirm or capture. */

export const confirmationAutoCompleteHours = 24;

export const confirmationReminderStages = [
  {
    id: "30m",
    minutes: 30,
    text: "Pickuply: Your delivery is awaiting confirmation. Please confirm receipt of your items:",
  },
  {
    id: "2h",
    minutes: 120,
    text: "Pickuply: Please confirm your completed delivery or report an issue here:",
  },
  {
    id: "12h",
    minutes: 720,
    text: "Pickuply: Your delivery is awaiting confirmation. Please confirm receipt or report any issue:",
  },
] as const;

export function confirmationPath(jobId: string): string {
  return `/jobs/${jobId}`;
}

export function confirmationUrl(site: string, jobId: string): string {
  return `${site.replace(/\/$/, "")}${confirmationPath(jobId)}`;
}

export function deliveryCompleteSms(site: string, jobId: string): string {
  return `Your Pickuply driver has marked your delivery as complete. Please confirm receipt in the app to finalize your transaction: ${confirmationUrl(site, jobId)}`;
}

export function driverInstructionsSms(): string {
  return "Pickuply: Update every delivery stage in the app, upload required photos, mark delivery complete, and ask the customer to confirm receipt to finalize payment.";
}

export function confirmationReminderSms(site: string, jobId: string, stageId: string): string | null {
  const stage = confirmationReminderStages.find((item) => item.id === stageId);
  if (!stage) return null;
  return `${stage.text} ${confirmationUrl(site, jobId)}`;
}

export function canConfirmDelivery(viewerId: string | null, customerId: string | null): boolean {
  return Boolean(viewerId && customerId && viewerId === customerId);
}

/** A second click does not confirm again and does not capture again. */
export function repeatConfirmCaptures(alreadyConfirmed: boolean, alreadyCaptured: boolean): boolean {
  return !alreadyConfirmed && !alreadyCaptured;
}

export function awaitingConfirmation(input: {
  status: string;
  confirmedAt: string | null;
  paymentStatus: string | null;
  disputed: boolean;
  deliveredAt: string | null;
}): boolean {
  if (input.status !== "delivered" || input.confirmedAt || input.disputed || !input.deliveredAt) return false;
  return input.paymentStatus !== "captured" && input.paymentStatus !== "paid" && input.paymentStatus !== "refunded";
}

export function confirmationDeadline(deliveredAt: string, hours = confirmationAutoCompleteHours): string {
  return new Date(new Date(deliveredAt).getTime() + hours * 60 * 60_000).toISOString();
}

export function nextConfirmationReminder(input: {
  deliveredAt: string | null;
  sentStages: string[];
  now: string;
  stillWaiting: boolean;
  hours?: number;
}): { id: string; at: string } | null {
  if (!input.stillWaiting || !input.deliveredAt) return null;
  const delivered = new Date(input.deliveredAt).getTime();
  const deadline = delivered + (input.hours ?? confirmationAutoCompleteHours) * 60 * 60_000;
  if (new Date(input.now).getTime() >= deadline) return null;
  const sent = new Set(input.sentStages);
  const next = confirmationReminderStages.find((stage) => !sent.has(stage.id));
  if (!next) return null;
  const at = delivered + next.minutes * 60_000;
  if (at >= deadline) return null;
  return { id: next.id, at: new Date(at).toISOString() };
}
