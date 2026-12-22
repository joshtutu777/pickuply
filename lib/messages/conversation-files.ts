import { attachmentsForMessage } from "@/lib/admin/message-files";

export type ConversationFile = {
  id: string;
  messageId: string | null;
  name: string;
  kind: "image" | "file";
  typeLabel: string;
  url: string | null;
};

export function filesForMessage(files: ConversationFile[], messageId: string): ConversationFile[] {
  return attachmentsForMessage(files, messageId);
}

export function looseConversationFiles(files: ConversationFile[]): ConversationFile[] {
  return files.filter((file) => file.messageId == null);
}
