import { publicSiteUrl } from "@/lib/blog/site";

const webhookPaths = new Set(["/api/twilio/sms", "/api/twilio/status"]);

/**
 * Twilio signs the public webhook URL it was given.
 * Do not use request.url or forwarded host headers for that check.
 */
export function trustedTwilioWebhookUrl(pathname: string): string | null {
  if (!webhookPaths.has(pathname)) return null;
  try {
    const site = new URL(publicSiteUrl());
    if (site.protocol !== "https:" && site.protocol !== "http:") return null;
    if (site.username || site.password || site.search || site.hash) return null;
    return `${site.origin}${pathname}`;
  } catch {
    return null;
  }
}
