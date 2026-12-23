# Labs

Areas outside the core loop: running several agents on one task, comparing their attempts, and merging the one that works ([product focus](product-focus.md)). They keep working and keep their tests, but get no new surface area until the core targets are met.

On a new install they stay out of the rail's **More** menu. Turn them on in **Settings → Labs**. An install that already uses a Labs area (pinned, has chats or boards in one, predates the slim rail, or runs in Swarm) keeps them on automatically. Pinned areas stay on the rail either way.

## Design

Composer first, then **Or start from** pills (Landing page, App dashboard, Slide deck, One-pager, Mobile screen). A linked repo on create is **read-only design context** — the agent reads UI and tokens and does not commit or open PRs. Chat plus a live HTML canvas (Desktop / Tablet / Phone, Comment, Export, **Promote to agent**). **Save variant** snapshots the live HTML; **Design systems** reuse a named palette across canvases (`locus design variant` / `locus design systems`). Promote writes `DESIGN.md` into a Vite + React, Next.js, Astro, or static scaffold. The Design sidebar shows a preview of each canvas. **Where** can be a LAN worker — the canvas is still `/workspace/index.html` on that bind-mount. Thin briefs get a short questionnaire before the first canvas. **Present** shows the prototype alone, full screen, for a review or demo; ← / → step through saved variants and Esc exits.

Web canvases (not Game, Assets or mobile) get a few more tools:

- **History** keeps up to 40 canvas steps per session (agent turns, palette, Tune, text edits, style and token changes) in `~/.locus/design-history/<session>.json`, so Undo / Redo survive a reload. Scrub the list to restore any step, or **Compare** it with the live canvas side by side or as a slider.
- **Zoom** (Responsive, Fit, 50–200%) and a custom width in px. **All** shows Desktop, Tablet and Phone side by side, scrolling together.
- **Inspect** shows the element's path, box model and computed styles. Edit a value to preview it, then **Apply** (written into a `data-locus-overrides` style block in `index.html`) or **Ask agent** to make the change in the source.
- **Checks** run in the canvas: contrast against WCAG AA, missing alt text, unlabelled fields and buttons, tap targets under 24px (44px on Phone), horizontal overflow, missing `lang` or `<title>`, skipped headings. Click one to highlight it; **Ask agent to fix** sends the list. The same list is added to the agent's Playwright check after each turn.
- **Tokens** edits the canvas's CSS custom properties and the palette, shows text contrast for the palette's pairs, and **Save as design system** reuses them elsewhere.
- **Comments** are threads: each is open or resolved. A pin is resolved by the agent when the turn after it changed the canvas, and only open pins go into the agent's prompt and `DESIGN.md`. Shift-click several elements in Comment mode to pin one note on all of them.

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/design_empty.png" alt="Design empty state"><br>Empty</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/design_workspace.png" alt="Design workspace"><br>Canvas</td>
</tr>
<tr>
<td align="center" valign="top" colspan="2"><img src="docs/screenshots/design_settings.png" alt="Design settings"><br>Settings</td>
</tr>
</table>

### Design studio

With a saved design open, choose **Studio** on the canvas toolbar. Studio edits a draft and leaves the canvas alone until you apply a board. Editing mode paints the session palette and loads images, fonts and stylesheets from the design's own files. It disables scripts, embedded frames and stylesheets from other sites. **Live preview** uses the isolated canvas runner to test inline scripts and the session palette on the selected board or at all three device widths. Return to editing mode to change the draft. Use the regular canvas for designs that require external modules or the dedicated HTTP preview. Designs built entirely by JavaScript may have no editable layers.

