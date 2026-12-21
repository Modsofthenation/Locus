import { swarmEvents, lastTestRun, type AgentSession, type SwarmEvent } from "@locus/shared";
import { pathsIn, toolLane, type SwarmRun } from "./agentSwarm";

export function reviewEvents(sessions: AgentSession[], archive: SwarmEvent[]) {
  const byId = new Map<string, SwarmEvent>();
  const ids = new Set(sessions.map((s) => s.id));
  function add(e: SwarmEvent) {
    if (ids.has(e.session)) byId.set(JSON.stringify([e.session, e.id, e.kind, e.state]), e);
  }
  for (const e of archive) add(e);
  for (const session of sessions) for (const e of swarmEvents(session)) add(e);
  const sorted = [...byId.values()].sort((a, b) => a.at - b.at).slice(-5000);
  // An overlap is observed tool time on the same host path, never an assertion of a merge conflict.
  const calls = new Map<string, { folder: string; paths: string[] }>();
  for (const s of sessions) {
    if (!s.hostDir) continue;
    for (const message of s.messages) {
      if (message.hidden) continue;
      for (const c of message.toolCalls ?? []) {
        if (
          c.approval === "denied" ||
          c.approval === "needed" ||
          c.error ||
          toolLane(c.name, c.arguments) !== "edit"
        )
          continue;
        calls.set(JSON.stringify([s.id, JSON.stringify([message.id, c.id])]), {
          folder: s.hostDir,
          paths: pathsIn(c),
        });
      }
    }
  }
  const active = new Map<string, Map<string, string>>();
  const result: SwarmEvent[] = [];
  for (const event of sorted) {
    result.push(event);
    if (event.kind !== "edit") continue;
    const key = JSON.stringify([event.session, event.id]);
    const call = calls.get(key);
    if (!call) continue;
    const peers = new Set<string>();
    for (const path of call.paths) {
      const file = JSON.stringify([call.folder, path]);
      const writers = active.get(file) ?? new Map<string, string>();
      if (event.state === "start") {
        for (const writer of writers.values()) if (writer !== event.session) peers.add(writer);
        writers.set(key, event.session);
      } else writers.delete(key);
      active.set(file, writers);
    }
    for (const peer of peers) result.push({ ...event, peer, kind: "overlap" });
  }
  return result.slice(-5000);
}

export function anonymousReplay(events: SwarmEvent[]) {
  const aliases = new Map<string, number>();
  const alias = (id: string) => {
    if (!aliases.has(id)) aliases.set(id, aliases.size + 1);
    return aliases.get(id);
  };
  return events.map((e) => ({
    ms: e.at - events[0]!.at,
    agent: alias(e.session),
    kind: e.kind,
    state: e.state,
    ...(e.peer ? { from: alias(e.peer) } : {}),
  }));
}

export function raceEvidence(s: AgentSession) {
  const failed = new Map<string, number>();
  const paths = new Set<string>();
  let first = Infinity;
  let latest = lastTestRun([]);
  for (const m of s.messages) {
    if (m.hidden) continue;
    for (const c of m.toolCalls ?? []) {
      if (toolLane(c.name, c.arguments) === "edit" && !c.error && c.approval !== "denied")
        for (const p of pathsIn(c)) paths.add(p);
      if (!c.finishedAt || (!c.result && !c.error && c.approval !== "denied")) continue;
      const test = lastTestRun([{ toolCalls: [c] }]);
      if (!test.command) continue;
      latest = test;
      if (test.state === "pass") first = Math.min(first, Date.parse(c.finishedAt));
      if (test.state === "fail") failed.set(test.command, (failed.get(test.command) ?? 0) + 1);
    }
  }
  return {
    first,
    latest,
    paths: [...paths].sort(),
    repeated: [...failed].filter(([, count]) => count > 1),
  };
}

export function neighbours(key: string, rows: SwarmRun[], links: { from: string; to: string }[]) {
  const keys = new Set([key]);
  for (const link of links) {
    if (link.from === key) keys.add(link.to);
    if (link.to === key) keys.add(link.from);
  }
  const selected = rows.find((r) => r.key === key);
  const paths = new Set(selected?.stats?.collisions?.map((hit) => hit.path));
  for (const row of rows)
    if (
      selected?.workspace &&
      row.workspace === selected.workspace &&
      row.stats?.collisions?.some((hit) => paths.has(hit.path))
    )
      keys.add(row.key);
  return keys;
}
