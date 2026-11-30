import "server-only";

import { createClient } from "@/lib/supabase/server";

export type DriverCard = {
  firstName: string;
  photoUrl: string | null;
  vehicle: string;
};

const profilePhoto = /^[0-9a-f-]{36}\/profile\.(jpg|jpeg|png|webp)$/i;

type PhotoClient = {
  storage: {
    from: (bucket: string) => {
      createSignedUrl: (path: string, expiresIn: number) => Promise<{ data: { signedUrl: string } | null }>;
    };
  };
};

/** A short-lived link to the same profile picture shown after a driver is booked. */
export async function signDriverPhoto(supabase: PhotoClient, path: string | null): Promise<string | null> {
  if (!path || !profilePhoto.test(path)) return null;
  try {
    const signed = await supabase.storage.from("driver-docs").createSignedUrl(path, 300);
    return signed.data?.signedUrl ?? null;
  } catch {
    return null;
  }
}

export async function getAssignedDriverCard(jobId: string): Promise<DriverCard | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("assigned_driver_card", { target_job: jobId });
    const row = (data ?? [])[0] as
      | { first_name: string; photo_path: string | null; vehicle_label: string | null }
      | undefined;
    if (error || !row?.first_name) return null;
    return {
      firstName: row.first_name,
      photoUrl: await signDriverPhoto(supabase, row.photo_path),
      vehicle: row.vehicle_label?.trim() ?? "",
    };
  } catch {
    return null;
  }
}
