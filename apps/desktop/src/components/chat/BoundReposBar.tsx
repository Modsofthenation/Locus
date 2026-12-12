import { repoDisplayName, sessionRepoCheckouts, type AgentSession } from "@locus/shared";

/** The repos bound to this chat: the session's repo first, then extras the agent or a thread added. */
export function BoundReposBar({ session }: { session: AgentSession }) {
  const repos = sessionRepoCheckouts(session);
  if (!repos.length) return null;
  return (
    <div className="bound-repos" data-testid="bound-repos" aria-label="Bound repos">
      <span className="bound-repos-label">{repos.length === 1 ? "Repo" : "Repos"}</span>
      <ul className="bound-repos-list">
        {repos.map((row, index) => {
          const primary = index === 0 && Boolean(session.repo?.url);
          const branch = primary ? session.gitBranch || row.ref : row.ref;
          const tip = [row.url, row.dest ? `at ${row.dest}` : "", branch ? `on ${branch}` : ""]
            .filter(Boolean)
            .join(" ");
          return (
            <li
              key={row.url}
              className="bound-repo"
              data-primary={primary ? "true" : undefined}
              title={tip}
            >
              <span className="bound-repo-name">{repoDisplayName(row.url)}</span>
              {branch ? <span className="bound-repo-branch">{branch}</span> : null}
              {primary && repos.length > 1 ? <span className="bound-repo-tag">primary</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
