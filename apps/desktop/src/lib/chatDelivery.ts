// Only an explicitly restored draft may reuse a delivery key. Avoid retaining file data.
export type ChatRetry = { key: string; hash: string; expires: number };
const failures = new WeakMap<object, ChatRetry>();
export function retryFor(error: unknown) {
  return error instanceof Error ? failures.get(error) : undefined;
}
async function digest(body: string) {
  if (!globalThis.crypto?.subtle) return "";
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body))),
  ).join(".");
}
export async function deliverChat<T>(
  id: string,
  body: string,
  post: (key: string) => Promise<T>,
  retry?: ChatRetry,
) {
  const payload = id + "\n" + body;
  const key =
    retry && retry.expires > Date.now() && retry.hash === (await digest(payload))
      ? retry.key
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
  try {
    return await post(key);
  } catch (error) {
    if (error instanceof Error) {
      const hash = await digest(payload).catch(() => "");
      if (hash) failures.set(error, { hash, key, expires: Date.now() + 240000 });
    }
    throw error;
  }
}
