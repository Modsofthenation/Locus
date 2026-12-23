# Product focus (proposal, December 2026)

**Status: proposal.** Nothing in the app changes until this is accepted. It exists so that "should we build X?" has an answer.

## The one thing

**Locus is the best place to run several coding agents at once on hardware you own, and to keep the attempt that works.**

One task goes to two to eight agents (any mix of Claude Code, Codex CLI, Cursor CLI, Kiro CLI and API models), each in its own worktree or container. Locus shows the attempts side by side, re-runs their tests, ranks them on evidence, merges the winner and cleans up the rest. Code, keys and disks stay on your machine.

Hosted agents can't do this: they run one attempt, on someone else's computer. It already works in Locus today (Board, Compare, Rank, Pick this one). This proposal makes it the thing that is fastest, most reliable and most polished.

## Core, supporting and Labs

| Tier | Areas | What it means |
| --- | --- | --- |
| **Core** | Agents on Host, Docker and VM · worktrees and **Run in parallel** · Board, Compare, Rank, Merge, Discard · turn summary, Review changes, Undo · CLI agent providers · setup and the sample task | Polish, speed and reliability come here first. Every change keeps the core loop eval green. Regressions block a release. |
| **Supporting** | Codebase (PR and issue inbox → start agents) · Projects (coordinator spawning members) · Reviews and the Slack reviewer · Automations · Brain · Settings | Kept healthy. They feed work into the core loop or review what comes out of it. New work here should make the core loop better. |
| **Labs** | Design · Games (Unity, Godot, Unreal) · Assets · Android · IDE · Board canvas · Swarm · Grafana · Docker tab · Phone | Off the default rail, behind **Settings → Labs** or as plugins (`docs/integration-plugins.md`). They keep working and keep their tests, but they get no new surface area until the core targets below are met. |

## Targets (measured, not felt)

The keyless **core loop eval** (`apps/server/src/evals/coreLoop.eval.test.ts`, nightly in `harness-smoke.yml`) and the model **benchmark** (`benchmark.yml`) give the numbers.

| Metric | Source | Target |
| --- | --- | --- |
| `main` CI | `ci.yml` | Green, and a required check on `main` |
| Core loop eval | nightly report | Passes every night; no stage regresses more than 2× week over week |
| Fan-out to three Host attempts ready | `fanout` stage | Under 1 s on the CI runner |
| Merge the picked attempt | `merge` stage | Under 0.5 s |
| Built-in benchmark pass rate | `benchmark.yml` | At or above `apps/server/bench/benchmark-baseline.json`, run weekly |
| Slack reviewer recall and precision proxy | `benchmark.yml` (reviewer eval) | Each within `maxDrop` of `apps/server/bench/reviewer-eval-baseline.json`, run weekly |
| Game eval mean score | `benchmark.yml` (game eval) | Within `maxDrop` of `apps/server/bench/game-eval-baseline.json`, run weekly |
| First-run to merged sample fix | setup wizard → sample task → Merge | Under 3 minutes with a key, no Docker |

## Rules of thumb

1. A new top-level area starts in Labs.
2. A Labs area moves up only when people use it and it feeds the core loop.
3. When a core metric is red, fixing it comes before feature work.
4. The README leads with the core loop. Labs areas get one line each and a link to their guide.

## What accepting this would change

- ~~Add **Settings → Labs** and move the Labs areas off the default rail (existing pinned layouts keep working).~~ Done: `apps/desktop/src/lib/labs.ts`. New installs start with Labs off; installs already using a Labs area keep it on.
- ~~Rewrite the top of the README around the core loop, with Labs areas linked out.~~ Done: Labs areas are one line each in the README, with the detail in [labs.md](labs.md).
- ~~Measure first launch to merged sample fix.~~ Done: `<dataDir>/first-run.json` and `GET /api/first-run`; Compare shows the total after a sample pick. Collecting it across installs still needs opt-in telemetry.
- Make `ci` a required status check on `main`.
- Unblock the weekly benchmark: its scheduled runs are refused by the GitHub Actions budget before they start.
