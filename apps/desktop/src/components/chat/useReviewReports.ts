import { useCallback, useState, useEffect } from "react";
import type { Report } from "./DiscussionReport";

const key = (id: string) => "locus.review." + id;
function valid(value: unknown, id: string): value is Report {
  const r = value as Report | null;
  return (
    r?.sessionId === id &&
    typeof r.question === "string" &&
    (!r.messageId || typeof r.messageId === "string") &&
    Array.isArray(r.answers) &&
    r.answers.length > 0 &&
    r.answers.every(
      (a) =>
        a &&
        typeof a.name === "string" &&
        typeof a.text === "string" &&
        typeof a.round === "number",
    ) &&
    (!r.resolved || Array.isArray(r.resolved))
  );
}
export function loadReports(id: string) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(id)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((r): r is Report => valid(r, id)) : [];
  } catch {
    return [];
  }
}

export function useReviewReports(
  id: string | undefined,
  temporary: boolean,
  error: (message: string) => void,
) {
  const [rows, setRows] = useState<Report[]>([]);
  const [index, select] = useState(0);
  useEffect(() => {
    select(0);
    setRows(id && !temporary ? loadReports(id) : []);
    if (id && temporary)
      try {
        localStorage.removeItem(key(id));
      } catch {
        error("Could not remove saved reviews.");
      }
  }, [id, temporary, error]);
  const reports = rows.filter((r) => r.sessionId === id);
  const save = useCallback(
    (next: Report[], active: number) => {
      if (!id) return;
      setRows(next);
      select(active);
      try {
        if (temporary || !next.length) localStorage.removeItem(key(id));
        else localStorage.setItem(key(id), JSON.stringify(next));
      } catch {
        error("Review changes are in memory only. Could not update local storage.");
      }
    },
    [id, error, temporary],
  );
  const clear = useCallback(() => save([], 0), [save]);
  return {
    reports,
    index,
    select,
    report: reports[index],
    keep: (r: Report) => {
      if (r.sessionId === id) save([r, ...reports], 0);
    },
    update: (r: Report) =>
      save(
        reports.map((v, i) => (i === index ? r : v)),
        index,
      ),
    dismiss: () =>
      save(
        reports.filter((_, i) => i !== index),
        0,
      ),
    clear,
  };
}
