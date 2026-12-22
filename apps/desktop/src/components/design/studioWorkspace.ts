export type Artboard = {
  name: string;
  html: string;
  x: number;
  y: number;
  width: number;
  links: Record<string, number>;
};
export interface StudioWorkspace {
  source: string;
  boards: Artboard[];
  index: number;
  scale: number;
  revision: string;
}

// Use one transaction for the revision check and write so two windows cannot
// silently overwrite one another. Undo stacks and pending AI changes stay in memory.
export async function workspace(
  session: string,
  next?: StudioWorkspace,
): Promise<StudioWorkspace | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("locus.design-studio", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("workspaces");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<StudioWorkspace | undefined>((resolve, reject) => {
      const tx = db.transaction("workspaces", next ? "readwrite" : "readonly");
      const store = tx.objectStore("workspaces");
      const request = store.get(session);
      let result: StudioWorkspace | undefined;
      request.onsuccess = () => {
        result = request.result;
        if (!next) return;
        if ((result?.revision ?? "") !== next.revision) {
          reject(
            Error("Another window saved this design. Export your changes before reopening Studio."),
          );
          tx.abort();
          return;
        }
        result = { ...next, revision: crypto.randomUUID() };
        store.put(result, session);
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? Error("Unable to save Studio workspace"));
    });
  } finally {
    db.close();
  }
}

export function removeBoard<T extends Artboard>(boards: T[], index: number) {
  return boards
    .filter((_, i) => i !== index)
    .map((board) => ({
      ...board,
      links: Object.fromEntries(
        Object.entries(board.links)
          .filter(([, target]) => target !== index)
          .map(([id, target]) => [id, target > index ? target - 1 : target]),
      ),
    }));
}
