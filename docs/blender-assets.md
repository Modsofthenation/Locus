# Native Blender support in Assets

Assets offers **Web asset** (the existing browser canvas) and **Blender** (a real local `.blend` workflow).

## Requirements

- Blender installed on the computer running the Locus Host server.
- The `blender` executable on `PATH`, or `LOCUS_BLENDER_PATH` pointing to the Blender executable.
- A **Host** workspace (local execution only). Remote workers, VM and Docker sessions cannot run native Blender jobs through these controls.

## Workflow

1. Open **Assets → Blender**.
2. Choose **Create .blend** or **Edit existing** and select a local Host workspace.
3. Describe the asset or change to make. Locus creates a Host coding session, not a browser canvas.
4. In the Blender panel, pick one of the workspace's `.blend` files or enter a **workspace-relative** path (for example `models/character.blend`).
5. Run **Inspect**, **Validate**, **Render**, or **Export**, or open **New scene** to create one.
6. For model changes the agent writes a `.py` file and asks to run it. The approval card shows the script text that will run. **Approve** runs it, saves the file, and returns the result and a new render to the agent. **Always allow** never applies to scripts, so each one is reviewed. You can also run a script yourself from the panel.
7. The panel shows job logs, inspection details, and renders.

Exports support **GLB, FBX, OBJ and STL**. OBJ downloads as a zip with its material file. A GLB export is measured (faces, holes, size) and becomes an asset you can link from Games or Design with `@asset:<name>`. The style and build settings chosen when you start the session are passed to the agent.

Generated files stay in the workspace under `.locus-blender/`, which carries its own `.gitignore`. Add `*.blend1` to the project `.gitignore`.

## Safety and limitations

Operations require a local Host Blender session, allow only workspace-relative project file paths, reject symlink path traversal, run one job per workspace, use explicit Blender process arguments (not a shell), and bound execution time. Blender starts with `--factory-startup --disable-autoexec`, so embedded autorun scripts are disabled. **An approved Python script still runs local code with your account permissions**: only approve scripts you trust. Blender is not sandboxed. Scripts can only be approved on the computer that runs Locus.

Existing `.blend` projects are opened rather than recreated; **New scene refuses to overwrite files**. A scene without a camera or lights is rendered with temporary ones that are not saved. External textures may be missing; Validate reports these. There is no interactive 3D viewport; use Blender itself for hand editing.
