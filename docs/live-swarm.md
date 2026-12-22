# Live swarm

Open **Home** and run the sample race to explore the views. The hive and roster stay live while you inspect history. The stats strip covers the entire swarm. The folder, model, status, attention and race filters narrow the hive and roster.

## Follow a run

- **Hive** shows current work. Drag to pan, use the zoom controls and click the percentage to reset. Arrow keys and Enter select a run. Double-click opens its chat. The FPS menu limits active animation to 30 or 60 frames per second. Idle animation slows down and the system reduced-motion setting takes priority.
- **Network** shows recent handoffs and overlapping edits. Select an endpoint to inspect it. The hive draws up to twelve message links and twelve edit pairs, prioritising pinned runs. The list includes the remaining relationships.
- **Workspace** groups paths reported by tools. A shared edit means multiple agents worked on a path in the same host folder this turn. It does not prove a merge conflict. Shell commands may change files without reporting paths.
- **Focus** keeps a selected run and its neighbours in view. Change the selection with the run picker.
- **Events** lists tool starts, completions, failures, approval requests, messages and turns. Select the session or activity to pin a live run or open an older conversation.

The hive uses pulses for thinking, expanding rings for tests and warnings, and moving dots for reads and writes. A partial arc shows context remaining. A slow tool can also trigger a stall warning if the configured interval passes without progress. Reported tool activity resets the silence timer. Some tools do not send heartbeats.

## Dismiss waiting runs

Select **×** beside a run that needs you to hide it, or **Dismiss all** in the full-screen banner. **⋯ → Dismiss waiting** does the same outside full screen. Dismissing applies to this device and resolves nothing: approvals and questions stay open in the chat, and a job run keeps its status. A new stop or a new run shows up again. **⋯ → Restore dismissed** brings hidden runs back. Home's **Needs you** list shares these dismissals.

## Compare attempts

**Race** groups related attempts by their comparison group. A first passing test command is evidence about that command alone. Check the latest result, repeated failures, edited files and estimated spend before choosing. For worker groups, **Live diffs** refreshes changes every five seconds while open and flags identical nonempty diffs. **Compare attempts** opens the existing comparison board. **Stop all attempts** asks for confirmation and stops the running chats in the selected group.

## Coordinate teammates

**Team** works with existing Swarm sessions in one project. Competitive sessions cannot join the queue or use the Swarm team tools.

1. Select a team. Add tasks in dependency order. Choose an owner or allow automatic assignment to an idle teammate.
2. Optionally reserve one path per task. Use the same relative path spelling throughout the queue. Other queued tasks with that path wait until review is accepted. This is advisory coordination inside the queue. It cannot lock files against shell commands, other windows or independent work.
3. Set parallelism and a spending threshold. A positive threshold pauses new assignments when estimated team spend, including previous turns, reaches the threshold or reported usage cannot be priced. Running turns can still spend more. Zero disables this check.
4. Add shared findings for subsequent assignments. Select **Start dispatch** to send tasks as chat turns. If enabled, one retry can go to a different teammate after a session error. Check partial edits before requeuing a blocked task.
5. Verify the result before selecting **Accept** to release dependent work. Leaving Team pauses new assignments. Reselect the team after navigating away to recover the plan in the same window. Reloading the app clears plans. Sent chat turns persist independently.

## Replay an investigation

**Timeline** shows up to 5,000 recent events. Choose a session, scrub the markers, jump to the first error or play at 1×, 2×, 5× or 10×. The summary shows the last recorded event per session at the cursor. Playback reconstructs activity from available messages and metadata. It never executes tools or restores files.

The optional local SQLite archive is off by default. Select 1, 7 or 30 days to retain event metadata across transcript changes. The journal records recent activity on session saves and prunes on access, keeping up to 50,000 events. It stores identifiers, timestamps, categories and states. Paths shown in the UI come from current sessions. Turning the archive off clears the journal. Existing chats still supply history.

**Export anonymous JSON** saves relative time, numeric participant aliases, event categories and states for the selected session scope. The export omits paths, absolute timestamps, tool inputs, outputs and message contents. The separate WebM recording captures visible canvas labels.
