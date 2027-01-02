/**
 * What is kept of one document, over the stores it is kept in: marks, record, conversation, unsent words, a running
 * checklist, and where it was left (61.0).
 */
import { followChat } from "../chat/persist";
import { restoreChecklistTask } from "./checklist-task";
import { loadDrafts } from "./drafts";
import { fileIdentity } from "./file-identity";
import { followFindingContent } from "./finding-store";
import { followMarkContent } from "./mark-store";
import { followPlace } from "./recent-files";

/**
 * The open document's file was saved again: everything kept of it is found by the new content from now on, whenever the
 * file itself is read again. That waits for an answer being written, and the file renamed meanwhile opened with
 * nothing. Returns the new fingerprint, or "" when the file is not there to be read.
 */
export async function followContent(path: string, known?: string): Promise<string> {
  const identity = known ?? (await fileIdentity(path));
  if (!identity) return "";
  await Promise.allSettled(
    [followMarkContent, followFindingContent, followChat, loadDrafts, restoreChecklistTask, followPlace].map(async (follow) => follow(path, identity)),
  );
  return identity;
}
