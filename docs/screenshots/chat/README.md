# Desktop chat walkthrough

These Chromium screenshots use sample desktop sessions, tool results and simulated provider responses. Earlier screenshots document the rest of the workflow and may show older layouts.

## Working with a reply

Select text in an assistant message to quote it, copy it, draft a change or ask a separate question. **Ask separately** opens a Solo discussion with the excerpt. Review the text and model before starting. **Ask a follow-up** adds the previous answer to the question. The main draft stays in place.

**Explore reply** opens a second opinion, debate, security and performance review, or consensus discussion. Review the quoted answer, models and estimated initial input price before starting. **Include evidence** lets you preview and select the original request, recorded patches, check output or visible dialogue through that reply. The selected providers receive those excerpts when you start. Inspect logs and code for sensitive information. Later rounds, instructions and output cost extra.

**Keep beside draft** saves the question, selected evidence and replies on this device for ordinary chats. Temporary chats keep the report in memory until you leave. Use the report to return to the original reply, investigate a finding, draft a fix or mark a reply resolved. The resolution mark is your assessment. **Dismiss report** removes the selected copy. **Read aloud** requires a local voice for the browser language.

Press Ctrl/⌘+Shift+R with part of a reply selected to quote it. Double-click the latest editable prompt to revise it. Expand long code blocks to read more without leaving the chat.

## Writing the next message

- Drag a workspace file, review hunk, message Copy control, Inbox chat or terminal selection button into chat. Inbox drops quote the latest visible assistant reply. Check the inserted text before sending. Preview or remove recognised excerpts above the composer.
- Ordinary text drafts are saved locally by default. Turning that setting off clears stored text drafts. Temporary text drafts stay in memory. Attachment recovery has its own setting.
- During a run, your send shortcut steers the current task. Alt+Enter queues a new task. After Stop, draft a resume request to ask the agent to check existing work first.
- For a rate limit with a recorded retry delay, choose **Retry automatically once** to retry when the countdown expires. Keep the error card mounted. Leaving the chat cancels the timer. Existing rewind confirmations still apply.

- Use **Answer style** to set the depth and omit pinned items for the next message. This affects what gets appended to the draft. Earlier messages can still contain the same information.
- Recent drafts holds up to eight text snapshots while you stay in the chat. Pausing for 1.2 seconds saves a snapshot in memory. Temporary chats skip this feature. Press ↑ in an empty composer for the previous prompt, or Alt+↑ and Alt+↓ to browse history.
- Try `@symbol:refresh` for a function or symbol, or type “the file you just edited” or “the failing test” to see suggested references. Choosing a suggestion inserts editable text.
- A warning appears when switching to a smaller estimated context window. Under **Context**, review the last recorded user message, the reported token breakdown and the outgoing draft. The provider can transform or shorten the conversation.
- During a turn, expand progress to inspect grouped work. Repeated failures, identical file operations and extended inactivity offer options to intervene. Drafting new guidance leaves it in the composer.

## Inspector shortcuts

| Section | Views |
| --- | --- |
| Chat | Inbox and Outline |
| Changes | Review, Files and Artefacts |
| Context | Context, Memory and Trust |
| Agents | Agents and Plan |
| Settings | Settings and Commands |

**Review** can draft an explanation for one hunk. **Artefacts** offers **Watch browser** for Docker sessions with browser support. In **Outline**, use the slider to compare the first and last screenshots of a request.

## Catch up and check the work

Open **Since you left** to read the most recent reply in the unread range, inspect failed checks or jump to a tool awaiting approval. Dismissing the recap leaves the **New** divider in place. The recap uses recorded events on this device.

In **Outline**, filter by event type or expand **Tasks and changes** to search by request or changed path. Steering stays with the original request. Review reply excerpts and possible decisions, then use **Continue from here in draft** to prepare a follow-up in the current chat. The draft does not restore earlier files. When a task has multiple recorded screenshots, compare its first and last captures. These are chronological snapshots and may show different screens.

Open **Verification** below the latest result for the output of recognised test, type, lint, build and browser commands. Each distinct command shows its last result. A passing check becomes outdated if a recorded file write, patch or rename follows it or overlaps its run. Shell edits, external changes and unreported operations can escape detection. **Draft rerun** prepares a follow-up for you to review. A passing exit status only covers the command that ran. **Not run** means a suggested check has no recorded result. **Not applicable by default** means the request and changed extensions did not suggest that category. These suggestions can miss project-specific requirements. Select the test badge to see recorded commands. Hover a changed path for a short preview when patches are available.

New installations start in Conversation mode. Under **Context → Tool activity**, choose **Conversation**, **Balanced** or **Developer**. Existing Clean, Standard and Detailed preferences carry over. Failed calls and pending approvals expand for review.

