import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ASSET_TOOLS, COMPUTER_USE_TOOLS, DESIGN_TOOLS, GAME_TOOLS } from "@locus/shared";
import { ToolPermissions } from "./ToolPermissions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("defaults Design and Game to the complete Git catalog without enabling Jira", () => {
  const git = COMPUTER_USE_TOOLS.map((t) => t.name).filter((n) => n.startsWith("git_"));
  expect(git).toContain("git_push");
  for (const tools of [DESIGN_TOOLS, GAME_TOOLS]) {
    expect(tools).toEqual(expect.arrayContaining(git));
    expect(tools.some((n) => n.startsWith("jira_"))).toBe(false);
  }
  expect(ASSET_TOOLS.some((n) => n.startsWith("git_"))).toBe(false);
});

it("handles partial groups, Jira comments alone and the last visible selection", () => {
  const catalog = ["exec", "git_push", "git_log", "jira_comment", "jira_create"].map((name) => ({
    name,
    description: name,
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  let saved: string[] = [];
  function Harness() {
    const [value, setValue] = useState(["exec", "git_log", "hidden"]);
    return (
      <ToolPermissions
        catalog={catalog}
        value={value}
        onChange={(next) => {
          saved = next;
          setValue(next);
        }}
      />
    );
  }
  act(() => root.render(<Harness />));
  const input = (label: string) =>
    Array.from(container.querySelectorAll("label"))
      .find((row) => row.textContent?.startsWith(label))!
      .querySelector("input")!;
  const click = (label: string) => act(() => input(label).click());
  expect(input("All Git").indeterminate).toBe(true);
  click("All Git");
  expect(saved).toEqual(["exec", "git_log", "hidden", "git_push"]);
  click("All Git");
  expect(saved).toEqual(["exec", "hidden"]);
  expect(input("exec").disabled).toBe(true);
  click("Jira comments");
  expect(saved).toEqual(["exec", "hidden", "jira_comment"]);
  expect(input("All Jira").indeterminate).toBe(true);
  click("All Jira");
  expect(input("jira_create").checked).toBe(true);
  click("All Jira");
  expect(saved).toEqual(["exec", "hidden"]);
  act(() => root.unmount());
});
