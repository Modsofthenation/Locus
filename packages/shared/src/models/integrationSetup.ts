import type { ExtraToolDef } from "./mcp.js";
import {
  INTEGRATION_KINDS,
  integrationLabel,
  integrationsWithTokens,
  isIntegrationKind,
  type IntegrationAccount,
  type IntegrationKind,
} from "./integration.js";

/**
 * `request_integration`: the agent asks the operator to connect an integration it needs.
 * The turn pauses like `ask_user`; the chat shows a setup card with that integration's
 * fields, and the operator saves it there instead of leaving for Settings → Integrations.
 */
export const REQUEST_INTEGRATION_NAME = "request_integration";

export const REQUEST_INTEGRATION_TOOL: ExtraToolDef = {
  name: REQUEST_INTEGRATION_NAME,
  description:
    "Pause and ask the operator to connect an integration this task needs (Jira, Linear, Slack, Sentry, Grafana, …) when it is not connected yet. The chat shows a setup card where they paste a token or sign in and save it. Call it once, before or instead of a tool from that integration that is unavailable or failed with “not connected”. When it returns connected, that integration's tools are available on your next step. Do not call it for an integration that is already connected, and do not ask the operator to paste secrets in chat.",
  parameters: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: [...INTEGRATION_KINDS],
        description: "Which integration to connect.",
      },
      reason: {
        type: "string",
        description:
          "One short sentence the operator sees on the card: what you need it for (for example “To read the bug in PROJ-123”).",
      },
    },
    required: ["kind"],
  },
};

export function isRequestIntegrationToolName(name: string): boolean {
  return name === REQUEST_INTEGRATION_NAME;
}

export type IntegrationSetupRequest = { kind: IntegrationKind; reason?: string };

/** Read `{ kind, reason }`; accepts a label ("Google Calendar") or a kind ("gcal"). */
export function parseIntegrationSetupArgs(
  args: Record<string, unknown> | undefined,
): IntegrationSetupRequest | undefined {
  const raw = typeof args?.kind === "string" ? args.kind.trim() : "";
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  const kind = isIntegrationKind(lower)
    ? lower
    : INTEGRATION_KINDS.find((row) => integrationLabel(row).toLowerCase() === lower);
  if (!kind) return undefined;
  const reason = typeof args?.reason === "string" ? args.reason.trim().slice(0, 300) : "";
  return reason ? { kind, reason } : { kind };
}

export function integrationKindConnected(
  kind: IntegrationKind,
  rows: IntegrationAccount[] | undefined,
): boolean {
  return integrationsWithTokens(rows).some((row) => row.kind === kind);
}

/** Error an integration tool returns when its account is missing. Points the model at the card. */
export function integrationNotConnectedMessage(
  kind: IntegrationKind,
  opts: { canRequest: boolean },
): string {
  const label = integrationLabel(kind);
  if (!opts.canRequest) return `Add a ${kind} token in Settings → Integrations`;
  return `${label} is not connected. Call ${REQUEST_INTEGRATION_NAME} with kind "${kind}" so the operator can connect it in this chat, then retry. Add a ${kind} token in Settings → Integrations also works.`;
}

/** Tool result after the operator answered the setup card. */
export function integrationSetupOutcome(input: {
  kind: IntegrationKind;
  decision: string;
  rows: IntegrationAccount[] | undefined;
}): { ok: boolean; output: string } {
  const label = integrationLabel(input.kind);
  if (input.decision !== "approved") {
    return {
      ok: false,
      output: `The operator skipped connecting ${label}. Continue without it, or say what you could not do.`,
    };
  }
  if (!integrationKindConnected(input.kind, input.rows)) {
    return {
      ok: false,
      output: `${label} is still not connected (no token saved). Continue without it, or say what you could not do.`,
    };
  }
  return {
    ok: true,
    output: `${label} is connected. Its tools are available now; continue the task.`,
  };
}
