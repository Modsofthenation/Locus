import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, type Dispatch } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentSession,
  GrafanaDashboardQueryResult,
  GrafanaPanelResult,
  LocusConfig,
} from "@locus/shared";
import { api } from "@/lib/api";
import {
  grafanaState,
  openGrafanaDashboard,
  resetGrafanaNav,
  searchGrafanaLogs,
  setGrafanaRefresh,
  showGrafanaView,
  zoomGrafanaRange,
} from "@/lib/grafanaNav";
import { Store, initialState, type Action, type UiState } from "@/state/store";
import { GrafanaPane } from "./Grafana";
import { GrafanaCatalog } from "./GrafanaCatalog";
import { toggleVariableValue } from "./GrafanaControls";
import { logFields } from "./GrafanaLogs";
import { panelLogSource } from "./GrafanaPanels";
import { traceRows } from "./GrafanaTrace";
import { mergeLines } from "./useGrafanaLogs";

vi.mock("@/lib/api", () => ({
  api: {
    grafanaStatus: vi.fn(),
    grafanaRecents: vi.fn(),
    grafanaSaveRecent: vi.fn(),
    grafanaRemoveRecent: vi.fn(),
    grafanaDashboards: vi.fn(),
    grafanaDashboardQuery: vi.fn(),
    grafanaQuery: vi.fn(),
    grafanaTrace: vi.fn(),
    grafanaBrief: vi.fn(),
    grafanaInvestigate: vi.fn(),
    grafanaAlerts: vi.fn(),
    grafanaPins: vi.fn(),
    grafanaPin: vi.fn(),
    grafanaUnpin: vi.fn(),
    grafanaTraceHop: vi.fn(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "grafana.css"), "utf8");
const link = {
  repoId: "r1",
  repoName: "billing",
  url: "https://github.com/acme/billing",
  path: "src/charge.ts",
  line: 12,
  reason: "file src/charge.ts",
  score: 10,
};
const connected: UiState = {
  ...initialState,
  section: "grafana",
  config: {
    ...(initialState.config ?? ({} as LocusConfig)),
    integrations: [
      {
        id: "g1",
        kind: "grafana",
        name: "Grafana",
        enabled: true,
        baseUrl: "https://g",
        token: "••••",
      },
    ],
  } as LocusConfig,
};

function panel(patch: Partial<GrafanaPanelResult>): GrafanaPanelResult {
  return {
    id: 1,
    title: "Latency",
    type: "timeseries",
    gridPos: { x: 0, y: 0, w: 12, h: 8 },
    queries: ["rate(x[5m])"],
    ...patch,
  };
}

function board(patch: Partial<GrafanaDashboardQueryResult> = {}): GrafanaDashboardQueryResult {
  return {
    uid: "check",
    title: "Checkout",
    url: "https://g/d/check",
    from: "now-6h",
    to: "now",
    panels: [
      panel({
        display: { unit: "ms" },
        series: [
          { name: "api", points: points([100, 200, 300]) },
          { name: "web", points: points([10, null, 30]) },
        ],
      }),
    ],
    ...patch,
  };
}

function points(values: Array<number | null>) {
  const start = Date.now() - 3_600_000;
  return values.map((value, i) => ({ t: start + i * 60_000, value }));
}

function logPage(count = 1, patch = {}) {
  return {
    lucene: "logger.level:error",
    explore_url: "https://g/explore",
    from: "now-1h",
    to: "now",
    count,
    histogram: [{ t: Date.now() - 60_000, count }],
    datasource: { name: "logs" },
    logs: Array.from({ length: count }, (_, i) => ({
      timestamp: new Date(1_790_000_000_000 - i * 1_000).toISOString(),
      level: i % 2 ? "warn" : "error",
      message: `TimeoutError ${i} at src/charge.ts:12`,
      source: { service: "billing", kubernetes: { pod: "p-1" } },
    })),
    links: [link],
    ...patch,
  };
}

describe("Grafana", () => {
  let root: Root | undefined;
  let host: HTMLDivElement;
  let dispatch: Dispatch<Action>;

  beforeEach(() => {
    vi.resetAllMocks();
    resetGrafanaNav();
    vi.mocked(api.grafanaStatus).mockResolvedValue({
      connected: true,
      baseUrl: "https://g",
      datasources: [
        { name: "logs", type: "elasticsearch", isDefault: true },
        { name: "Loki", type: "loki" },
        { name: "Prom", type: "prometheus" },
      ],
    });
    vi.mocked(api.grafanaRecents).mockResolvedValue([]);
    vi.mocked(api.grafanaAlerts).mockResolvedValue([]);
    vi.mocked(api.grafanaPins).mockResolvedValue([]);
    vi.mocked(api.grafanaDashboards).mockResolvedValue([
      { uid: "check", title: "Checkout", folderTitle: "Payments", tags: ["prod"] },
      { uid: "pg", title: "Postgres", tags: ["db"] },
    ]);
    vi.mocked(api.grafanaDashboardQuery).mockResolvedValue(board());
    vi.mocked(api.grafanaQuery).mockResolvedValue(logPage());
    vi.mocked(api.grafanaTrace).mockResolvedValue({
      signals: [],
      links: [],
      suggestedQueries: [],
    });
    vi.mocked(api.grafanaInvestigate).mockResolvedValue({ sessionId: "s1", created: true });
  });

  afterEach(() => {
    act(() => root?.unmount());
    host.remove();
    vi.useRealTimers();
  });

  async function render(state: UiState = connected, filter?: string): Promise<void> {
    host = document.createElement("div");
    document.body.appendChild(host);
    dispatch = vi.fn() as unknown as Dispatch<Action>;
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <Store.Provider value={{ state, dispatch }}>
          {filter == null ? null : <GrafanaCatalog filter={filter} />}
          <GrafanaPane />
        </Store.Provider>,
      );
    });
    await settle();
  }
  async function settle(): Promise<void> {
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  }
  function button(name: string | RegExp): HTMLButtonElement {
    const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find((el) => {
      const text = el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "";
      return typeof name === "string" ? text === name : name.test(text);
    });
    if (!found) throw new Error(`No button ${name}`);
    return found;
  }
  async function click(el: Element | null | undefined): Promise<void> {
    expect(el).toBeTruthy();
    act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await settle();
  }
  async function go(change: () => void): Promise<void> {
    act(change);
    await settle();
  }

  it("asks to add Grafana when the integration is missing", async () => {
    await render({ ...connected, config: { ...connected.config!, integrations: [] } });
    expect(host.textContent).toContain("Connect Grafana");
    expect(api.grafanaStatus).not.toHaveBeenCalled();
    await click(button("Add Grafana"));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "settings", open: true }),
    );
  });

  it("waits for settings instead of flashing the connect card", async () => {
    await render({ ...connected, config: null });
    expect(host.querySelector("[data-testid=grafana-booting]")).toBeTruthy();
    expect(host.textContent).not.toContain("Connect Grafana");
  });

  it("says so when Grafana does not answer", async () => {
    vi.mocked(api.grafanaStatus).mockResolvedValue({
      connected: true,
      datasources: [],
      error: "HTTP 401",
    });
    await render();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("HTTP 401");
  });

  it("filters dashboards by tag and pins one", async () => {
    vi.mocked(api.grafanaPin).mockResolvedValue([{ uid: "pg", title: "Postgres", at: "" }]);
    await render();
    await click(button("db 1"));
    expect(host.querySelector(".grafana-cards")?.textContent).toContain("Postgres");
    expect(host.textContent).not.toContain("Checkout");
    await click(button("Pin Postgres"));
    expect(api.grafanaPin).toHaveBeenCalledWith({ uid: "pg", title: "Postgres" });
    expect(button("Unpin Postgres").getAttribute("aria-pressed")).toBe("true");
  });

  it("draws a dashboard with axes, a legend, and gaps", async () => {
    await render();
    await click(host.querySelector(".grafana-cards button"));
    expect(api.grafanaDashboardQuery).toHaveBeenCalledWith("check", {});
    expect(host.querySelector(".grafana-dash h2")?.textContent).toBe("Checkout");
    const ticks = [...host.querySelectorAll(".grafana-tick")].map((el) => el.textContent);
    expect(ticks).toContain("200 ms");
    expect(host.querySelectorAll(".grafana-line")).toHaveLength(2);
    await click(button("web"));
    expect(host.querySelectorAll(".grafana-line")).toHaveLength(1);
  });

  it("reads chart values with the arrow keys", async () => {
    await render();
    await go(() => openGrafanaDashboard("check"));
    act(() =>
      host
        .querySelector(".grafana-chart")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.querySelector(".grafana-tooltip")?.textContent).toContain("300 ms");
    expect(host.querySelector(".grafana-chart [aria-live]")?.textContent).toContain("api 300 ms");
  });

  it("groups panels under collapsible rows and says when some are missing", async () => {
    vi.mocked(api.grafanaDashboardQuery).mockResolvedValue(
      board({
        panels: [
          panel({ id: 1, title: "Up", sectionId: "a" }),
          panel({ id: 2, title: "Disk", sectionId: "b" }),
        ],
        sections: [
          { id: "a", title: "Overview", collapsed: false },
          { id: "b", title: "Database", collapsed: true },
        ],
        panelTotal: 9,
      }),
    );
    await render();
    await go(() => openGrafanaDashboard("check"));
    const titles = () =>
      [...host.querySelectorAll(".grafana-panel h4")].map((el) => el.textContent);
    expect(titles()).toEqual(["Up"]);
    expect(host.textContent).toContain("first 2 of 9 panels");
    await click(button(/^Database/));
    expect(titles()).toEqual(["Up", "Disk"]);
  });

  it("shows one panel large with a table of its series", async () => {
    await render();
    await go(() => openGrafanaDashboard("check"));
    await click(button("View Latency"));
    const row = host.querySelector(".grafana-focus tbody tr");
    expect(row?.textContent).toContain("300 ms");
    expect(row?.textContent).toContain("200 ms");
    expect(host.querySelector(".grafana-query-text")?.textContent).toContain("rate(x[5m])");
    await click(button("Investigate"));
    expect(api.grafanaInvestigate).toHaveBeenCalledWith(
      expect.objectContaining({ query: "rate(x[5m])", panelType: "timeseries" }),
    );
    expect(dispatch).toHaveBeenCalledWith({ type: "select", id: "s1" });
  });

  it("retries one failed panel without reloading the rest", async () => {
    vi.mocked(api.grafanaDashboardQuery)
      .mockResolvedValueOnce(board({ panels: [panel({ error: "bad_data" }), panel({ id: 2 })] }))
      .mockResolvedValueOnce(board({ panels: [panel({ text: "back" })] }));
    await render();
    await go(() => openGrafanaDashboard("check"));
    expect(host.textContent).toContain("bad_data");
    await click(button("Retry"));
    expect(api.grafanaDashboardQuery).toHaveBeenLastCalledWith("check", { panelId: 1 });
    expect(host.textContent).not.toContain("bad_data");
    expect(host.querySelectorAll(".grafana-panel")).toHaveLength(2);
  });

  it("does not load images from a dashboard's text panel", async () => {
    vi.mocked(api.grafanaDashboardQuery).mockResolvedValue(
      board({ panels: [panel({ type: "text", text: "**Runbook** ![x](https://evil/x.png)" })] }),
    );
    await render();
    await go(() => openGrafanaDashboard("check"));
    expect(host.querySelector(".grafana-md strong")?.textContent).toBe("Runbook");
    expect(host.querySelector(".grafana-md img")).toBeNull();
  });

  it("ignores a slower dashboard after another one is opened", async () => {
    let slow: (value: GrafanaDashboardQueryResult) => void = () => undefined;
    vi.mocked(api.grafanaDashboardQuery)
      .mockImplementationOnce(() => new Promise((resolve) => (slow = resolve)))
      .mockResolvedValueOnce(board({ uid: "pg", title: "Postgres" }));
    await render();
    await go(() => openGrafanaDashboard("check"));
    expect(host.querySelector(".ui-skeleton")).toBeTruthy();
    await go(() => openGrafanaDashboard("pg"));
    await go(() => slow(board()));
    expect(host.querySelector(".grafana-dash h2")?.textContent).toBe("Postgres");
    expect(host.querySelectorAll(".grafana-panel")).toHaveLength(1);
  });

  it("applies a variable and zooms, then goes back to the saved range", async () => {
    vi.mocked(api.grafanaDashboardQuery).mockResolvedValue(
      board({
        variables: [
          {
            name: "svc",
            label: "Service",
            type: "custom",
            current: "a",
            options: [
              { text: "a", value: "a" },
              { text: "b", value: "b" },
            ],
            multi: true,
            includeAll: false,
          },
          {
            name: "secret",
            label: "Hidden one",
            type: "constant",
            current: "x",
            options: [],
            multi: false,
            includeAll: false,
            hidden: true,
          },
        ],
      }),
    );
    await render();
    await go(() => openGrafanaDashboard("check"));
    expect(host.textContent).not.toContain("Hidden one");
    act(() => host.querySelector<HTMLElement>(".grafana-var summary")!.click());
    await settle();
    const option = [
      ...document.querySelectorAll<HTMLElement>(".grafana-var [role=menuitemcheckbox]"),
    ].find((el) => el.textContent?.includes("b"));
    await click(option);
    expect(api.grafanaDashboardQuery).toHaveBeenLastCalledWith("check", {
      variables: { svc: "a|b" },
    });
    await go(() => zoomGrafanaRange(1_000, 61_000));
    expect(api.grafanaDashboardQuery).toHaveBeenLastCalledWith(
      "check",
      expect.objectContaining({ from: new Date(1_000).toISOString() }),
    );
    await click(button("Reset zoom"));
    expect(api.grafanaDashboardQuery).toHaveBeenLastCalledWith("check", {
      variables: { svc: "a|b" },
    });
  });

  it("refreshes on a timer while the window is visible", async () => {
    await render();
    await go(() => openGrafanaDashboard("check"));
    vi.useFakeTimers();
    act(() => setGrafanaRefresh(15_000));
    const before = vi.mocked(api.grafanaDashboardQuery).mock.calls.length;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(api.grafanaDashboardQuery).toHaveBeenCalledTimes(before);
    hidden.mockReturnValue(false);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(api.grafanaDashboardQuery).toHaveBeenCalledTimes(before + 1);
    hidden.mockRestore();
  });

  it("searches logs, links a file to a repo, and starts an agent", async () => {
    await render({
      ...connected,
      sessions: [{ id: "chat", repoId: "r1", runtime: "host" } as AgentSession],
    });
    await go(() => showGrafanaView("logs"));
    expect(api.grafanaQuery).not.toHaveBeenCalled();
    await click(button("Show errors"));
    expect(api.grafanaQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "logger.level:error",
        from: "now-1h",
        datasource: "logs",
        remember: true,
      }),
    );
    await click(button(/^billing · src\/charge/));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "openWorkspace",
        open: expect.objectContaining({ sessionId: "chat", path: "src/charge.ts", line: 12 }),
      }),
    );
    await click(button("Start an agent"));
    expect(api.grafanaInvestigate).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "logger.level:error",
        to: "now",
        repoId: "r1",
        language: "lucene",
      }),
    );
  });

  it("filters by level and by a field of the picked line", async () => {
    vi.mocked(api.grafanaQuery).mockResolvedValue(logPage(4));
    await render();
    await go(() => searchGrafanaLogs({ query: "logger.level:error" }));
    await click(button("Warn 2"));
    expect(host.querySelectorAll(".grafana-line-row")).toHaveLength(2);
    await click(host.querySelector(".grafana-line-row"));
    expect(host.querySelector(".grafana-fields")?.textContent).toContain("kubernetes.pod");
    await click(button("Exclude service billing"));
    expect(api.grafanaQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "logger.level:error AND NOT service:billing" }),
    );
    expect(host.querySelector<HTMLInputElement>(".grafana-query-input")?.value).toContain("NOT");
  });

  it("pages back through older lines without repeating any", async () => {
    const first = logPage(100);
    const last = first.logs[99]!;
    vi.mocked(api.grafanaQuery)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(
        logPage(0, {
          logs: [last, { ...last, timestamp: "2026-01-01T00:00:00.000Z", message: "older one" }],
        }),
      );
    await render();
    await go(() => searchGrafanaLogs({ query: "logger.level:error" }));
    await click(button("Load older lines"));
    expect(api.grafanaQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: last.timestamp, mode: "logs", remember: false }),
    );
    expect(host.querySelectorAll(".grafana-line-row")).toHaveLength(101);
    expect(host.textContent).toContain("Start of the range");
  });

  it("keeps its place when you leave, and does not log the search again", async () => {
    await render();
    await go(() => searchGrafanaLogs({ query: "level:warn" }));
    act(() => root!.unmount());
    host.remove();
    await render();
    expect(host.querySelector<HTMLInputElement>(".grafana-query-input")?.value).toBe("level:warn");
    expect(api.grafanaQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "level:warn", remember: false }),
    );
    expect(api.grafanaStatus).toHaveBeenCalledTimes(1);
  });

  it("does not carry Lucene over to Loki", async () => {
    await render();
    await go(() => searchGrafanaLogs({ query: "logger.level:error" }));
    act(() => host.querySelector<HTMLElement>(".grafana-search summary")!.click());
    await settle();
    await click(
      [...document.querySelectorAll(".grafana-search [role=menuitem]")].find((el) =>
        el.textContent?.includes("Loki"),
      ),
    );
    const input = host.querySelector<HTMLInputElement>(".grafana-query-input")!;
    expect(input.value).toBe("");
    expect(input.getAttribute("aria-label")).toBe("LogQL query");
  });

  it("orders alerts by severity and opens the panel that fired", async () => {
    vi.mocked(api.grafanaAlerts).mockResolvedValue([
      {
        fingerprint: "b",
        name: "DiskFilling",
        state: "firing",
        labels: { severity: "warning", service: "postgres" },
      },
      {
        fingerprint: "a",
        name: "LatencyHigh",
        state: "firing",
        startsAt: new Date(Date.now() - 600_000).toISOString(),
        labels: { severity: "critical" },
        dashboardUid: "check",
        panelId: 1,
      },
    ]);
    await render();
    await click(button("Alerts2"));
    const names = [...host.querySelectorAll(".grafana-alert-head h3")].map((el) => el.textContent);
    expect(names).toEqual(["LatencyHigh", "DiskFilling"]);
    await click(button("Open panel"));
    expect(grafanaState().nav).toMatchObject({ dashboardUid: "check", panelId: 1 });
    expect(host.querySelector(".grafana-focus")).toBeTruthy();
    await go(() => showGrafanaView("alerts"));
    const searches = [...host.querySelectorAll("button")].filter(
      (el) => el.textContent === "Search logs",
    );
    await click(searches[1]);
    expect(api.grafanaQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "service:postgres" }),
    );
  });

  it("does not call failed alerts quiet", async () => {
    vi.mocked(api.grafanaAlerts).mockRejectedValue(new Error("HTTP 403"));
    await render();
    await go(() => showGrafanaView("alerts"));
    expect(host.textContent).toContain("HTTP 403");
    expect(host.textContent).not.toContain("Nothing is firing");
  });

  it("lists alerts, searches, and dashboards in the sidebar, and filters them", async () => {
    vi.mocked(api.grafanaRecents).mockResolvedValue([
      { id: "1", query: "level:warn", from: "now-6h", to: "now", at: "", datasource: "logs" },
    ]);
    await render(connected, "");
    const side = () => host.querySelector(".grafana-catalog")!;
    expect(side().textContent).toContain("Last 6 hours");
    await click(side().querySelector(".grafana-recent button"));
    expect(api.grafanaQuery).toHaveBeenCalledWith(
      expect.objectContaining({ query: "level:warn", from: "now-6h" }),
    );
    act(() => root!.unmount());
    host.remove();
    await render(connected, "postg");
    expect(side().textContent).toContain("Postgres");
    expect(side().textContent).not.toContain("Checkout");
  });

  it("moves between tabs with the arrow keys", async () => {
    await render();
    act(() =>
      host
        .querySelector("[role=tab]")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(host.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("Logs");
    expect(document.activeElement?.textContent).toBe("Logs");
  });

  it("stacks panels and swaps the log detail on narrow panes", () => {
    expect(css).toMatch(/container: grafana \/ inline-size/);
    expect(css).toMatch(/@container grafana \(max-width: 860px\)/);
    expect(css).toMatch(/\.grafana-panel \{\s*grid-column: 1 \/ -1;/);
  });
});

describe("Grafana helpers", () => {
  it("toggles values of a multi variable", () => {
    expect(toggleVariableValue("a", "b")).toBe("a|b");
    expect(toggleVariableValue("a|b", "a")).toBe("b");
    expect(toggleVariableValue("a", "a")).toBe("a");
    expect(toggleVariableValue("$__all", "b")).toBe("b");
    expect(toggleVariableValue("a|b", "$__all")).toBe("$__all");
  });

  it("only sends log queries to the log search", () => {
    const sources = [
      { name: "Loki", uid: "l1", type: "loki" },
      { name: "Prom", uid: "p1", type: "prometheus" },
    ];
    expect(panelLogSource(panel({ type: "logs", datasource: "l1" }), sources)?.name).toBe("Loki");
    expect(panelLogSource(panel({ datasource: "l1" }), sources)).toBeUndefined();
    expect(panelLogSource(panel({ type: "logs", datasource: "Prom" }), sources)).toBeUndefined();
  });

  it("nests spans, and keeps orphans and cycles", () => {
    const span = (spanId: string, parentSpanId?: string) => ({
      traceId: "t",
      spanId,
      parentSpanId,
    });
    const rows = traceRows([span("c", "b"), span("a"), span("b", "a"), span("x", "gone")]);
    expect(rows.map((row) => `${row.depth}${row.span.spanId}`)).toEqual(["0a", "1b", "2c", "0x"]);
    expect(traceRows([span("p", "q"), span("q", "p")])).toHaveLength(2);
  });

  it("flattens fields and keeps two identical lines from one page", () => {
    expect(logFields({ a: { b: 1 }, list: [1], none: null })).toEqual([
      { key: "a.b", value: "1" },
      { key: "list", value: "[1]" },
    ]);
    const line = { timestamp: "t", message: "m" };
    const page = mergeLines([], [line, line]);
    expect(page).toHaveLength(2);
    expect(mergeLines(page, [line])).toHaveLength(2);
  });
});