## Draft follow-ups

- Select part of an answer and choose **Reply to selection**. Type `@message:receipt` to find recent messages containing “receipt”, `@commit:abc` to find possible commit IDs mentioned in chat, or `@branch` to reference the session branch. Review the inserted text before sending.
- In **Memory**, open **Current understanding** to draft a summary. Correct the proposed goal, decisions and outstanding work, then choose where to save it or add it to the draft. Temporary chats have no Memory view.
- In **Agents**, expand **Completed reports** to compare the selected chats and check for overlapping paths. **Draft peer review** copies the current answer to another agent’s editor. **Reuse changes** lets you add individual hunks to the current draft. Neither action sends a message or modifies files until you proceed.

## Reviewing repeated edits

Consecutive successful single-file edits share a summary. Expand the summary for the original tool calls in order, or expand a file to inspect its patches. Copy uses the full path even when the workspace prefix is hidden.

![Six edits grouped into three file rows](84-grouped-edits.png)

Choose an edit to see its diff and line counts. The file row adds up all reported patches, so a line changed twice can count twice.

![The second of three edits to session.ts](85-edit-history.png)

## Chat in smaller windows

Queued prompts scroll above the composer. Stop, Queue and Steer now stay within reach during a turn.

![Two queued prompts above the running turn controls](83-queued-prompts.png)

| Compose | Message actions | All chats |
| --- | --- | --- |
| ![Keep editing or discard unsaved edits](80-compose-edits.png) | ![A scrollable excerpt and a two-column grid of actions](81-message-actions.png) | ![Chat previews with provider and model names](82-chat-previews.png) |
| Press Escape to review unsaved edits. Press it again to keep editing. | Tab to the excerpt to scroll it with the keyboard. | Browse recent messages or search to jump to a match. |

## Conversation header

Edit the title in the workspace header. The branch menu opens conversation navigation. Search, focus mode, the inspector and commands sit beside it when there’s room.

![Chat tools beside the session title and status](78-shared-header.png)

On narrow screens the tools move below the title. Focus mode shows the title inside chat while the workspace header is hidden.

![Compact toolbar on a narrow screen](79-compact-header.png)

## Chat inspector

Use the icon rail to switch views. Expand the panel for more room. The panel keeps its width when you switch tabs.

<details>
<summary>Inbox</summary>

Search for conversations, filter by status or select several chats to move or archive them together.

![Inbox in the chat inspector](66-inbox.png)

</details>

<details>
<summary>Outline</summary>

Jump to a prompt, change or decision. Open Bookmarks for messages you saved.

![Outline in the chat inspector](67-outline.png)

</details>

<details>
<summary>Context</summary>

Inspect token use, mention changed files and choose excerpts to export or summarise.

![Context in the chat inspector](68-context.png)

</details>

<details>
<summary>Trust</summary>

Check permissions and tool activity against the agent’s report.

![Trust in the chat inspector](69-trust.png)

</details>

<details>
<summary>Files</summary>

Open a file by name. Diff shows its changes and Mention adds its full path to your draft.

![Files in the chat inspector](70-files.png)

</details>

<details>
<summary>Review</summary>

Tick a hunk to mark it reviewed. Staging is a separate action that prepares the change for a commit.

![Review in the chat inspector](71-review.png)

</details>

<details>
<summary>Artefacts</summary>

Preview snippets, inspect the code and switch between earlier versions.

![Artefacts in the chat inspector](72-artefacts.png)

</details>

<details>
<summary>Agents</summary>

Compare answers, open separate chats or see a shared timeline. Agent panels stack on smaller screens.

![Agents in the chat inspector](73-agents.png)

</details>

<details>
<summary>Plan</summary>

Set a budget, assign tasks and review dependencies before approving work.

![Plan in the chat inspector](74-plan.png)

</details>

<details>
<summary>Memory</summary>

Choose where to save a note. Add it to a draft when you want to share it with a model.

![Memory in the chat inspector](75-memory.png)

</details>

<details>
<summary>Settings</summary>

Change sending shortcuts, reading preferences and chat behaviour. Export the conversation at the bottom.

![Settings in the chat inspector](76-settings.png)

</details>

<details>
<summary>Commands</summary>

Search the available actions and press Enter to run the first match.

![Commands in the chat inspector](77-commands.png)

</details>

## Live progress, summaries and change review

Expand the single progress line in the composer to see tool timings and task details.

![One live progress line in the composer](61-live-chat.png)

Scroll through commands while the inspector title and navigation stay in place.

![Commands scrolled to the bottom](62-inspector.png)

Choose a provider and model for the summary without changing the conversation model. The timer shows how long the request has been running. Cancel to try another model.

![Summary request using Anthropic in an OpenAI chat](63-summary.png)

