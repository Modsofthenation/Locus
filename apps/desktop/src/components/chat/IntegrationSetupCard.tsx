import { useEffect, useRef, useState } from "react";
import {
  defaultIntegrationUrl,
  integrationBlurb,
  integrationKindConnected,
  integrationLabel,
  isGoogleIntegrationKind,
  parseIntegrationSetupArgs,
  type IntegrationAccount,
  type IntegrationKind,
  type LocusConfig,
  type ToolCall,
} from "@locus/shared";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { InlineError } from "@/components/layout/Skeleton";
import { IntegrationCard } from "@/components/settings/SettingsCards";

const OAUTH_POLL_MS = 2000;
const OAUTH_POLL_LIMIT_MS = 5 * 60_000;

/** The account the card edits: the first one of that kind (re-enabled), or a fresh row. */
export function integrationSetupDraft(
  kind: IntegrationKind,
  rows: IntegrationAccount[] | undefined,
  newId: () => string = () => crypto.randomUUID(),
): IntegrationAccount {
  const existing = (rows ?? []).find((row) => row.kind === kind);
  if (existing) return { ...existing, enabled: true };
  return {
    id: newId(),
    kind,
    name: integrationLabel(kind),
    enabled: true,
    baseUrl: defaultIntegrationUrl(kind),
  };
}

/** Insert or replace `account` by id, leaving every other integration untouched. */
export function upsertIntegration(config: LocusConfig, account: IntegrationAccount): LocusConfig {
  const rows = config.integrations ?? [];
  const hit = rows.some((row) => row.id === account.id);
  return {
    ...config,
    integrations: hit
      ? rows.map((row) => (row.id === account.id ? account : row))
      : [...rows, account],
  };
}

/**
 * In-chat setup for `request_integration`: the agent paused because it needs an integration
 * that is not connected. Saving here writes Settings → Integrations and resumes the turn.
 */
export function IntegrationSetupCard({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const { state, dispatch } = useStore();
  const setup = parseIntegrationSetupArgs(call.arguments);
  const [draft, setDraft] = useState<IntegrationAccount | null>(() =>
    setup ? integrationSetupDraft(setup.kind, state.config?.integrations) : null,
  );
  const [busy, setBusy] = useState<"save" | "skip" | "oauth" | null>(null);
  const [waitingOauth, setWaitingOauth] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolved = useRef(false);

  useEffect(() => {
    if (!waitingOauth || !setup) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      void (async () => {
        if (Date.now() - started > OAUTH_POLL_LIMIT_MS) {
          setWaitingOauth(false);
          setError("Sign-in did not finish. Try again, or paste a token instead.");
          return;
        }
        try {
          const fresh = await api.config();
          if (!integrationKindConnected(setup.kind, fresh.integrations)) return;
          dispatch({ type: "config", config: fresh });
          setWaitingOauth(false);
          await resolve("approved");
        } catch {
          /* keep polling */
        }
      })();
    }, OAUTH_POLL_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingOauth, setup?.kind]);

  if (!setup || !draft) return null;
  const label = integrationLabel(setup.kind);
  const oauthKind = setup.kind === "slack" || isGoogleIntegrationKind(setup.kind);

  async function resolve(decision: "approved" | "denied") {
    if (resolved.current) return;
    resolved.current = true;
    try {
      await api.resolveApproval(
        sessionId,
        call.id,
        decision,
        decision === "approved" ? "connected" : undefined,
      );
    } catch (err) {
      resolved.current = false;
      setError(err instanceof Error ? err.message : "Could not resume the agent");
    }
  }

  async function persist(account: IntegrationAccount): Promise<LocusConfig> {
    const saved = await api.saveConfig(upsertIntegration(await api.config(), account));
    dispatch({ type: "config", config: saved });
    return saved;
  }

  async function save() {
    if (!draft || busy) return;
    setBusy("save");
    setError(null);
    try {
      const saved = await persist(draft);
      if (!integrationKindConnected(setup!.kind, saved.integrations)) {
        setError(`Saved, but ${label} has no token yet. Paste one, or sign in.`);
        return;
      }
      await resolve("approved");
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not save ${label}`);
    } finally {
      setBusy(null);
    }
  }

  async function skip() {
    if (busy) return;
    setBusy("skip");
    setWaitingOauth(false);
    try {
      await resolve("denied");
    } finally {
      setBusy(null);
    }
  }

  async function signIn(provider: "slack" | "google") {
    if (!draft || busy) return;
    setBusy("oauth");
    setError(null);
    try {
      // OAuth start reads the client id/secret from the saved account.
      await persist(draft);
      const input = {
        accountId: draft.id,
        oauthClientId: draft.oauthClientId,
        oauthClientSecret: draft.oauthClientSecret,
      };
      const started =
        provider === "slack" ? await api.startSlackOauth(input) : await api.startGoogleOauth(input);
      if (started.authorizeUrl) window.open(started.authorizeUrl, "_blank", "noopener,noreferrer");
      setWaitingOauth(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} sign-in failed`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="integration-setup"
      data-testid="integration-setup"
      aria-label={`Connect ${label}`}
    >
      <div className="integration-setup-head">
        <strong>Connect {label}</strong>
        <span className="hint">{integrationBlurb(setup.kind)}</span>
      </div>
      <p className="hint" data-testid="integration-setup-reason">
        {setup.reason
          ? `The agent needs ${label}: ${setup.reason}`
          : `The agent needs ${label} to continue.`}{" "}
        Saved to Settings → Integrations; secrets stay in the vault.
      </p>
      <IntegrationCard
        account={draft}
        repos={state.repos}
        expanded
        lockKind
        oauthBusy={busy === "oauth"}
        oauthPending={waitingOauth}
        oauthCallback=""
        onToggleExpand={() => {}}
        onPatch={(patch) =>
          setDraft((row) =>
            row ? (typeof patch === "function" ? patch(row) : { ...row, ...patch }) : row,
          )
        }
        onSignInSlack={() => void signIn("slack")}
        onDisconnectSlack={() => {}}
        onSignInGoogle={() => void signIn("google")}
        onDisconnectGoogle={() => {}}
      />
      {error ? <InlineError message={error} /> : null}
      <div className="row-actions">
        <button
          type="button"
          className="btn small"
          disabled={busy !== null}
          data-testid="integration-setup-skip"
          onClick={() => void skip()}
        >
          Skip
        </button>
        <button
          type="button"
          className="btn small primary"
          disabled={busy !== null}
          data-testid="integration-setup-save"
          onClick={() => void save()}
        >
          {busy === "save"
            ? "Saving…"
            : oauthKind
              ? "Save token and continue"
              : "Save and continue"}
        </button>
      </div>
    </section>
  );
}
