const imageExtensions = new Set(["jpg", "jpeg", "png", "webp", "gif"]);

export type AttachmentKind = "image" | "file";

export type AttachmentDescription = {
  name: string;
  kind: AttachmentKind;
  typeLabel: string;
};

/** The stored object name is the only filename the conversation has. */
export function describeAttachment(storagePath: string): AttachmentDescription {
  const name = storagePath.split("/").filter(Boolean).pop() || "file";
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (imageExtensions.has(extension)) {
    const typeLabel =
      extension === "jpg" || extension === "jpeg"
        ? "JPEG image"
        : extension === "png"
          ? "PNG image"
          : extension === "webp"
            ? "WebP image"
            : "GIF image";
    return { name, kind: "image", typeLabel };
  }
  if (extension === "pdf") return { name, kind: "file", typeLabel: "PDF" };
  return { name, kind: "file", typeLabel: extension ? `${extension.toUpperCase()} file` : "File" };
}

export function canDeleteParticipantMessage(senderName: string): boolean {
  return senderName !== "You" && senderName !== "Pickuply";
}

export function attachmentsForMessage<T extends { messageId: string | null }>(files: T[], messageId: string): T[] {
  return files.filter((file) => file.messageId === messageId);
}

export function safeMessageFilePath(storagePath: string): boolean {
  return /^[0-9a-f-]{36}\/[A-Za-z0-9._-]+$/i.test(storagePath);
}

export function deleteMessageError(message: string): string {
  if (message.includes("already deleted")) return "That message is already deleted.";
  if (message.includes("admin required")) return "Only an admin can delete a message.";
  if (message.includes("customer or driver")) return "Only a customer or driver message can be deleted.";
  if (message.includes("not found")) return "That message was not found.";
  return "That message could not be deleted.";
}
