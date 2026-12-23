const PATHS = {
  select: "M5 3l14 8-6 1.6L10 19z",
  pan: "M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-1V5a1.5 1.5 0 0 1 3 0v6m0-4.5a1.5 1.5 0 0 1 3 0V14c0 4-2 7-6 7-3 0-4.5-1.5-6-4l-2-3.5a1.5 1.5 0 0 1 2.6-1.5L8 14",
  sticky: "M4 4h16v10l-6 6H4zM14 20v-6h6",
  text: "M5 7V5h14v2M12 5v14M9 19h6",
  shape: "M4 11h9v9H4zM16.5 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z",
  draw: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  connector: "M4 18h7V6h9M16 2l4 4-4 4",
  frame: "M7 3v18M17 3v18M3 7h18M3 17h18",
  comment: "M4 5h16v11H11l-5 4v-4H4z",
  table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14",
  timeline: "M4 6h9M8 12h11M5 18h7",
  mermaid: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  card: "M4 6h16v12H4zM8 6v12M11 10h6M11 14h4",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01",
  run: "M7 4l12 8-12 8z",
  ask: "M12 3l2 6.5L20.5 12 14 14.5 12 21l-2-6.5L3.5 12 10 9.5z",
  tidy: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  align: "M4 3v18M8 6h12v4H8zM8 14h7v4H8z",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  unlock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2",
  outline: "M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01",
  present: "M3 4h18v12H3zM12 16v4M8 20h8",
  undo: "M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6",
  redo: "M15 7l5 5-5 5M20 12H10a6 6 0 0 0-6 6",
  map: "M4 5h16v14H4zM12 12h6v5h-6z",
  done: "M5 12.5l4.5 4.5L19 7",
  dash: "M3 12h4M10 12h4M17 12h4",
  arrow: "M4 12h15M14 7l5 5-5 5",
  route: "M4 18c10 0 6-12 16-12",
  duplicate: "M9 9h11v11H9zM5 15H4V4h11v1",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  ink: "M4 16c3-8 5-8 6-3s3 4 4 0 3-5 6-3",
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
} as const;

export type BoardIconName = keyof typeof PATHS;

export function BoardIcon(props: { name: BoardIconName; size?: number }) {
  const size = props.size ?? 18;
  return (
    <svg
      className="board-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={props.name === "more" ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}