Compare changed files in aligned columns. Follow-up suggestions sit below the review actions.

![Completed turn with file changes](64-changes.png)

Long paths shorten from the left to keep filenames visible on narrow screens.

![Change review on a narrow screen](65-changes-narrow.png)

## CLI providers and chat details

Roundtable starts with the current model and lists compatible enabled providers, including Kiro CLI, Claude Code and Codex CLI.

![Roundtable starts with the current model and lists compatible enabled providers, including Kiro CLI, Claude Code and Codex CLI.](57-roundtable.png)

On a narrow screen, scroll through assignments while keeping the mode buttons and actions in view.

![On a narrow screen, scroll through assignments while keeping the mode buttons and actions in view.](58-roundtable-narrow.png)

Compare current usage with the estimate including the unsent draft and reserved output.

![Compare current usage with the estimate including the unsent draft and reserved output.](59-context.png)

A running turn shows completed tool activity even before the first text arrives. The focused composer has a single rounded highlight.

![A running turn shows completed tool activity even before the first text arrives. The focused composer has a single rounded highlight.](60-progress.png)

## Find conversations

Pin favourite conversations, mute notifications or filter for agents that need attention.

![Pin favourite conversations, mute notifications or filter for agents that need attention.](47-inbox.png)

Use the inbox at a narrow width in the light theme.

![Use the inbox at a narrow width in the light theme.](56-phone.png)

## Inspect results and review changes

Check the original objective, permissions, tool activity and recorded tests alongside the agent’s report.

![Check the original objective, permissions, tool activity and recorded tests alongside the agent’s report.](48-trust.png)

Stage a tracked text hunk or confirm reversal of an unstaged change.

![Stage a tracked text hunk or confirm reversal of an unstaged change.](49-review.png)

Expand the inspector to compare both sides of a diff and write a review comment.

![Expand the inspector to compare both sides of a diff and write a review comment.](50-split.png)

## Coordinate work

Set up dependent implementation, review and test tasks. Assignments require approval.

![Set up dependent implementation, review and test tasks. Assignments require approval.](51-plan.png)

Approve a note for a chat, project or personal use. Notes stay on this device until you insert them in a draft.

![Approve a note for a chat, project or personal use. Notes stay on this device until you insert them in a draft.](52-memory.png)

## Compose and send

Preview workspace changes before inserting them into a draft.

![Preview workspace changes before inserting them into a draft.](55-references.png)

Configure the send delay, reading preferences, attachment recovery and command shortcut.

![Configure the send delay, reading preferences, attachment recovery and command shortcut.](53-settings.png)

Undo a delayed send while retaining the draft.

![Undo a delayed send while retaining the draft.](54-undo.png)

# Earlier interface

## The chat workspace

Use the title for navigation, the arrows for related branches and the rightmost menu for chat commands.

![Use the title for navigation, the arrows for related branches and the rightmost menu for chat commands.](33-conversation.png)

Start from a project prompt, a changed file or an existing conversation.

![Start from a project prompt, a changed file or an existing conversation.](41-empty.png)

Follow tool steps, task progress and queued prompts as the agent works.

![Follow tool steps, task progress and queued prompts as the agent works.](40-progress.png)

Read a response and open its data in a narrow light-theme pane.

![Read a response and open its data in a narrow light-theme pane.](44-mobile.png)

## Navigation and preferences

Jump to a prompt or file change in the inspector.

![Jump to a prompt or file change in the inspector.](34-outline.png)

Check remaining tokens, mention changed files and select excerpts for a summary.

![Check remaining tokens, mention changed files and select excerpts for a summary.](35-inspector.png)

Adjust text size, reading width and sending preferences, or export the conversation.

![Adjust text size, reading width and sending preferences, or export the conversation.](36-settings.png)

Press Ctrl or Command plus K while focused in chat to search actions.

![Press Ctrl or Command plus K while focused in chat to search actions.](39-commands.png)

## Interactive answers

Filter a CSV preview, sort by a column and compare values.

![Filter a CSV preview, sort by a column and compare values.](42-table.png)

Inspect the source with optional line numbers and wrapping.

![Inspect the source with optional line numbers and wrapping.](43-code.png)

Choose an option and add instructions to your draft. The form never sends automatically.

![Choose an option and add instructions to your draft. The form never sends automatically.](46-form.png)

## Working with several agents

Compare answers and file changes, then insert the preferred response or request a comparison.

![Compare answers and file changes, then insert the preferred response or request a comparison.](37-agents.png)

Follow agent messages and tool activity in chronological order.

![Follow agent messages and tool activity in chronological order.](38-timeline.png)

Pop out the split view to use another monitor, then dock it back in chat.

![Pop out the split view to use another monitor, then dock it back in chat.](45-popout.png)

