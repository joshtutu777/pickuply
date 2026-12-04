import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { LoadingMain } from "@/components/loading-main";
import { describeAttachment, safeMessageFilePath } from "@/lib/admin/message-files";
import { requireAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: { absolute: "Deleted messages · Pickuply Admin" } };

type AuditRow = {
  id: string;
  actor_id: string | null;
  target_id: string | null;
  created_at: string;
  data: unknown;
};

type AuditFile = {
  name: string;
  typeLabel: string;
  kind: "image" | "file";
  url: string | null;
};

export default function DeletedMessagesPage() {
  return (
    <Suspense fallback={<LoadingMain />}>
      <DeletedMessages />
    </Suspense>
  );
}

async function DeletedMessages() {
  await requireAdmin("/admin/messages/deleted");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("audit_log")
    .select("id, actor_id, target_id, created_at, data")
    .eq("action", "message_deleted")
    .order("created_at", { ascending: false })
    .limit(40);
  const rows = (data ?? []) as AuditRow[];
  const actorIds = [...new Set(rows.map((row) => row.actor_id).filter((id): id is string => Boolean(id)))];
  const { data: actors } = actorIds.length
    ? await supabase.from("profiles").select("id, full_name").in("id", actorIds)
    : { data: [] };
  const names = new Map((actors ?? []).map((actor) => [actor.id, actor.full_name || "Admin"]));
  const records = await Promise.all(rows.map(async (row) => ({ row, files: await auditFiles(supabase, row.data) })));

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
      <BackLink href="/admin/messages" label="Messages" />
      <p className="text-sm font-semibold tracking-wide text-brand uppercase">Admin</p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-ink">Deleted messages</h1>
      <p className="mt-2 text-base text-muted">
        Hidden messages stay here for admins. Customers and drivers no longer see them.
      </p>
      {error ? (
        <p role="alert" className="mt-4 text-base text-danger">
          Deleted messages could not be loaded.
        </p>
      ) : null}
      {records.length === 0 && !error ? <p className="mt-6 text-base text-muted">No deleted messages.</p> : null}
      <ul className="mt-6 grid gap-4">
        {records.map(({ row, files }) => {
          const body = auditRecord(row.data);
          return (
            <li key={row.id} className="min-w-0 rounded-3xl bg-paper-raised p-4 ring-1 ring-line">
              <p className="text-sm font-semibold text-muted">
                {body.senderName} · {body.senderRole || "participant"}
              </p>
              <p className="mt-2 whitespace-pre-wrap text-base text-ink">{body.text || "No message text was stored."}</p>
              {files.length > 0 ? (
                <ul className="mt-3 grid gap-3">
                  {files.map((file, index) => (
                    <li key={`${file.name}-${index}`} className="min-w-0">
                      {file.kind === "image" && file.url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={file.url} alt="Deleted conversation photo" className="max-h-80 w-full rounded-2xl object-contain" />
                      ) : (
                        <p className="text-base text-ink">
                          {file.name} · {file.typeLabel}
                          {file.url ? (
                            <>
                              {" "}
                              <a href={file.url} className="font-semibold text-brand" target="_blank" rel="noopener noreferrer">
                                View file
                              </a>
                            </>
                          ) : (
                            " · This file is unavailable."
                          )}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              <dl className="mt-3 grid gap-1 text-sm text-muted">
                <div>
                  <dt className="inline font-semibold">Deleted </dt>
                  <dd className="inline">{new Date(row.created_at).toLocaleString()}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Administrator </dt>
                  <dd className="inline">{row.actor_id ? names.get(row.actor_id) || "Admin" : "Admin"}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Message </dt>
                  <dd className="inline break-all">{row.target_id}</dd>
                </div>
              </dl>
              {body.threadId ? (
                <Link href={`/admin/messages/${body.threadId}`} className="mt-2 inline-flex min-h-12 items-center font-semibold text-brand">
                  Open conversation
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
    </main>
  );
}

function auditRecord(data: unknown): { text: string; senderName: string; senderRole: string; threadId: string } {
  const record = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const original = typeof record.body_original === "string" ? record.body_original : "";
  const shown = typeof record.body === "string" ? record.body : "";
  return {
    text: original || shown,
    senderName: typeof record.sender_name === "string" ? record.sender_name : "Participant",
    senderRole: typeof record.sender_role === "string" ? record.sender_role : "",
    threadId: typeof record.thread_id === "string" && /^[0-9a-f-]{36}$/i.test(record.thread_id) ? record.thread_id : "",
  };
}

async function auditFiles(
  supabase: Awaited<ReturnType<typeof createClient>>,
  data: unknown,
): Promise<AuditFile[]> {
  const record = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  const files: AuditFile[] = [];
  for (const item of attachments) {
    const path = item && typeof item === "object" && "storage_path" in item ? String(item.storage_path) : "";
    if (!safeMessageFilePath(path)) continue;
    const described = describeAttachment(path);
    const signed = await supabase.storage.from("message-files").createSignedUrl(path, 60 * 60);
    files.push({
      name: described.name,
      typeLabel: described.typeLabel,
      kind: described.kind,
      url: signed.data?.signedUrl ?? null,
    });
  }
  return files;
}
