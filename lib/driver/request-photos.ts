type PhotoRow = { job_id: string; storage_path: string; stage: string };

export type RequestPhotoClient = {
  from: (table: "job_photos") => {
    select: (columns: string) => {
      in: (column: string, values: string[]) => {
        eq: (column: string, value: string) => PromiseLike<{ data: PhotoRow[] | null }>;
      };
    };
  };
  storage: {
    from: (bucket: string) => {
      createSignedUrl: (path: string, expiresIn: number) => PromiseLike<{ data: { signedUrl: string } | null }>;
    };
  };
};

/** Request-stage photos only. Pickup, drop-off, and report photos are not requested. */
export async function requestPhotoUrls(client: unknown, jobIds: string[], perJob = 12): Promise<Map<string, string[]>> {
  // The generated browser client type is recursive. The cast stays inside this helper.
  const supabase = client as RequestPhotoClient;
  const grouped = new Map<string, string[]>();
  const unique = [...new Set(jobIds.filter(Boolean))];
  if (unique.length === 0) return grouped;
  const { data } = await supabase.from("job_photos").select("job_id, storage_path, stage").in("job_id", unique).eq("stage", "request");
  for (const photo of data ?? []) {
    if (photo.stage !== "request") continue;
    const current = grouped.get(photo.job_id) ?? [];
    if (current.length >= perJob) continue;
    const signed = await supabase.storage.from("job-photos").createSignedUrl(photo.storage_path, 300);
    if (!signed.data?.signedUrl) continue;
    current.push(signed.data.signedUrl);
    grouped.set(photo.job_id, current);
  }
  return grouped;
}
