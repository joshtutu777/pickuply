import "server-only";

import { accountSearchFilter, accountSearchPageSize, normalizeAccountQuery } from "@/lib/admin/account-search";
import type { TestLane } from "@/lib/admin/test-lane";
import { createClient } from "@/lib/supabase/server";

export type AdminAccountHit = {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  role: string;
  deleted_at: string | null;
  blocked: boolean | null;
  is_test: boolean | null;
  reclaim_hold_at: string | null;
  created_at: string | null;
  registration_completed_at: string | null;
  driverStatus: string | null;
};

export async function searchAdminAccounts(input: {
  role: "customer" | "driver";
  query: string;
  lane: TestLane;
  page: number;
  includeDeleted?: boolean;
  registration?: "complete" | "incomplete" | "all";
  customerStatus?: string;
  driverStatus?: string;
}): Promise<{ rows: AdminAccountHit[]; count: number; error: boolean }> {
  const supabase = await createClient();
  const normalized = normalizeAccountQuery(input.query);
  const from = Math.max(0, (input.page - 1) * accountSearchPageSize);
  const to = from + accountSearchPageSize - 1;
  let restrictIds: string[] | null = null;
  if (input.role === "driver" && input.driverStatus) {
    const drivers = await supabase.from("drivers").select("profile_id").eq("status", input.driverStatus);
    if (drivers.error) return { rows: [], count: 0, error: true };
    restrictIds = (drivers.data ?? []).map((row) => row.profile_id);
    if (restrictIds.length === 0) return { rows: [], count: 0, error: false };
  }
  if (input.role === "customer" && input.customerStatus === "suspended") {
    const suspended = await supabase.from("account_suspensions").select("profile_id").eq("status", "active");
    if (suspended.error) return { rows: [], count: 0, error: true };
    restrictIds = [...new Set((suspended.data ?? []).map((row) => row.profile_id))];
    if (restrictIds.length === 0) return { rows: [], count: 0, error: false };
  }
  if (input.role === "customer" && input.customerStatus === "deletion") {
    const pending = await supabase.from("account_deletion_requests").select("profile_id").in("status", ["pending", "deferred"]);
    if (pending.error) return { rows: [], count: 0, error: true };
    restrictIds = [...new Set((pending.data ?? []).map((row) => row.profile_id))];
    if (restrictIds.length === 0) return { rows: [], count: 0, error: false };
  }
  let request = supabase
    .from("profiles")
    .select("id, full_name, first_name, last_name, email, phone, role, deleted_at, blocked, is_test, reclaim_hold_at, created_at, registration_completed_at", { count: "exact" })
    .eq("role", input.role)
    .order("created_at", { ascending: false })
    .range(from, to);
  if (input.lane !== "all") request = request.eq("is_test", input.lane === "test");
  if (!input.includeDeleted) request = request.is("deleted_at", null);
  if (input.role === "customer" && input.registration === "complete") request = request.not("registration_completed_at", "is", null);
  if (input.role === "customer" && input.registration === "incomplete") request = request.is("registration_completed_at", null);
  if (input.role === "customer" && input.customerStatus === "review") request = request.not("reclaim_hold_at", "is", null);
  if (restrictIds) request = request.in("id", restrictIds);
  const filter = accountSearchFilter(normalized);
  if (filter) request = request.or(filter);
  const { data, error, count } = await request;
  if (error) return { rows: [], count: 0, error: true };
  const ids = (data ?? []).map((row) => row.id);
  const drivers = input.role === "driver" && ids.length
    ? await supabase.from("drivers").select("profile_id, status").in("profile_id", ids)
    : { data: [] as { profile_id: string; status: string }[] };
  const statusById = new Map((drivers.data ?? []).map((row) => [row.profile_id, row.status]));
  return {
    rows: (data ?? []).map((row) => ({
      ...row,
      driverStatus: statusById.get(row.id) ?? null,
    })),
    count: count ?? 0,
    error: false,
  };
}

export async function loadAdminPeople(ids: string[]): Promise<Map<string, { name: string | null; role: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("id, full_name, role").in("id", unique);
  return new Map((data ?? []).map((row) => [row.id, { name: row.full_name, role: row.role }]));
}
