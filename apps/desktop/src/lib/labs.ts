import type { ProductMode } from "@locus/shared";
import type { UiSection } from "@/state/store";
import type { RailDefaults } from "./railNav";

/**
 * Areas outside the core loop (docs/product-focus.md). They keep working, but stay out of the
 * rail's More menu until Settings → Labs turns them on.
 */
export const LABS_SECTIONS = [
  "design",
  "games",
  "assets",
  "android",
  "ide",
  "board",
  "grafana",
  "docker",
] as const satisfies readonly UiSection[];

export type LabsSection = (typeof LABS_SECTIONS)[number];

export function isLabsSection(section: string): section is LabsSection {
  return (LABS_SECTIONS as readonly string[]).includes(section);
}

/**
 * Whether Labs is on.
 * A saved `labs` value wins. Unset is automatic: an install that already works in Swarm,
 * predates the slim rail, pinned a Labs area, or has chats in one keeps Labs on, so nobody
 * loses a surface they use. A new install starts with Labs off.
 */
export function labsEnabled(input: {
  saved: boolean | undefined;
  mode: ProductMode;
  railDefaults: RailDefaults;
  pinned: readonly string[] | undefined;
  usedSections: Iterable<UiSection>;
}): boolean {
  if (typeof input.saved === "boolean") return input.saved;
  if (input.mode === "swarm") return true;
  if (input.railDefaults === "legacy") return true;
  if (input.pinned?.some(isLabsSection)) return true;
  for (const section of input.usedSections) {
    if (isLabsSection(section)) return true;
  }
  return false;
}

/**
 * Hide Labs areas from More while Labs is off. Pinned areas are not in `more`, so they stay;
 * the open section stays too, so a deep link or shortcut never strands the operator.
 */
export function filterLabsFromMore(
  more: readonly UiSection[],
  enabled: boolean,
  active?: UiSection,
): UiSection[] {
  if (enabled) return [...more];
  return more.filter((id) => !isLabsSection(id) || id === active);
}
