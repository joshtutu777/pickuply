import "server-only";

import { createHash } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function requestIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

async function consume(scope: string, actor: string, maxCount: number, windowSeconds: number): Promise<boolean> {
  try {
    const supabase = createServiceClient();
    const result = await supabase.rpc("consume_rate_limit", {
      scope,
      actor_key: digest(actor),
      max_count: maxCount,
      window_seconds: windowSeconds,
      message: "Too many address searches. Try again later.",
    });
    return !result.error;
  } catch {
    return false;
  }
}

/** Caps Places traffic from one network. A failed limit check skips Google and keeps the city/ZIP fallback. */
export async function allowPlacesSearch(request: Request, kind: "suggest" | "details"): Promise<boolean> {
  const ip = requestIp(request);
  if (kind === "suggest") {
    const minute = await consume("places-suggest", ip, 20, 60);
    if (!minute) return false;
    return consume("places-suggest-day", ip, 150, 86400);
  }
  return consume("places-details", ip, 20, 60);
}
