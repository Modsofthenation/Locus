// IndexedDB stores structured File values without expanding them into base64 strings.
let opening: Promise<IDBDatabase> | undefined;
function db() {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("locus-chat-attachments", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("drafts");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
export async function attachmentDraft(id: string, files?: File[]) {
  if (!globalThis.indexedDB) return [] as File[];
  const connection = await db();
  return new Promise<File[]>((resolve, reject) => {
    const tx = connection.transaction("drafts", files ? "readwrite" : "readonly");
    const store = tx.objectStore("drafts");
    const request = files
      ? files.length
        ? store.put(files, id)
        : store.delete(id)
      : store.get(id);
    tx.oncomplete = () => resolve(files ?? request.result ?? []);
    tx.onabort = () => reject(tx.error);
  });
}
