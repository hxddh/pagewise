/**
 * What versions before 59.0 wrote in the plain of encrypted PDFs: pages read by a vision model, section maps, and the
 * first lines of a page in a conversation. A document's goes when it is opened; that of the others once, when the app
 * is idle after the update, for a document nobody opens again would keep it. Only Rust can say which are encrypted,
 * from the files as they are now: what was read from one that is gone, or changed since, stays until it is opened.
 */
import { chatsWithPages, clearChatPages } from "../chat/persist";
import { encryptedCleared, forgetIndexedDoc, indexedDocs, noteEncryptedCleared } from "./index-store";
import { invokeCmd } from "./invoke-cmd";
import { forgetStoredMap, storedMaps } from "./section-map-store";

/** Of one document. Its conversation is seen to as it is read (`loadChat`). */
export async function clearStored(path: string, identity?: string): Promise<void> {
  await Promise.all([forgetIndexedDoc(path, identity), forgetStoredMap(path, identity)]);
}

export async function clearEncrypted(): Promise<void> {
  try {
    if (await encryptedCleared()) return;
    const held = [...(await indexedDocs()), ...(await storedMaps()), ...(await chatsWithPages())];
    const files = [...new Map(held.map(({ path, identity }) => [`${identity} ${path}`, { path, identity }])).values()];
    const encrypted = files.length > 0 ? await invokeCmd<(boolean | null)[]>("encrypted_files_cmd", { files }) : [];
    for (const [i, { path, identity }] of files.entries()) {
      if (!encrypted[i]) continue;
      await clearStored(path, identity);
      await clearChatPages(path);
    }
    await noteEncryptedCleared();
  } catch {
    // The next start tries again.
  }
}
