# Grafana

First-party Grafana tools run on the host with a vaulted API key. Agents only see them after Settings → Integrations has a Grafana account with a token.

The **Grafana** rail shows your dashboards, logs, and firing alerts, read live with that same token. It is not an iframe of Grafana, and tokens stay in the vault. Any panel, log line, or alert can be handed to an agent with **Investigate**.

`grafana_query` is the agents' log search. It sends the query from the operator prompt as it is: **Lucene** for an Elasticsearch datasource, **LogQL** for a Loki one. Locus does not invent product-specific filters.

Works with **Grafana 8.5** (Elasticsearch via the datasource proxy; dashboards and log searches that need Prometheus or Loki should use Grafana 9+) and Grafana 9+ (`/api/ds/query`, with a proxy fallback).

## Setup

1. Create a Grafana **API key** (Grafana 8.5: Configuration → API Keys) or a **service account token** (`glsa_…` on Grafana 9.1+) on the Grafana instance. The token needs permission to list dashboards and query the datasources those boards use (Elasticsearch for the log explorer).
2. Settings → Integrations → **Add Grafana**.
3. Base URL, for example `https://grafana.example.com`.
4. Paste the API key or service account token. The token needs permission to list dashboards (`/api/search`) and query datasources used on those boards.
5. Save.

Tokens stay in `~/.locus/secrets.enc`, never in the guest or the prompt.

## Cursor CLI

