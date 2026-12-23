import { useState } from "react";
import {
  forgeLabel,
  forgesWithTokens,
  parseRepoUrl,
  type ForgeImportAccount,
  type ForgeRepoHint,
  type LinkedRepo,
} from "@locus/shared";
import { EmptyHero } from "@/components/layout/EmptyHero";
import { Select } from "@/components/layout/Select";
import { BusyButton } from "@/components/layout/Skeleton";
import { ImportAccounts } from "@/components/settings/ImportAccounts";
import { api } from "@/lib/api";
import { showLinkRepo } from "@/lib/codebaseNav";
import { openSettings, useStore } from "@/state/store";
import { ErrorBanner } from "./codebaseShared";

/** Link a repo by URL, or pick from the connected Git accounts. */
export function LinkRepo({ onCancel }: { onCancel?: () => void }) {
  const { state, dispatch } = useStore();
  const [url, setUrl] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [accounts, setAccounts] = useState<ForgeImportAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tokened = forgesWithTokens(state.config?.forges ?? []);

  function show(repo: LinkedRepo) {
    showLinkRepo(false);
    dispatch({ type: "selectRepo", id: repo.id });
  }

  async function link() {
    setError(null);
    const parsed = parseRepoUrl(url);
    if (!parsed) {
      setError("Enter a GitHub, GitLab, Bitbucket, Gitea, Forgejo, or Azure DevOps URL");
      return;
    }
    setBusy(true);
    try {
      const created = await api.linkRepo({ url: parsed.url, accountId: accountId || undefined });
      dispatch({ type: "repo", repo: created });
      show(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not link repo");
    } finally {
      setBusy(false);
    }
  }

  async function importFromGit() {
    setError(null);
    setImporting(true);
    try {
      setAccounts((await api.importRepos()).accounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }

  async function linkPicked(hints: ForgeRepoHint[]) {
    if (!hints.length) return;
    setBusy(true);
    setError(null);
    try {
      let last: LinkedRepo | undefined;
      for (const hint of hints) {
        last = await api.linkRepo({
          url: hint.url,
          name: `${hint.owner}/${hint.name}`,
          accountId: hint.accountId,
        });
        dispatch({ type: "repo", repo: last });
      }
      setAccounts(null);
      if (last) show(last);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not link selected repos");
    } finally {
      setBusy(false);
    }
  }

  const importCard = (
    <section className="codebase-start-card">
      <h3>{tokened.length ? "Choose from Git accounts" : "Connect a Git account"}</h3>
      {tokened.length ? (
        <>
          <p className="meta">Pick from the accounts connected in Settings → Git.</p>
          <BusyButton
            className="btn primary"
            busy={importing}
            busyLabel="Importing…"
            onClick={() => void importFromGit()}
          >
            Import from Git
          </BusyButton>
          <button type="button" className="linkish" onClick={() => openSettings(dispatch, "git")}>
            Manage tokens
          </button>
        </>
      ) : (
        <>
          <p className="meta">
            Connect an account to browse its repositories, including private ones.
          </p>
          <button type="button" className="btn" onClick={() => openSettings(dispatch, "git")}>
            Open Git settings
          </button>
        </>
      )}
    </section>
  );
  const urlCard = (
    <form
      className="codebase-start-card"
      onSubmit={(event) => {
        event.preventDefault();
        void link();
      }}
    >
      <h3>Paste a URL</h3>
      <p className="meta">Public repositories can be linked without an account.</p>
      <div className="field">
        <label htmlFor="codebase-repo-url">Repository URL</label>
        <input
          id="codebase-repo-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://github.com/acme/app"
        />
      </div>
      {tokened.length > 1 ? (
        <div className="field">
          <label>Account</label>
          <Select
            ariaLabel="Account"
            value={accountId}
            options={[
              { value: "", label: "Auto (one token per forge)" },
              ...tokened.map((row) => ({
                value: row.id,
                label: `${row.name} · ${forgeLabel(row.kind)}`,
              })),
            ]}
            onChange={setAccountId}
          />
        </div>
      ) : null}
      <button type="submit" className={tokened.length ? "btn" : "btn primary"} disabled={busy}>
        Link repository
      </button>
    </form>
  );

  return (
    <div className="empty">
      <div className={`empty-card codebase-empty${importing || accounts ? " has-import" : ""}`}>
        <EmptyHero
          pose="rest"
          title="Link a repository"
          lead="Link a repository to browse its files, pull requests, and issues."
        />
        <div className="codebase-start-cards">
          {tokened.length ? (
            <>
              {importCard}
              {urlCard}
            </>
          ) : (
            <>
              {urlCard}
              {importCard}
            </>
          )}
        </div>
        {error ? <ErrorBanner error={error} /> : null}
        {importing || accounts ? (
          <ImportAccounts
            accounts={accounts ?? []}
            loading={importing && !accounts}
            busy={busy}
            linkedUrls={state.repos.map((row) => row.checkout.url)}
            onLink={(hints) => void linkPicked(hints)}
            onDismiss={() => setAccounts(null)}
            onOpenGitSettings={() => openSettings(dispatch, "git")}
          />
        ) : null}
        {onCancel ? (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Back to repos
          </button>
        ) : null}
      </div>
    </div>
  );
}
