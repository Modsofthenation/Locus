/** jsdom has no text layout. The code editor measures text, and would throw without a size. */
if (typeof Range !== "undefined") {
  const rect = { left: 0, right: 7, top: 0, bottom: 18, width: 7, height: 18, x: 0, y: 0 };
  const box = { ...rect, toJSON: () => rect } as DOMRect;
  Range.prototype.getBoundingClientRect = () => box;
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
}