- Click a layer or right-click an element to select it. Shift-click adds more. Double-click a text layer to edit it in place: Enter saves, Esc cancels. Drag the move and resize controls or use **P** for padding and **M** for margins. Hold Alt to measure gaps or bypass snapping. Drop a PNG, JPEG or WebP on an image to replace it. Boards show the whole page, with `vh` units held to an 860 px window.
- Keyboard: Delete removes the selection, arrow keys nudge by 1 px (Shift for 10), Ctrl/Cmd+D duplicates, Ctrl/Cmd+C and V copy and paste after the selection, Enter edits text and Shift+Enter selects the parent.
- **Properties** shows rendered values, including those from stylesheets. Values set in Studio are highlighted and can be cleared. A colour drag is one undo step.
- Drag layer names to reorder. Drag artboard names to arrange boards. Hold Space and drag to pan, press F to fit, or open the command menu with Ctrl/Cmd+K. Choose **Link to** on an element, then **Prototype** to follow links between boards. Studio autosaves boards, links, zoom, the selected board and checkpoints to `~/.locus/design-studio/<session>.json`, so they follow the design to another browser. Drafts from earlier versions move over from browser storage the first time you open Studio. Wait for **Saved** before reloading. If two windows edit the same design, the second save is refused. Undo history and unaccepted suggestions are temporary. Deleting a board removes links to it.
- **Devices** previews three widths. The style scope applies CSS at phone widths below 600 px, tablet widths from 600 to 1023 px, or desktop widths from 1024 px. Text changes affect every size. The theme and test-content menus only affect the preview. Theme appearance depends on the page's styles.
- **Ask AI** sends the selected layers with their rendered styles and positions, the design tokens, the palette and your instruction to the session's inline-edit provider. With no selection the entire board is in scope, up to 48,000 characters. **Fix responsive layout** checks three widths first and only accepts changes tied to one screen size. **Explore 3 directions** makes three parallel requests. **Include a screenshot**, **Critique this board** and screenshot import need a vision model. The screenshot is drawn from the current draft and leaves out images from other sites.
- **Send to agent** applies the board and puts your instruction and the selected layers in the chat composer. Use it with CLI-only providers, which cannot run inline edits, and for boards too large for one request. Studio also offers it when an AI edit fails.
- **Checks** runs the canvas design checks on the draft, and a pending AI suggestion shows how many problems it fixes and adds. **Tokens** edits the board's own CSS variables. **Comments** lists the canvas pins and can pin the selection.
- Studio checks returned layer IDs, properties and AI locks before showing changes. Locks constrain Studio AI edits to the source properties in the chosen categories. Nearby content may still reflow. Manual edits are unrestricted. Ordinary agent turns receive lock guidance in the canvas snapshot. They can still edit the file directly. Studio flags changes inside previously locked elements on reopening. This check compares saved HTML and cannot detect visual changes from shared stylesheets. **Regenerate section** replaces the subtree and requires all affected layers to be unlocked. Use the comparison slider and dismiss individual fixes before **Apply selected**.
- Save named checkpoints for this design and reusable HTML components across designs (`~/.locus/design-components.json`). The latest 30 of each are kept. Components can depend on the source page's CSS. PNG export uses the static preview and may omit external resources.
- **Apply board** saves the active board as `index.html`, including Studio layer identifiers, locks and responsive rules. Studio closes and keeps the other boards. If another tool changes the canvas, reopen Studio to compare **Latest canvas** with the previous boards. Deleting the design deletes its Studio draft.

[Editing](screenshots/studio_editing.png) · [Saved boards](screenshots/studio_boards.png) · [Responsive layouts](screenshots/studio_devices.png) · [Interactive preview](screenshots/studio_live.png) · [Review with sample suggestions](screenshots/studio_review.png)

## Games

A rail next to Design for **playable web games**. **Build with** picks Web game, Unity, Godot, or Unreal before anything else. Same live `/workspace/index.html` canvas, chat, Comment, Export, and **Promote to agent**. Starters (Arcade, Platformer, Grid puzzle, Cards, Twin-stick, Match-3, Trivia, Tower defense, Racing, Maze, Juice, Hold-to-move, Mobile touch, Speedrun, Roguelike, Endless drive) require a real game loop, input, and a win/lose or score on the first draft. New game also has 2D / 3D and Hotseat chips, plus remixable one-sentence prompts (Vegas match-3, Saloon match-3, Recycle drop, City siege, Deep maze, Trivia night).

The toolbar has these controls:

