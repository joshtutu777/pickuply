/** Admin account search. Matching is case-insensitive and ignores extra spaces. */

export const accountSearchPageSize = 25;

export type AccountSearchQuery = {
  text: string;
  digits: string;
  tokens: string[];
};

export function normalizeAccountQuery(value: string): AccountSearchQuery {
  const text = value.trim().replace(/\s+/g, " ").slice(0, 80);
  return {
    text,
    digits: text.replace(/\D/g, ""),
    tokens: text.toLowerCase().split(" ").filter(Boolean),
  };
}

function likeValue(text: string): string {
  return `"%${text.replace(/"/g, '""')}%"`;
}

function nameTokenClause(token: string): string | null {
  const safe = token.replace(/[%_]/g, "");
  if (!safe) return null;
  const like = likeValue(safe);
  return `or(full_name.ilike.${like},first_name.ilike.${like},last_name.ilike.${like})`;
}

export function accountSearchFilter(query: AccountSearchQuery): string | null {
  if (!query.text) return null;
  const safe = query.text.replace(/[%_]/g, "");
  if (!safe && query.digits.length < 3) return null;
  const clauses: string[] = [];
  if (safe) {
    const like = likeValue(safe);
    clauses.push(
      `full_name.ilike.${like}`,
      `first_name.ilike.${like}`,
      `last_name.ilike.${like}`,
      `email.ilike.${like}`,
      `phone.ilike.${like}`,
    );
    if (query.tokens.length > 1) {
      const reversed = likeValue([...query.tokens].reverse().join(" "));
      clauses.push(`full_name.ilike.${reversed}`);
      const tokenClauses = query.tokens.map(nameTokenClause).filter((clause): clause is string => Boolean(clause));
      if (tokenClauses.length > 1) clauses.push(`and(${tokenClauses.join(",")})`);
    }
  }
  if (query.digits.length >= 3) clauses.push(`phone.ilike.${likeValue(query.digits)}`);
  return clauses.join(",");
}

export function matchesAccountQuery(
  query: string,
  person: {
    fullName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    phone?: string | null;
  },
): boolean {
  const normalized = normalizeAccountQuery(query);
  if (!normalized.text) return true;
  const hay = [person.fullName, person.firstName, person.lastName, person.email]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (normalized.tokens.length > 0 && normalized.tokens.every((token) => hay.includes(token))) return true;
  const phoneDigits = (person.phone ?? "").replace(/\D/g, "");
  return normalized.digits.length >= 3 && phoneDigits.includes(normalized.digits);
}

export function accountStatusLabel(input: {
  deletedAt?: string | null;
  blocked?: boolean | null;
  suspended?: boolean;
  driverStatus?: string | null;
}): string {
  if (input.deletedAt) return "Deleted";
  if (input.suspended) return "Suspended";
  if (input.blocked) return "Blocked";
  if (input.driverStatus) return input.driverStatus.replaceAll("_", " ");
  return "Active";
}
