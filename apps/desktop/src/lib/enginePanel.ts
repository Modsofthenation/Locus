import {
  isBlenderProjectSession,
  isGodotProjectSession,
  isUnityProjectSession,
  isUnrealProjectSession,
  type AgentSession,
} from "@locus/shared";

/** Name of the engine whose panel sits beside this session's chat, if it has one. */
export function enginePanelLabel(session: AgentSession | undefined): string | undefined {
  if (!session) return undefined;
  if (isBlenderProjectSession(session)) return "Blender";
  if (isUnityProjectSession(session)) return "Unity";
  if (isGodotProjectSession(session)) return "Godot";
  if (isUnrealProjectSession(session)) return "Unreal";
  return undefined;
}