Cursor CLI and Claude Code are separate agent processes. They do not receive Locus host tools in their native catalogs. When Grafana (or Slack / Jira / Confluence / Linear / incident.io / AWS IAM / Portainer / Gmail / Calendar / Drive / Kubernetes / Sentry) is configured in Settings → Integrations, Locus writes a project MCP server (`locus`) that points at the control plane. Cursor CLI starts with `--approve-mcps` and `.cursor/mcp.json`. Claude Code starts with `--mcp-config .mcp.json` (`type: http`). On this machine the CLI gets a per-turn session URL on the CLI MCP gateway (`http://127.0.0.1:<port>/mcp/sessions/<sessionId>/<token>`, revoked when the turn ends; the control plane's own `/mcp` routes need the operator token), which serves first-party integrations and also exposes that session's `git_pr_*` and `git_issue_*` tools (`git_pr_review` on review sessions only) so forge work does not hunt for a third-party Bitbucket/GitHub MCP. Cursor CLI and Claude Code on a worker get a loopback URL on **that** host instead; JSON-RPC tunnels back to this control plane. The MCP server runs those first-party tools on the host with the vaulted token. Tokens are never written into `.cursor/mcp.json` or `.mcp.json`.

Cursor Cloud still cannot call Locus host tools; use Cursor CLI or a Locus-native provider for Grafana queries.

## Agent tool

`grafana_query` is host-side. JSON is returned to the model and always includes `lucene` and `explore_url` so the agent can show the same view in the Grafana UI. Results larger than the model context clip are written to `/workspace/.locus/tool-results/` — grep that file. Do not treat truncation as a broken API, and do not re-fetch with exec or curl.

| Argument | Default | Purpose |
| --- | --- | --- |
| `query` | required | Lucene query from the operator prompt, or LogQL for a Loki datasource (`q` / `lucene` aliases) |
| `from` | `now-1h` | Grafana range start (`now-15m`, `now-6h`, `now-7d`, or ISO-8601) |
| `to` | `now` | Grafana range end |
| `mode` | `both` | `count`, `logs`, or `both` |
| `limit` | `25` | Max log documents |
| `datasource` | auto | Elasticsearch or Loki datasource name, uid, or id |
| `explore_url_only` | off | Skip the API call |

Examples:

- Histogram + recent logs, last hour: `{ "query": "logger.level:error" }`
- Longer range: `{ "query": "status:500", "from": "now-6h" }`
- Count only: `{ "query": "message:timeout", "from": "now-24h", "mode": "count" }`
- Log documents only: `{ "query": "logger.level:error", "from": "now-15m", "mode": "logs", "limit": 25 }`
- Loki: `{ "query": "{app=\"checkout\"} |= \"error\"", "datasource": "Loki" }`
- Explore URL without calling Grafana: `{ "query": "logger.level:error", "from": "now-7d", "explore_url_only": true }`

`grafana_search` and `grafana_get` still search and fetch dashboards. 

## The Grafana rail

Open **Grafana** on the icon rail, or from the command palette. The sidebar lists firing alerts, pinned dashboards, your log searches, and every dashboard by folder. Its search box filters all of them. The pane has three tabs, and leaving the section keeps your place.

### Dashboards

| | |
| --- | --- |
| Panels | Time series, bars, stats, gauges, bar gauges, pies (as ranked bars), tables, logs, and text, laid out as in Grafana. Rows fold. Units, decimals, thresholds, and stacking come from the panel. Images in text panels are not loaded |
| Reading a chart | Point at it, or focus it and press Left and Right. Click a name in the legend to hide a series |
| Zoom | Drag across a chart. The whole dashboard moves to that range. **Reset zoom** goes back |
| One panel | **View** shows it large, with last, min, max, and average for each series, and the query |
| Range | Presets, or your own: `now-3h`, `now-1d/d`, or `2026-01-31 14:00` |
| Refresh | By hand, or every 15s, 30s, 1m, or 5m. It pauses while the window is hidden |
| Variables | Query, custom, text, datasource, interval, and constant. Multi-value variables take several. Ad-hoc filters and repeated panels are left alone |
| Annotations | Markers on the charts. Click one for its text, plus links for any commit or PR it names in a linked repo |

A dashboard loads up to 60 panels. When it has more, the pane says so.

### Logs

Pick a datasource and search with Lucene (Elasticsearch) or LogQL (Loki). Drag across the volume chart to narrow the time. Level chips filter the lines already loaded, and **Load older lines** fetches the next 100.

Open a line for its full message, its fields, and links to the file and line in a linked repo. **+** and **−** on a field add it to the query or leave it out. **Show trace** finds the trace in Tempo or Jaeger and draws its spans in order.

The summary beside the lines is worked out in Locus. **Write a fuller brief** sends the log excerpts to your model. Star a search to save it. Saved searches stay when newer ones push the rest out.

### Alerts

Firing alerts, the most severe first, checked every minute. **Open panel** goes to the panel that fired, from 15 minutes before it started. **Search logs** looks for the service or host in the alert's labels. If Grafana cannot be reached, the tab says so.

### Investigate

Starts an Ops loop agent with the query, the range, and what you were looking at. Log excerpts and alert text are wrapped as untrusted data. A panel's PromQL or SQL is labelled as a panel query, not a log search.

### Endpoints

| Endpoint | |
| --- | --- |
| `GET /api/grafana/dashboards`, `POST /api/grafana/dashboards/:uid/query` | List dashboards, and run one. `panelId` runs a single panel |
| `POST /api/grafana/query` | Search logs. `remember: false` leaves it out of the recent searches |
| `GET /api/grafana/recents`, `POST` and `DELETE /api/grafana/recents/:id` | Recent searches. `POST` with `{ "saved": true }` saves one |
| `GET /api/grafana/alerts` | Grafana Alertmanager, then the Prometheus alerts API |
| `GET`, `POST /api/grafana/pins`, `DELETE /api/grafana/pins/:uid` | Pinned dashboards |

Grafana 9+ uses `/api/ds/query` for Prometheus, Loki, Elasticsearch, SQL, and the rest. Grafana 8.5 Elasticsearch panels fall back to the same datasource proxy as `grafana_query`. Other 8.5 panel types show **Open in Grafana** when live query is missing.

## CLI

```
npx locus grafana status
npx locus grafana dashboards [query]
npx locus grafana get <uid-or-title> [--from now-1h] [--to now]
npx locus grafana query <lucene|logql> [--from now-1h] [--to now] [--datasource name] [--limit 25]
```

Recent and saved searches are kept in `~/.locus/grafana/recents.json`, and pins in `~/.locus/grafana/pins.json`. Tokens never leave the vault.

## Automations

On webhook jobs, list `grafana_query` (and any other `grafana_*` names) in **Allowed MCP / integration tools**. Empty means no first-party Grafana tools on that job. See [webhook-automations.md](webhook-automations.md).
