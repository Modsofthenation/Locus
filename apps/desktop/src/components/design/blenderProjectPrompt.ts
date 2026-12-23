import {
  assetPolyBudgetFaces,
  formatAssetRestPosePrompt,
  formatAssetStylePrompt,
  type AssetBuild,
  type AssetStyleLook,
} from "@locus/shared";

const TEXTURE_PIXELS: Record<AssetBuild["resolution"], number> = {
  standard: 1024,
  "2x": 2048,
  "4x": 4096,
};

/** The build settings that mean something in Blender. Photo settings belong to the web studio. */
export function blenderBuildPrompt(build: AssetBuild): string {
  return [
    "Operator build settings. Honor them and check them with validate:",
    `- About ${assetPolyBudgetFaces(build.polyBudget).toLocaleString("en-US")} triangles in total after modifiers. Inspect reports the count.`,
    build.topology === "high-detail"
      ? "- High detail: keep wrinkles, nicks and small forms in the mesh."
      : "- Clean game topology with even edge flow.",
    `- ${formatAssetRestPosePrompt(build.restPose)}`,
    build.texture
      ? `- Textured: UV unwrap every mesh and use image textures of about ${TEXTURE_PIXELS[build.resolution]}px, packed into the .blend.`
      : "- Untextured: one plain material per part, no image textures.",
    build.split
      ? "- Keep logical parts as separate named objects."
      : "- One connected subject unless the request names detachable parts.",
    build.printable
      ? "- 3D-print ready: watertight and manifold, flat base on Z=0, printable thickness, real-world scale. validate must report no open or non-manifold edges."
      : "- For real-time use. Open backs and intersecting parts are fine.",
  ].join("\n");
}

/** Native Blender work uses a Host coding agent and real .blend files. */
export function blenderProjectPrompt(input: {
  action: "create" | "edit";
  request: string;
  projectPath?: string;
  style?: AssetStyleLook | null;
  build?: AssetBuild | null;
}): string {
  return [
    "LOCUS_BLENDER_WORKFLOW: Work on a real Blender project, not an HTML/Three.js canvas.",
    input.action === "create"
      ? "Create a clearly named new .blend file in the selected Host workspace. Do not overwrite existing files. Use blender_editor action=create first, then update the scene with Blender Python and validate."
      : "Edit an existing .blend project. Inspect the selected Host workspace and the file before editing. Preserve existing objects, modifiers, materials, collections, animation and external references. Never reinitialize the project.",
    "Blender must be installed on this machine. Locus looks in PATH, the standard install folders and LOCUS_BLENDER_PATH. If it is not installed, report that operations cannot be verified.",
    "Use blender_editor to create, inspect, validate, render and export. Poll blender_result until the job reports success or failure.",
    "To edit a scene, write a focused Blender Python script (.py) in the workspace, then call blender_editor with action=script, file and script. The operator reads the script and approves it, the scene is saved, and the same call returns the result and a render. Study the render and iterate.",
    "If a script is denied, follow the operator's note. Embedded scripts never run automatically. Never submit untrusted code for approval.",
    "Prefer GLB for games, FBX for rigged exchange, OBJ for generic geometry and STL for fabrication. Confirm geometry, UVs, material assignments, transforms and scale before exporting.",
    "Export GLB when the asset is ready: that also makes it linkable in Games as an @asset. Render the actual scene for visual validation. When a scene has no camera or lights the preview adds temporary ones; they are not saved.",
    "Keep .locus-blender/runs/ and Blender backup files out of commits. Summarize actual changed .blend and .py files, exports, errors and validation.",
    input.projectPath?.trim()
      ? "Selected Host workspace: " + input.projectPath.trim()
      : "Use selected Host workspace.",
    ...(input.style?.name?.trim() ? [formatAssetStylePrompt(input.style)] : []),
    ...(input.build ? [blenderBuildPrompt(input.build)] : []),
    "User request: " +
      (input.request.trim() ||
        (input.action === "create"
          ? "Create a simple Blender 3D prop."
          : "Inspect this Blender scene and improve it.")),
  ].join("\n\n");
}