## Compose and preview

Read the conversation with timestamps, model names and a summary of changed files.

![Read the conversation with timestamps, model names and a summary of changed files.](18-chat.png)

Expand a draft, save a template or reuse a previous prompt.

![Expand a draft, save a template or reuse a previous prompt.](22-compose.png)

Preview a Mermaid sequence diagram in the light theme. The renderer also supports state and entity relationship diagrams.

![Preview a Mermaid sequence diagram in the light theme. The renderer also supports state and entity relationship diagrams.](30-preview.png)

Check the token estimate, pin files and instructions, or generate an editable handover.

![Check the token estimate, pin files and instructions, or generate an editable handover.](23-context.png)

## Find and organise chats

Jump to a prompt, failure or pending approval.

![Jump to a prompt, failure or pending approval.](19-outline.png)

Search loaded history and filter by date, project, model or tag.

![Search loaded history and filter by date, project, model or tag.](21-search.png)

Use the first prompt as the title or assign a folder and tags.

![Use the first prompt as the title or assign a folder and tags.](31-organise.png)

Navigate a conversation with keyboard focus in a narrow pane.

![Navigate a conversation with keyboard focus in a narrow pane.](29-narrow.png)

## Branch and review

Choose a separate Git worktree for a local Host checkout or copy stored attachments through the selected message.

![Choose a separate Git worktree for a local Host checkout or copy stored attachments through the selected message.](32-branch.png)

Follow a branch back to its parent and compare answers.

![Follow a branch back to its parent and compare answers.](20-branches.png)

Inspect a file diff, add it to a draft or request an explanation. Reverting requires confirmation and affects the whole file.

![Inspect a file diff, add it to a draft or request an explanation. Reverting requires confirmation and affects the whole file.](27-diff.png)

Expand live tool activity while the agent works and manage queued instructions.

![Expand live tool activity while the agent works and manage queued instructions.](28-live.png)

## Run a roundtable

Choose the lead, number of rounds and optional estimated spending limit.

![Choose the lead, number of rounds and optional estimated spending limit.](24-debate.png)

Assign implementation and testing to separate models.

![Assign implementation and testing to separate models.](25-team.png)

Inspect independent reports and bring the lead’s synthesis into the composer. These answers are simulated.

![Inspect independent reports and bring the lead’s synthesis into the composer. These answers are simulated.](26-consensus.png)

## Direct a running agent

Use Steer now to change the current turn, or Queue to add a follow-up. The arrows change the order.

![Use Steer now to change the current turn, or Queue to add a follow-up. The arrows change the order.](13-steer.png)

Edit a queued prompt or hold it while other prompts run.

![Edit a queued prompt or hold it while other prompts run.](14-edit.png)

## Read and revisit a conversation

See the changed files and checks. Choose Check for regressions to draft a follow-up.

![See the changed files and checks. Choose Check for regressions to draft a follow-up.](01-overview.png)

Select part of a response and open the ••• menu.

![Select part of a response and open the ••• menu.](04-message.png)

Quote the selection and add a question before sending.

![Quote the selection and add a question before sending.](05-reply.png)

Jump back to a bookmarked message on this device.

![Jump back to a bookmarked message on this device.](02-bookmarks.png)

Use Ctrl+F or Cmd+F to find highlighted excerpts in messages and tool output.

![Use Ctrl+F or Cmd+F to find highlighted excerpts in messages and tool output.](03-search.png)

## Control context and tool details

Inspect draft size and references, exclude the focused file or change the activity view.

![Inspect draft size and references, exclude the focused file or change the activity view.](06-context.png)

Clean groups completed work into a short summary.

![Clean groups completed work into a short summary.](15-clean.png)

Detailed expands the commands and their output.

![Detailed expands the commands and their output.](08-details.png)

Edit a handover based on the current conversation before opening a fresh draft.

![Edit a handover based on the current conversation before opening a fresh draft.](07-handover.png)

## Branch, race and compare

Copy the visible conversation through a selected message. Branching uses the current workspace and does not restore earlier files.

![Copy the visible conversation through a selected message. Branching uses the current workspace and does not restore earlier files.](09-branch.png)

Choose another model to review a response and edit the review request.

![Choose another model to review a response and edit the review request.](10-review.png)

Run an earlier prompt on several models in isolated worktrees or Docker containers.

![Run an earlier prompt on several models in isolated worktrees or Docker containers.](11-race.png)

Send an excerpt to another agent’s composer for review.

![Send an excerpt to another agent’s composer for review.](16-transfer.png)

Check team activity and select completed answers.

![Check team activity and select completed answers.](12-team.png)

Review the combined draft before asking the agent to compare answers.

![Review the combined draft before asking the agent to compare answers.](17-compare.png)
