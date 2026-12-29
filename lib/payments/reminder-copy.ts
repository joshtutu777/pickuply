import { quietWindow } from "@/lib/communications/sms";
import { formatCents } from "@/lib/money";

export type ReminderAction = "send" | "skip" | "defer";

export function nextReminderAction(input: {
  reminderType: string;
  optedOut: boolean;
  hasConsent: boolean;
  isTest: boolean;
  platformSms: boolean;
  hasPhone: boolean;
  deadline: Date;
  now: Date;
  quietAllowed: boolean;
  quietSendAt: Date;
}): { action: ReminderAction; reason: string | null } {
  if (input.reminderType === "selected") return { action: "skip", reason: "combined_with_driver_selected" };
  if (!input.platformSms) return { action: "skip", reason: "platform_off" };
  if (input.isTest) return { action: "skip", reason: "test_account" };
  if (!input.hasPhone) return { action: "skip", reason: "invalid_phone" };
  if (input.optedOut || !input.hasConsent) return { action: "skip", reason: "no_consent" };
  if (input.quietAllowed) return { action: "send", reason: null };
  if (input.reminderType === "expired") return { action: "defer", reason: "quiet_hours" };
  if (input.quietSendAt.getTime() >= input.deadline.getTime()) return { action: "skip", reason: "quiet_hours" };
  if (input.quietSendAt.getTime() <= input.now.getTime()) return { action: "skip", reason: "quiet_hours" };
  return { action: "defer", reason: "quiet_hours" };
}

export function paymentDeadlineLabel(iso: string, timeZone = "America/New_York"): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

export function paymentReminderBody(input: {
  reminderType: string;
  totalCents: number | null;
  deadline: string | null;
  city: string | null;
  href: string;
  timeZone?: string;
}): string | null {
  const where = input.city?.split(",")[0]?.trim() || "your area";
  const total = input.totalCents != null && input.totalCents > 0 ? formatCents(input.totalCents) : null;
  const due = input.deadline ? paymentDeadlineLabel(input.deadline, input.timeZone) : "";
  const help = "Reply to this text if you need help.";
  if (input.reminderType === "after_30") {
    const money = total ? ` The total is ${total}.` : "";
    const when = due ? ` Pay by ${due} to keep this driver.` : "";
    return `Your ${where} request is still waiting on payment.${money}${when} ${input.href} ${help}`;
  }
  if (input.reminderType === "before_30") {
    const money = total ? ` ${total}` : "";
    return `About 30 minutes left to pay${money} for your ${where} request.${due ? ` The window closes ${due}.` : ""} ${input.href} ${help}`;
  }
  if (input.reminderType === "before_10") {
    const money = total ? ` ${total}` : "";
    return `10 minutes left to pay${money} and keep your driver for the ${where} request. ${input.href} ${help}`;
  }
  if (input.reminderType === "expired") {
    const money = total ? ` The total was ${total}.` : "";
    return `The payment window closed for your ${where} request.${money} Nothing was charged. Your driver offers are available again: ${input.href} ${help}`;
  }
  return null;
}

export function reminderQuiet(now: Date, timeZone?: string): { allowed: boolean; sendAt: Date } {
  return quietWindow(now, timeZone);
}
