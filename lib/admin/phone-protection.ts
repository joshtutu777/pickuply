// Matches the categories allowed by remove_driver_for_cause in the database.
export const removalCategories = [
  { value: "fraud", label: "Fraud" },
  { value: "abuse", label: "Abuse or harassment" },
  { value: "safety", label: "Safety" },
  { value: "disciplinary", label: "Other disciplinary removal" },
] as const;

// 1095 days never exceeds the database limit of 3 years.
export const removalLengths = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "6 months" },
  { value: "365", label: "1 year" },
  { value: "730", label: "2 years" },
  { value: "1095", label: "3 years (longest)" },
] as const;

const dayMs = 24 * 60 * 60 * 1000;

export function removalCategoryLabel(value: string): string {
  return removalCategories.find((item) => item.value === value)?.label ?? "Disciplinary removal";
}

export type RemovalInput =
  | { ok: true; category: string; reason: string; expiresAt: string }
  | { ok: false; error: string };

export function parseRemovalInput(
  input: { category: string; reason: string; length: string },
  now = Date.now(),
): RemovalInput {
  const reason = input.reason.trim();
  if (!removalCategories.some((item) => item.value === input.category)) {
    return { ok: false, error: "Choose a category for this removal." };
  }
  if (reason.length < 3 || reason.length > 500) {
    return { ok: false, error: "Explain the removal in 3 to 500 characters." };
  }
  if (!removalLengths.some((item) => item.value === input.length)) {
    return { ok: false, error: "Choose how long the restriction lasts." };
  }
  const expiresAt = new Date(now + Number(input.length) * dayMs).toISOString();
  return { ok: true, category: input.category, reason, expiresAt };
}

export type PhoneProtectionView = {
  banner: string | null;
  summary: string;
  details: string[];
};

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// `legacyReady` is the older true/false check, used when the detailed status is unavailable.
export function phoneProtectionView(status: unknown, legacyReady: unknown = null): PhoneProtectionView {
  const row = (status && typeof status === "object" ? status : {}) as Record<string, unknown>;
  const state =
    row.state === "ready" || row.state === "missing" || row.state === "mismatch"
      ? row.state
      : legacyReady === true
        ? "ready"
        : legacyReady === false
          ? "missing"
          : null;
  const active = count(row.active_restrictions);
  const unverifiable = count(row.unverifiable_restrictions);
  const blocked = count(row.blocked_deletions);
  const details: string[] = [];
  if (active !== null) details.push(`Active phone restrictions: ${active}`);
  if (unverifiable) details.push(`Restrictions that cannot be checked: ${unverifiable}`);
  if (blocked) details.push(`Account deletions waiting on phone protection: ${blocked}`);

  const hold = "Accounts created since those restrictions began are on hold. Restore the original secret using the deployment notes.";
  if (state === "mismatch") {
    return {
      banner: `Phone protection secret does not match existing restrictions. ${hold}`,
      summary: "secret does not match",
      details,
    };
  }
  if (state === "missing") {
    return {
      banner: unverifiable
        ? `Phone protection secret is missing and existing restrictions cannot be checked. ${hold}`
        : "Phone protection secret is not configured",
      summary: "not configured",
      details,
    };
  }
  return { banner: null, summary: state === "ready" ? "configured" : "not checked", details };
}
