import { timingSafeEqual } from "node:crypto";

function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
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
