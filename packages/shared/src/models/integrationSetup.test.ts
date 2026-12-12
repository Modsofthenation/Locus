import { describe, expect, it } from "vitest";
import {
  REQUEST_INTEGRATION_TOOL,
  integrationKindConnected,
  integrationNotConnectedMessage,
  integrationSetupOutcome,
  isRequestIntegrationToolName,
  parseIntegrationSetupArgs,
} from "./integrationSetup.js";
import { toolNeedsApproval } from "./tools.js";
import { toolChipLabel } from "./toolChip.js";
import type { IntegrationAccount } from "./integration.js";

const jira: IntegrationAccount = {
  id: "j1",
  kind: "jira",
  name: "Jira",
  enabled: true,
  baseUrl: "https://acme.atlassian.net",
  token: "me@acme.com:tok",
};

describe("request_integration", () => {
  it("names the tool and offers every integration kind", () => {
    expect(isRequestIntegrationToolName(REQUEST_INTEGRATION_TOOL.name)).toBe(true);
    const kinds = REQUEST_INTEGRATION_TOOL.parameters.properties.kind?.enum;
    expect(kinds).toContain("jira");
    expect(kinds).toContain("gcal");
  });

  it("parses a kind or a label, and drops unknown kinds", () => {
    expect(parseIntegrationSetupArgs({ kind: "jira", reason: " read PROJ-1 " })).toEqual({
      kind: "jira",
      reason: "read PROJ-1",
    });
    expect(parseIntegrationSetupArgs({ kind: "Google Calendar" })).toEqual({ kind: "gcal" });
    expect(parseIntegrationSetupArgs({ kind: "LINEAR" })).toEqual({ kind: "linear" });
    expect(parseIntegrationSetupArgs({ kind: "notion" })).toBeUndefined();
    expect(parseIntegrationSetupArgs({})).toBeUndefined();
  });

  it("checks connection by kind with a token", () => {
    expect(integrationKindConnected("jira", [jira])).toBe(true);
    expect(integrationKindConnected("jira", [{ ...jira, token: "" }])).toBe(false);
    expect(integrationKindConnected("jira", [{ ...jira, enabled: false }])).toBe(false);
    expect(integrationKindConnected("linear", [jira])).toBe(false);
  });

  it("reports connected, still missing, or skipped", () => {
    expect(integrationSetupOutcome({ kind: "jira", decision: "approved", rows: [jira] }).ok).toBe(
      true,
    );
    const missing = integrationSetupOutcome({ kind: "jira", decision: "approved", rows: [] });
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/still not connected/);
    const skipped = integrationSetupOutcome({ kind: "jira", decision: "denied", rows: [jira] });
    expect(skipped.ok).toBe(false);
    expect(skipped.output).toMatch(/skipped/);
  });

  it("points interactive sessions at the card and automations at Settings", () => {
    expect(integrationNotConnectedMessage("jira", { canRequest: true })).toMatch(
      /request_integration with kind "jira"/,
    );
    expect(integrationNotConnectedMessage("jira", { canRequest: false })).toBe(
      "Add a jira token in Settings → Integrations",
    );
  });

  it("always pauses for the operator and labels the chip", () => {
    expect(toolNeedsApproval("request_integration", undefined, { kind: "jira" })).toBe(true);
    expect(toolChipLabel("request_integration", { kind: "sentry" })).toMatch(/connect.*Sentry/);
  });
});