- **Play** sends keys to the game. Esc exits. If a turn finishes while you play, your run keeps going and **New version ready** offers to load it. Loading starts at the room, wave or card you last started from the Studio panel.
- **Fix this** sends the run you just played: seed, stats, key presses and taps with their timing, errors, a screenshot, and an optional note. If the game crashes, a bar shows the error with **Fix error**.
- **Tune** has feel sliders, presets and the seed. Sliders change the running game without a restart. Knobs the game does not read are hidden, with a button that asks the agent to add them.
- **Share** has an Unlisted play link with a phone QR and a per-token scoreboard, pop-out, and Export zip (PWA + itch). The link keeps serving the version you shared until you choose **Share current version**, and **Turn off link** ends it. The zip has every file the game runs from, without Locus notes or tester feedback. On a touch screen, keyboard games opened from the link get on-screen buttons, which players can hide. The addresses work on your own network; to share further, see [Public play links](#public-play-links).
- **Tester feedback** lists the notes and scores people send from the play link. **Replay** runs their inputs on your current game, and **Fix this** sends their run to the agent. Notes are kept in the Locus data folder, not in the game.
- **Advanced** has Playtest, Fix from playtest, iterate chips (Soften / Crunch / Juice / Teach / Fail-state / Balance), Apply brief, Keep feel, Studio, reset / pause / replay, mute, clear save, touch sticks, gamepad, debug HUD, a 15s Record, Explore 3 loops and generate sprite/sheet/mesh/SFX.

After a turn changes the game, **Compare** replays your last run on the old and new versions side by side, and **Revert** puts the old files back (**Bring the change back** undoes that). This includes Three.js and Phaser games and their module files. Recorded runs hold key presses, taps and drags. Aiming with a mouse that is not pressed is not recorded. For games on this computer (Host and Docker), Revert also restores art and sound and removes files the turn added. Games on a remote worker get only scripts and content back, and the button says so.

Grow this into a project promotes to a Vite, Three.js, Phaser, or static scaffold. The Studio panel has six tabs. **Moments** pins the tape as a moment. **Builds** pins, plays, renames and deletes named builds with all their files; the build on the canvas cannot be deleted until you play another. **Balance** samples five seeds for up to 8 seconds each with a simple bot that plays the way the genre is played. **Controls** makes one key work as another. **Release** lists what a finished game needs, starting with the last bot playtest, with a **Fix** button for each miss. **Content** edits the rooms, waves, and deck the game loads: paint room tiles, set exits, items and the player start, and add, duplicate, reorder or remove rooms, waves, enemies and cards. Saving content changes only what you edited.

**Explore 3 loops** plays each direction in Chrome before ranking them, so one that crashes does not win. Without Chrome the ranking only reads the code, and says so.

### Public play links

**Share → Open to the internet** gives play links a public `https://` address through Tailscale Funnel. Tailscale must be installed and signed in on this computer, with Funnel allowed for your account.

- It is off until you turn it on. It applies to the play links of all your games, and works only while this computer is on.
- Only `/play` is reachable. Chats, settings and the rest of Locus are not. Locus refuses to turn it on if Tailscale already serves something else here, because that would become public too.
- Anyone with a link can play and post feedback. **Turn off link** ends one game's link; **Close to the internet** ends public access for all of them.

### Notes and files

A one-page `GDD.md`, living `GAME.md`, content JSON (`rooms.json` / `waves.json` / `deck.json`), and `.locus-game/last-run.json` ground the next turn. **Game styles** save tile, HUD, and juice. Asset kits (pixel / Three.js / Phaser / SFX) land under `vendor/`. Promote writes `GAME.md` and a Vite canvas, Three.js, Phaser, or static scaffold. Scores persist in `localStorage` key `locus-game`. Phone **More → Games** lists those canvases, with on-screen buttons and playtest results.

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/games_empty.png" alt="New game"><br>New game</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/games_workspace.png" alt="Games canvas"><br>Canvas</td>
</tr>
</table>

### Unity

The Games launcher supports **playable web games** and a **Unity** entry point. Unity projects stay listed under **Games**, with an Editor/preview panel beside the coding chat rather than being moved into Agents. Choose **Web game** to use the live HTML canvas, or **Unity** to launch a Host coding agent for a new or existing Unity project. For existing projects, select the actual Unity project directory as the Host workspace (containing `Assets/`, `Packages/manifest.json` and `ProjectSettings/ProjectVersion.txt`). For a new project, select a writable parent directory; the agent uses a locally installed Unity Editor to initialise a new child project. Unity Editor/Hub must be installed for project creation, importing, compiling, builds and playtesting. **Security:** Unity imports may execute project and package Editor code on the host. Only open trusted Unity projects; these batch operations are not a sandbox. Unity projects do **not** render inside the Games HTML preview; the launched coding agent is accessed through the agent workspace. **Unity Editor** controls in that agent can inspect scenes and hierarchy, create a scene, import/compile, run PlayMode tests, capture a scene camera to PNG, and build standalone Linux/Windows/macOS players. Jobs report Editor logs, test results, and errors; Unity Editor must be installed, and the project must be closed in the interactive Editor while batch jobs run. Camera capture needs a functional graphics context. Build modules and licensing depend on the local Unity installation. The agent preserves `.meta` GUIDs and existing project settings when editing. For playable previews, **Build / Preview → WebGL** compiles the Unity project with its WebGL support module and embeds the resulting real Unity player in a sandboxed browser frame. WebGL previews are interactive, but **not a live Editor Game View**: rebuild after edits to see changes. Scene capture also provides static camera renders when supported. Native Host agents and CLI agents can call `unity_editor` and `unity_result` to inspect, compile, run tests, capture, build and inspect results autonomously. Generated reports, screenshots and WebGL builds persist under `.locus-unity/runs/`; add `.locus-unity/` to the project's `.gitignore`.

### Godot Engine

The **Games → Godot** launch option works with Godot 4 GDScript projects and existing Godot 4 `project.godot` workspaces. Choose **Create project** and a writable Host parent folder to start a new playable game, or **Edit existing** and the project folder to modify one. Godot projects stay in Games alongside Unity and browser games.

The local Host coding agent can create or edit GDScript files, `.tscn` scenes, resources and project settings. Dedicated agent tools `godot_editor` and `godot_result` support headless **scene inspection**, **resource import/parsing**, **120-frame smoke runs**, **scene creation**, and **exporting** Web, Linux, Windows and macOS builds. Results and logs are saved under `<project>/.locus-godot/runs/<job-id>/`, and previous completed results are restored after a server restart.

For an interactive preview, configure a **Web** export preset and install Godot export templates, select **Export / Preview → Web**, and run the job. Locus displays the actual Godot HTML5 game in a sandboxed Games preview pane; this is a built player, **not a live native Godot Editor Game View**. Rebuild after code changes. Web previews support compatible single-threaded Godot 4 GDScript exports; C# and threaded/GDExtension Web exports are not supported in this integration. Godot 4's Web renderer has platform requirements.

**Prerequisites and safety:** Install a Godot 4 Editor executable on the Host and add it to `PATH` (as `godot4` or `godot`), or set `LOCUS_GODOT_PATH` to its full path. Configure export presets/templates for target platforms. C# projects require a Godot .NET Editor. Godot plugins and project scripts can execute on the Host during import and tests, so **only use trusted projects**. Commit source projects, not generated `.godot/` or `.locus-godot/` directories.

### Unreal Engine

The **Games → Unreal** launch option works with Unreal Engine 5 projects (C++ or Blueprint-only). Choose **New project** and a writable Host parent folder to have the agent scaffold a new child project, or **Open existing** and the folder that contains the `.uproject`. Unreal projects stay listed under **Games** with an Unreal Engine panel beside the coding chat.

Dedicated agent tools `unreal_editor` and `unreal_result` (and the matching panel buttons) run real engine operations on the Host: **Inspect project** (descriptor, matching engine install, modules, plugins, maps, default map — works even when no engine is found), **Compile** (the C++ `*Editor` target through UnrealBuildTool, then `CompileAllBlueprints`), **Run tests** (headless automation tests, filtered by test name, defaulting to the project name), **Run Python script** (a project `.py` run with the editor's Python scripting, for creating levels, actors and Blueprint assets — `.uasset`/`.umap` files are binary and are never edited as text) and **Package** (`RunUAT BuildCookRun` for Windows, Linux or macOS). Logs, automation reports and packaged builds are saved under `<project>/.locus-unreal/runs/<job-id>/`, and completed results are restored after a server restart.

**Prerequisites and safety:** Locus finds the engine that matches the project's `EngineAssociation` — Epic Games Launcher installs (`UE_5.x`), registered source builds, or a project inside a source engine tree. It never falls back to a different engine version, because opening a project in another version converts its assets. Set `LOCUS_UNREAL_ENGINE` to an engine root (the folder containing `Engine/`) to choose one explicitly. C++ projects need the platform toolchain Unreal requires (Visual Studio on Windows, Xcode on macOS, the bundled clang toolchain on Linux); Python scripts need `PythonScriptPlugin` enabled in the `.uproject`. There is no web preview: Unreal no longer exports to HTML5. Builds, commandlets and project plugins execute on the Host, so **only use trusted projects**, and close the interactive Unreal Editor while jobs run. Commit sources, not `Binaries/`, `Intermediate/`, `Saved/`, `DerivedDataCache/` or `.locus-unreal/`.

## Assets

A rail next to Games for **2D sprites and rigged 3D models**. **Build with** picks **Web asset** (the live canvas) or **Blender** (a real `.blend` workflow on a Host workspace: create, inspect, validate, render, and export — [docs/blender-assets.md](blender-assets.md)). Same live canvas, chat, Comment, Export, and **Promote to agent**. Starters are Image to 3D, Text to 3D, Cutout, Sprite sheet, Voxel, Low poly, Rig, Walk cycle, Hold, Attacks, and PBR. Drop a front, side, and back photo, or describe a prop.

Operator chrome includes Orbit, Wireframe, clip Play (idle / walk / jump / pickup / carry / attack, plus heavy and ranged variants), pose sliders and presets, **Build** (High detail / Smart topology, Flagship quality, Ultra 2x/4x, A-Pose / T-Pose, texture, split, multi-view, enhance, printability), a topology / faces / verts / printability overlay, iterate chips (Retopo / Texture / Rig / Animate / Low poly / Split / Printability), Apply brief, Apply build, Keep pose, Export zip / PNG / GLB, and Explore 3 directions. A living `ASSET.md` grounds the next turn. **Asset styles** save silhouette, materials, and palette. Kits land under `vendor/`. The agent writes the studio HTML locally. Phone **More → Assets** lists those studios.

3D studios use Three.js files that Locus copies into `vendor/`, so orbit, lights, clips, and the GLB / STL / texture exporters work without the agent writing them. A front photo becomes a closed, rounded mesh; a side photo sets its depth and a back photo its back texture. It is a starting shape to sculpt, not a scan. **Faces**, **Health**, and **Printability** in the overlay are measured from the exported GLB, and the agent's playwright check fails when the export is broken or misses the build settings.

**Your own image-to-3D server (optional).** Set `LOCUS_IMAGE_TO_3D_URL` to a server with the [Hunyuan3D-2](https://github.com/Tencent-Hunyuan/Hunyuan3D-2) `/generate` API (for example `http://127.0.0.1:8081`), and `LOCUS_IMAGE_TO_3D_TOKEN` if it needs a bearer token. **Studio → Generate model from photo** then sends the front photo to that server and loads the model it returns.

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/assets_empty.png" alt="New asset"><br>New asset</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/assets_workspace.png" alt="Assets studio"><br>Studio</td>
</tr>
</table>

## Android

**More → Android** creates and edits native Android apps with a local Host coding agent. Pick **New Kotlin / Compose app**, **New React Native app**, or **Open existing project**, choose a folder, and describe the app. Chat sits beside an emulator canvas: start an Android Studio virtual device, **Build & run** the debug APK, then tap, swipe, rotate, and type into the live device. Gradle unit and device tests, lint, and the debug APK run from the same pane. Needs the Android SDK, an emulator, and a JDK on this machine. Setup: [docs/android-builder.md](android-builder.md).

![Android](screenshots/android_empty.png)

## IDE

Host workspaces live in the **IDE** rail. Open a folder on this machine, or clone a linked GitHub, GitLab, Bitbucket, Gitea, Forgejo, or Azure DevOps repo. Chat sits on the right (collapse it to a rail). The Files editor is the main pane: markdown and SVG preview, minimap, wrap, split editors (`Ctrl/Cmd+\` or explorer **Open to the side**), `Ctrl/Cmd+Shift+K` inline AI, Go to file (`Ctrl/Cmd+P`), workspace symbols (`Ctrl/Cmd+T`), Search (`Ctrl/Cmd+Shift+F`), and a workspace terminal. The explorer includes a **Containers** section so you can inspect, stop, or restart host Docker containers.

Type `@file` in the composer to rank that path in the repo map. TypeScript gets auto-import, Quick Fix, Go to Type Definition / Implementation, and workspace Problems (**Fix with agent**, **Run test**). Python uses `pylsp` with the project virtualenv. Completions also route to `gopls`, `rust-analyzer`, and `jdtls` when those binaries are on PATH. The status-bar Debug pane can Launch / Continue / Step / Stop for Node and Python on Host and local Docker. Worker and VM sessions can Launch against the laptop mirror. The Git tab can branch, merge, discard, stash, stage hunks, rebase, resolve conflicts, and open a PR. Codebase **Open PR in IDE** checks out the PR head and paints review comments in the gutter. Phone **More** lists those workspaces as **Open on desktop**.

**Editor keys.** Ctrl/Cmd+D adds a caret at the next match, Alt+Up / Alt+Down moves the line (add Shift to copy it), and Ctrl/Cmd+/ toggles a comment.

**Editing with an agent.** Lines the agent writes are highlighted in open files, and **Next change** walks them across files. If you save a file that changed on disk, the editor asks before overwriting: compare the two, take the file on disk, or keep yours. For a file you have not opened, the highlight compares against git, so it can include your own uncommitted edits.

**Inline AI** (Ctrl/Cmd+Shift+K) shows its edit as a diff to accept or reject. **More → AI suggestions** offers code when you pause typing, and Tab accepts it. It is off by default because each suggestion sends text around the caret to the session's model provider.

**Panels.** Problems, References, Debug and Search sit beside the terminal tabs. Replace in files previews every line first and can be undone. The debugger runs Node and Python files with breakpoints (click a line number), step out, watches and expandable values.

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/ide_empty.png" alt="IDE start"><br>Start</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/ide_workspace.png" alt="IDE workspace"><br>Workspace</td>
</tr>
</table>

## Board

A local planning canvas. Infinite pan/zoom, stickies and sticky stacks, frames, shapes and connectors, tables, timelines, freehand ink, Mermaid diagrams, comments, and live cards that cite agents, designs, PRs, Slack, files, automations, Jira, or Linear. Start from Architecture, Sprint, **Kanban**, Retro, RCA, Research, Flowchart, Mind map, Roadmap, or Blank, or import a board you exported as JSON. Paste a list for stickies or spreadsheet cells for a table. **Outline** (Ctrl/Cmd F) finds objects, **Present** or J / K walks frames, and Tab spawns a mind-map child. Lock an object to keep it as it is; agents cannot change it either. Edits save as you make them and merge with what an agent is doing. Select stickies and **Cluster** (`board_cluster`) to group them by shared words into labeled frames. Optional board chat runs on the host with `board_*` tools. Connect Miro in Settings → Integrations to copy boards either way (`miro_list` / `miro_get` / `miro_import` / `miro_export`). Connect Figma to read a file from board or Design chat. **Run** on a frame or any selection starts a coding agent, Design canvas, or `/plan`, then pins a live card back on the board. **Add a plan to this frame** lays the checklist onto that frame. A Jira or Linear card can **draft a brain briefing** and post it from Approve. Export PNG, SVG, PDF, Markdown, or JSON from the board menu. Phone **More → Boards** opens the same canvases.

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/board_empty.png" alt="Board empty state"><br>Empty</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/board_workspace.png" alt="Kanban board"><br>Kanban</td>
</tr>
</table>

## Grafana

Your dashboards, logs, and firing alerts, read live from Grafana with a token you save in **Settings → Integrations**. Dashboards draw in the pane with their units, thresholds, variables, and annotations. Drag across a chart to zoom, or open one panel large. Search Elasticsearch or Loki logs, filter by a field, follow a trace, and open the file and line in a linked repo. **Investigate** hands a panel, a log line, or an alert to an agent. Agents get `grafana_query`, `grafana_search`, and `grafana_get`. CLI: `locus grafana status|dashboards|get|query`. The frame below is the rail before a token is saved. Setup: [docs/grafana.md](grafana.md).

![Grafana explorer](screenshots/grafana_empty.png)

## Docker

The **Docker** sidebar lists every container on this engine. Running / stopped / exited groups, a detail pane with Logs / Inspect / Stats / Files, and bulk stop/restart. Locus agents stay linked. Check running rows and **Stop selected**, or use the command palette to stop the running set. The IDE explorer lists the same containers.

The **Services** tab on that rail lists Swarm nodes and services when this engine is in Docker Swarm mode (service logs and scale on a manager). That is the local Docker engine. Locus Swarm (the teammate shell) and the Portainer integration are separate. Agents get `docker_swarm`. CLI: `locus docker swarm`. Setup: [docs/docker-swarm.md](docker-swarm.md).

<table>
<tr>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/docker_empty.png" alt="Docker containers"><br>Containers</td>
<td align="center" valign="top" width="50%"><img src="docs/screenshots/docker_workspace.png" alt="Docker Swarm services"><br>Services (Swarm)</td>
</tr>
</table>

## Phone

Settings → Phone mints a LAN pairing token. The pairing URL, `?shell=mobile`, and the Android app (`apps/android`) open a thumb-first shell. Tabs: **Agents**, **Design**, **Code**, **Slack**, **Needs you**, **More**.

Agents is a reverse-chronological list with status dots, All / Needs you / Running / Unseen chips, and search. Comment on a canvas, Promote it into an agent, reply to a pull, walk the Change Stack, merge, and Approve / Deny. The phone can watch or take over Docker Chromium for logins. **More** lists Games, Assets, Boards, Projects, Grafana explorer, Automations (pause / enable), IDE workspaces (Open on desktop), notifications, theme, and desktop-only items (Live VNC, Settings, New automation, command palette, Find in chat). VNC stays on the desktop. Operator notes: [docs/phone.md](phone.md).

<table>
<tr>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_agents.png" alt="Phone Agents"><br>Agents</td>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_new_chat.png" alt="Phone new chat"><br>New chat</td>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_chat.png" alt="Phone thread"><br>Thread</td>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_design.png" alt="Phone Design"><br>Design</td>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_design_canvas.png" alt="Phone canvas"><br>Canvas</td>
</tr>
<tr>
<td align="center" valign="top"><img src="docs/screenshots/mobile_games.png" alt="Phone game"><br>Game</td>
<td align="center" valign="top"><img src="docs/screenshots/mobile_code.png" alt="Phone Code"><br>Code</td>
<td align="center" valign="top"><img src="docs/screenshots/mobile_slack.png" alt="Phone Slack"><br>Slack</td>
<td align="center" valign="top"><img src="docs/screenshots/mobile_inbox.png" alt="Phone Needs you"><br>Needs you</td>
<td align="center" valign="top"><img src="docs/screenshots/mobile_more.png" alt="Phone More"><br>More</td>
</tr>
<tr>
<td align="center" valign="top" width="20%"><img src="docs/screenshots/mobile_board.png" alt="Phone Boards"><br>Boards</td>
</tr>
</table>

## Swarm

Developer / Swarm in the sidebar switches the product shell. Developer keeps the icon rail. Swarm is a teammate-first messenger: the rail is hidden, Agents become **Teammates**, Projects become **Teams**, Automations become **Routines**. Chat sits in the middle; the right pane is that teammate's **Computer** (Status / Preview / Takeover). New teammate picks a name, avatar, role, and personality. Coordinators call `team_roster`, `team_peer_status`, `team_add_teammate`, and `team_message`; `team_directory` / `team_handoff` move work across named teams. Settings shrinks to Providers, Appearance, Notifications, Advanced, and About.
