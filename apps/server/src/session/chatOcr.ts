import { execFile } from "node:child_process";
import { sniffImageBase64 } from "@locus/shared";
export async function chatOcr(base64: unknown) {
  if (
    typeof base64 !== "string" ||
    base64.length > 12_000_000 ||
    !["image/png", "image/jpeg", "image/webp"].includes(sniffImageBase64(base64) ?? "")
  )
    throw Error("Choose a PNG, JPEG or WebP under 9 MB.");
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "tesseract",
      ["stdin", "stdout"],
      { timeout: 25000, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, out) => {
        if (err)
          reject(
            Error(
              err.code === "ENOENT"
                ? "Local OCR requires Tesseract on the server."
                : "Could not read the screenshot.",
            ),
          );
        else resolve(out.trim());
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(Buffer.from(base64, "base64"));
  });
}
