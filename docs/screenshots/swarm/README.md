# Live swarm walkthrough

These Chromium screenshots use simulated sessions and tool calls. The history example contains 5,000 events.

## Timeline

Choose a session and category to narrow the track and list together. Red markers indicate failures or overlapping edits. Select a marker, drag the slider or use Previous and Next to move between timestamps. First error jumps to the earliest matching failure. Latest returns to the newest activity.

![Timeline with separate filters, playback controls, and event rows](timeline.png)

<details>
<summary>Failures in a narrow window</summary>

![Timeline filtered to failed events](narrow.png)

</details>

## Hive

Hover to identify a run or select it to keep the details open. Use the arrow keys and Enter on the canvas to do the same with a keyboard. The selected animation rate applies even when the pointer leaves the hive.

![Hive with active runs and a roster](hive.png)

## Network

Follow handoffs between agents. The list below the graph identifies shared edits. Selecting a run opens its details beside the map.

![Handoffs and shared edits](network.png)

## Workspace

Inspect the files each run touched this turn. Shared edits appear first. Dense relationships switch to a grouped list so the paths remain readable.

![Files by run and workspace](workspace.png)

## Focus

Choose one run to see its tool calls, related runs and shared edits.

![A selected run and its neighbours](focus.png)

## Race

Choose a group of parallel attempts to compare test outcomes, edited files and spend.

![Three attempts in one race](race.png)

## Events

Scan recent activity with the newest entries first. Select a session name to open it. Earlier events loads more history.

![Recent activity grouped into readable rows](events.png)

## Team

Queue tasks for a Swarm team. Set dependencies, reserve files and limit parallel work before starting dispatch. Leaving Team pauses new assignments.

![Team with two queued tasks](team.png)
