async function dataUrl(url: string) {
  if (url.startsWith("data:")) return url;
  // Only this design's own files. Other hosts would refuse, or learn about the draft.
  if (!url.startsWith(location.origin + "/api/sessions/")) return undefined;
  const reply = await fetch(url).catch(() => undefined);
  if (!reply?.ok) return undefined;
  const blob = await reply.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? Error("Could not read an image"));
    reader.readAsDataURL(blob);
  });
}

// Rasterize a static subtree without executing design scripts or asking a
// remote screenshot service to load the draft.
export async function rasterize(node: HTMLElement, maxPixels = 16000000) {
  const rect = node.getBoundingClientRect();
  const body = node.localName === "body";
  const width = Math.ceil(rect.width),
    height = Math.ceil(body ? Math.max(rect.height, node.scrollHeight) : rect.height);
  if (!width || !height || width * height > 32000000)
    throw Error("Select a smaller, visible layer to capture");
  const view = node.ownerDocument.defaultView!;
  const cache = new Map<string, Promise<string | undefined>>();
  const inline = (url: string) => {
    if (!cache.has(url)) cache.set(url, dataUrl(url));
    return cache.get(url)!;
  };
  const originals = [node, ...node.querySelectorAll<HTMLElement>("*")];
  let clone = node.cloneNode(true) as HTMLElement;
  const children = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  for (const [i, el] of children.entries()) {
    const css = view.getComputedStyle(originals[i]);
    if (!el.style) continue;
    for (const prop of css) {
      let value = css.getPropertyValue(prop);
      for (const [match, url] of Array.from(value.matchAll(/url\("([^"]+)"\)/g))) {
        const data = await inline(url);
        value = value.replace(match, data ? 'url("' + data + '")' : "none");
      }
      el.style.setProperty(prop, value);
    }
    el.style.outline = "none";
    el.style.animation = "none";
    el.style.transition = "none";
    el.removeAttribute("srcset");
    if (el.getAttribute("src")) {
      const original = originals[i] as HTMLImageElement;
      const data = await inline(original.currentSrc || original.src || "");
      if (data) el.setAttribute("src", data);
      else el.removeAttribute("src");
    }
  }
  if (body) {
    const page = node.ownerDocument.createElement("div");
    page.style.cssText = clone.style.cssText;
    const root = view.getComputedStyle(node.ownerDocument.documentElement).backgroundColor;
    if (/^(transparent|rgba\(0, 0, 0, 0\))$/.test(page.style.backgroundColor))
      page.style.backgroundColor = /^(transparent|rgba\(0, 0, 0, 0\))$/.test(root) ? "#fff" : root;
    page.append(...clone.childNodes);
    clone = page;
  }
  clone.style.margin = "0";
  clone.style.position = "static";
  clone.style.transform = "none";
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '"><foreignObject width="100%" height="100%">' +
    new XMLSerializer().serializeToString(clone) +
    "</foreignObject></svg>";
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}
export async function exportSelection(node: HTMLElement, name: string) {
  const canvas = await rasterize(node);
  const a = document.createElement("a");
  a.href = canvas.toDataURL();
  a.download = name + ".png";
  a.click();
}
/** PNG of the draft as base64, small enough for the inline-edit route. */
export async function draftScreenshot(doc: Document) {
  for (let pixels = 4000000; pixels > 200000; pixels /= 2) {
    const png = (await rasterize(doc.body, pixels)).toDataURL("image/png").split(",")[1];
    if (png.length < 5500000) return png;
  }
  throw Error("This board is too detailed to capture. Select a section instead.");
}
