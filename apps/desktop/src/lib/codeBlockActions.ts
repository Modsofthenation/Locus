/** Shared by rendered Markdown in chat and the workspace. */
export function handleCodeBlock(target: EventTarget | null) {
  const expand = (target as HTMLElement | null)?.closest(".md-expand-code");
  if (expand) {
    const on = expand.closest(".md-code-wrap")?.classList.toggle("expanded-code");
    expand.textContent = on ? "Collapse" : "Expand";
    expand.setAttribute("aria-expanded", String(!!on));
    return;
  }
  const btn = (target as HTMLElement | null)?.closest(".md-copy");
  if (!btn) return;
  const pre = btn.closest(".md-code-wrap")?.querySelector("pre");
  const text = pre?.textContent ?? "";
  if (!text) return;
  void (navigator.clipboard?.writeText(text) ?? Promise.reject())
    .then(
      () => {
        btn.textContent = "Copied";
      },
      () => {
        btn.textContent = "Copy failed";
      },
    )
    .finally(() =>
      setTimeout(() => {
        btn.textContent = "Copy";
      }, 1800),
    );
}
