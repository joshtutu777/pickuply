import { timingSafeEqual } from "node:crypto";

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** When a host list is set, every other public host stays closed. An empty list leaves the current host open. */
export function hostBlocked(input: { allowed: string | undefined; host: string; pathname: string }): boolean {
  const allowed = (input.allowed ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return false;
  if (input.pathname === "/api/health") return false;
  const host = input.host.split(":")[0]?.trim().toLowerCase() ?? "";
  if (loopbackHosts.has(host)) return false;
  return !allowed.includes(host);
}

/** A temporary host can require this header. Health checks stay open. An empty value leaves the site open. */
export function siteLockBlocks(input: {
  lock: string | undefined;
  pathname: string;
  header: string | null;
}): boolean {
  const lock = input.lock?.trim() ?? "";
  if (!lock) return false;
  if (input.pathname === "/api/health") return false;
  return !sameSecret(input.header ?? "", lock);
}
