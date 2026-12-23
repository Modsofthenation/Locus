import { useState } from "react";
import {
  anonymousForgeLabel,
  DEFAULT_DOCKER_IMAGE,
  forgeHasToken,
  forgeLabel,
  type LinkedRepo,
} from "@locus/shared";
import { Select } from "@/components/layout/Select";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import type { RepoActions } from "./useRepoActions";

function saved(repo: LinkedRepo) {
  return {
    name: repo.name,
    ref: repo.checkout.ref ?? "",
    accountId: repo.checkout.accountId ?? "",
    dockerImage: repo.dockerImage ?? "",
    autoReview: repo.autoReview === true,
    reviewPrompt: repo.reviewPrompt ?? "",
  };
}

export function RepoSettings({ repo, actions }: { repo: LinkedRepo; actions: RepoActions }) {
  const { state, dispatch } = useStore();
  const { busy } = actions;
  const [form, setForm] = useState(() => saved(repo));
  const patch = (next: Partial<typeof form>) => setForm((now) => ({ ...now, ...next }));
  const changed = JSON.stringify(form) !== JSON.stringify(saved(repo));

  const save = () =>
    void actions.run("Could not save", async () => {
      const next = await api.patchRepo(repo.id, {
        name: form.name,
        ref: form.ref,
        accountId: form.accountId || undefined,
        dockerImage: form.dockerImage.trim() || null,
        autoReview: form.autoReview,
        reviewPrompt: form.reviewPrompt.trim() ? form.reviewPrompt : null,
      });
      dispatch({ type: "repo", repo: next });
      setForm(saved(next));
    });

  return (
    <div className="codebase-body">
      <div className="cb-settings">
        <div className="field">
          <label htmlFor="cb-name">Name</label>
          <input
            id="cb-name"
            value={form.name}
            onChange={(event) => patch({ name: event.target.value })}
          />
        </div>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="cb-ref">Default branch</label>
            <input
              id="cb-ref"
              value={form.ref}
              placeholder="main"
              onChange={(event) => patch({ ref: event.target.value })}
            />
          </div>
          <div className="field">
            <label>Account</label>
            <Select
              ariaLabel="Account"
              value={form.accountId}
              options={[
                { value: "", label: "Auto" },
                ...(state.config?.forges ?? [])
                  .filter((row) => row.kind === repo.checkout.forge)
                  .map((row) => ({
                    value: row.id,
                    label: forgeHasToken(row)
                      ? row.name
                      : `${row.name} · ${anonymousForgeLabel(row.kind)}`,
                  })),
              ]}
              onChange={(accountId) => patch({ accountId })}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="cb-image">Docker image</label>
          <input
            id="cb-image"
            value={form.dockerImage}
            placeholder={`${DEFAULT_DOCKER_IMAGE} (default)`}
            onChange={(event) => patch({ dockerImage: event.target.value })}
          />
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.autoReview}
            onChange={(event) => patch({ autoReview: event.target.checked })}
          />
          Auto-review new pull requests
        </label>
        <div className="field">
          <label htmlFor="cb-review">Review prompt</label>
          <textarea
            id="cb-review"
            value={form.reviewPrompt}
            rows={6}
            placeholder="Extra review rules for this repo (API stability, forbidden dirs, test commands)."
            onChange={(event) => patch({ reviewPrompt: event.target.value })}
          />
          <p className="hint">
            Standard reviews already zoom out, check architecture depth, and apply a strict
            maintainability bar. This field appends repo-specific rules.
          </p>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy || !changed || !form.name.trim()}
            onClick={save}
          >
            Save
          </button>
          {changed ? (
            <button type="button" className="btn ghost" onClick={() => setForm(saved(repo))}>
              Discard changes
            </button>
          ) : null}
        </div>
        <section className="repo-danger-zone" aria-label="Unlink repository">
          <div>
            <strong>Unlink this repo</strong>
            <p className="hint">
              Removes it from Codebase. Existing agents keep their checkout; nothing changes on{" "}
              {forgeLabel(repo.checkout.forge)}.
            </p>
          </div>
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => void actions.unlink()}
          >
            Unlink
          </button>
        </section>
      </div>
    </div>
  );
}
