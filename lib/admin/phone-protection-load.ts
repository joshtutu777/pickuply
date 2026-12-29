import { phoneProtectionView, type PhoneProtectionView } from "@/lib/admin/phone-protection";
import { createClient } from "@/lib/supabase/server";

export async function loadPhoneProtection(): Promise<PhoneProtectionView> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_phone_protection_status");
  if (!error) return phoneProtectionView(data);
  // A database from before migration 0191 only has the true/false check.
  const { data: ready } = await supabase.rpc("admin_phone_protection_ready");
  return phoneProtectionView(null, ready);
}
