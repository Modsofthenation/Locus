// Rasterize the selected static subtree without executing design scripts or
// asking a remote screenshot service to load the draft.
export async function exportSelection(node: HTMLElement, name: string) {
  const rect = node.getBoundingClientRect();
  const width = Math.ceil(rect.width),
    height = Math.ceil(rect.height);
  if (!width || !height || width * height > 16000000)
    throw Error("Select a visible layer up to 16 megapixels");
  const clone = node.cloneNode(true) as HTMLElement;
  const children = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  const originals = [node, ...node.querySelectorAll<HTMLElement>("*")];
  for (const [i, el] of children.entries()) {
    const css = node.ownerDocument.defaultView!.getComputedStyle(originals[i]);
    if (!el.style) continue;
    for (const prop of css) {
      const value = css.getPropertyValue(prop);
      if (!value.includes("url(")) el.style.setProperty(prop, value);
    }
    el.style.outline = "none";
    el.style.animation = "none";
    el.removeAttribute("srcset");
    if (!el.getAttribute("src")?.startsWith("data:")) el.removeAttribute("src");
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
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  const a = document.createElement("a");
  a.href = canvas.toDataURL();
  a.download = name + ".png";
  a.click();
}
