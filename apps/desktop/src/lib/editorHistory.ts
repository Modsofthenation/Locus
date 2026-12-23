export function remapWorkspacePath(path: string, from: string, dest: string): string {
  if (path === from) return dest;
  if (path.startsWith(`${from}/`)) return dest + path.slice(from.length);
  return path;
}

/** Rename keys of a per-file map in place, so undo history follows a renamed file or folder. */
export function remapPathKeys<T>(map: Map<string, T>, from: string, dest: string): void {
  for (const [path, value] of [...map]) {
    const next = remapWorkspacePath(path, from, dest);
    if (next === path) continue;
    map.delete(path);
    map.set(next, value);
  }
}
