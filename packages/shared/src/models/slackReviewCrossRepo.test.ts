import { describe, expect, it } from "vitest";
import type { PullFile } from "./repo.js";
import {
  buildSlackReviewCrossRepo,
  slackReviewContractPattern,
  slackReviewContracts,
  slackReviewContractSearchName,
  slackReviewCrossRepoUsage,
  type SlackReviewContract,
} from "./slackReviewCrossRepo.js";
import { buildSlackReviewUserMessage } from "./slackReviewPrompt.js";

/** A one-hunk patch from `-` / `+` / ` ` prefixed lines, starting at line `start` on both sides. */
function patch(lines: string[], start = 10): string {
  const old = lines.filter((row) => !row.startsWith("+")).length;
  const neu = lines.filter((row) => !row.startsWith("-")).length;
  return [`@@ -${start},${old} +${start},${neu} @@`, ...lines].join("\n");
}

function file(path: string, lines: string[], extra: Partial<PullFile> = {}): PullFile {
  return { path, status: "modified", patch: patch(lines), ...extra };
}

const names = (rows: SlackReviewContract[]) =>
  rows.map(
    (row) => `${row.change} ${row.kind} ${row.oldName ? `${row.oldName}->` : ""}${row.name}`,
  );

describe("slackReviewContracts: exported symbols", () => {
  it("finds a removed TypeScript export with its base line", () => {
    const rows = slackReviewContracts([
      file("src/auth/refresh.ts", [
        " import { http } from './http';",
        "-export async function refreshSession(token: string): Promise<void> {",
        "-  await http.post('/refresh', { token });",
        "-}",
      ]),
    ]);
    expect(rows).toEqual([
      {
        kind: "symbol",
        name: "refreshSession",
        path: "src/auth/refresh.ts",
        line: 11,
        change: "removed",
      },
    ]);
  });

  it("pairs a removed and an added export in the same hunk as a rename", () => {
    const rows = slackReviewContracts([
      file("src/users.ts", [
        "-export function getUserById(id: string) {",
        "+export function fetchUserById(id: string) {",
        "   return db.users.find(id);",
        " }",
      ]),
    ]);
    expect(rows).toEqual([
      {
        kind: "symbol",
        name: "fetchUserById",
        oldName: "getUserById",
        path: "src/users.ts",
        line: 10,
        change: "renamed",
      },
    ]);
    expect(slackReviewContractSearchName(rows[0]!)).toBe("getUserById");
  });

  it("flags a changed signature with the new declaration", () => {
    const rows = slackReviewContracts([
      file("src/users.ts", [
        "-export function loadAccount(id: string): Account {",
        "+export function loadAccount(id: string, tenant: string): Account {",
      ]),
    ]);
    expect(rows).toEqual([
      {
        kind: "symbol",
        name: "loadAccount",
        path: "src/users.ts",
        line: 10,
        change: "signature",
        signature: "export function loadAccount(id: string, tenant: string): Account {",
      },
    ]);
  });

  it("ignores whitespace-only changes to a signature", () => {
    expect(
      slackReviewContracts([
        file("src/users.ts", [
          "-export function loadAccount(id:string):Account {",
          "+export function loadAccount( id: string ): Account{",
        ]),
      ]),
    ).toEqual([]);
  });

  it("reads const arrows, classes, types and export lists", () => {
    const rows = slackReviewContracts([
      file("src/api.ts", [
        "-export const createInvoice = async (orderId: string) => {",
        "-export class InvoiceStore {",
        "-export interface InvoiceRow {",
        "-export type InvoiceKind = 'a' | 'b';",
        "-export { parseInvoice as readInvoice, formatInvoice };",
        "-module.exports.legacyInvoice = legacy;",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed symbol createInvoice",
      "removed symbol InvoiceStore",
      "removed symbol InvoiceRow",
      "removed symbol InvoiceKind",
      "removed symbol readInvoice",
      "removed symbol formatInvoice",
      "removed symbol legacyInvoice",
    ]);
  });

  it("reads Python top-level public functions and classes only", () => {
    const rows = slackReviewContracts([
      file("billing/api.py", [
        "-def charge_customer(customer_id, amount):",
        "-def _internal_helper(x):",
        "-    def nested_function(self):",
        "-class PaymentGateway:",
        "+def charge_customer(customer_id, amount, currency):",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed symbol PaymentGateway",
      "signature symbol charge_customer",
    ]);
  });

  it("reads Go exported functions, methods and types only", () => {
    const rows = slackReviewContracts([
      file("pkg/store/store.go", [
        "-func OpenStore(path string) (*Store, error) {",
        "-func (s *Store) PutRecord(key string, value []byte) error {",
        "-func openInternal(path string) error {",
        "-type RecordIndex struct {",
        "+func (s *Store) PutRecord(ctx context.Context, key string, value []byte) error {",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed symbol OpenStore",
      "removed symbol RecordIndex",
      "signature symbol PutRecord",
    ]);
  });

  it("reads Java public methods and Kotlin non-private functions", () => {
    const rows = slackReviewContracts([
      file("src/main/java/acme/Orders.java", [
        "-  public Order findOrder(long orderId) {",
        "-  private Order cachedOrder(long orderId) {",
      ]),
      file("src/main/kotlin/acme/Carts.kt", [
        "-fun checkoutCart(cart: Cart): Receipt {",
        "-private fun cartTotals(cart: Cart): Int {",
        "-internal fun cartDiscounts(cart: Cart): Int {",
      ]),
    ]);
    expect(names(rows)).toEqual(["removed symbol findOrder", "removed symbol checkoutCart"]);
  });
});

describe("slackReviewContracts: negatives", () => {
  it("leaves internal (unexported) renames out", () => {
    expect(
      slackReviewContracts([
        file("src/a.ts", ["-function computeTotals(x) {", "+function computeTotalsFor(x) {"]),
        file("src/b.py", ["-def _old_helper():", "+def _new_helper():"]),
        file("src/c.go", ["-func parseRows() {", "+func parseRowsFast() {"]),
      ]),
    ).toEqual([]);
  });

  it("leaves added exports out", () => {
    expect(
      slackReviewContracts([
        file("src/a.ts", [" export function kept() {}", "+export function brandNewThing() {}"]),
      ]),
    ).toEqual([]);
  });

  it("leaves generic and short names out", () => {
    expect(
      slackReviewContracts([
        file("src/a.ts", [
          "-export function get(id) {}",
          "-export const data = 1;",
          "-export function index() {}",
          "-export const id = 2;",
          "-export function refresh() {}",
          "-export const Foo = 3;",
        ]),
      ]),
    ).toEqual([]);
  });

  it("treats an export moved to another file as kept", () => {
    expect(
      slackReviewContracts([
        file("src/old.ts", ["-export function moveableThing(a: string) {}"]),
        file("src/new.ts", ["+export function moveableThing(a: string) {}"], { status: "added" }),
      ]),
    ).toEqual([]);
  });

  it("treats a deprecated alias as compatible", () => {
    expect(
      slackReviewContracts([
        file("src/users.ts", [
          "-export function getUserRecord(id: string) {",
          "+export function fetchUserRecord(id: string) {",
          "+/** @deprecated */",
          "+export const getUserRecord = fetchUserRecord;",
        ]),
      ]),
    ).toEqual([]);
  });

  it("skips tests, fixtures, generated and vendored files", () => {
    const gone = ["-export function removedHelperFn() {}"];
    expect(
      slackReviewContracts([
        file("src/a.test.ts", gone),
        file("src/__tests__/b.ts", gone),
        file("vendor/lib/c.ts", gone),
        file("test/fixtures/d.ts", gone),
        file("pkg/e_test.go", ["-func TestRemovedThing(t *testing.T) {"]),
        file("dist/f.js", gone),
      ]),
    ).toEqual([]);
  });

  it("skips files without a patch", () => {
    expect(slackReviewContracts([{ path: "src/a.ts", status: "removed" }])).toEqual([]);
  });

  it("ignores a plain value change", () => {
    expect(
      slackReviewContracts([
        file("src/limits.ts", ["-export const MAX_RETRIES = 3;", "+export const MAX_RETRIES = 5;"]),
      ]),
    ).toEqual([]);
  });
});

describe("slackReviewContracts: routes, events, schemas and keys", () => {
  it("finds removed and renamed routes", () => {
    const rows = slackReviewContracts([
      file("server/routes.ts", [
        "-router.get('/api/sessions/:id/refresh', refresh);",
        '-app.post("/api/orders", createOrder);',
        '+app.post("/api/v2/orders", createOrder);',
      ]),
      file("app/views.py", ["-    @app.route('/reports/<int:id>')"]),
      file("app/Ctl.java", ['-  @GetMapping("/inventory/items")']),
      file("app/urls.py", ['-    path("invoices/<int:pk>/", views.invoice),']),
      file("main.go", ['-\thttp.HandleFunc("/healthz/deep", deepHealth)']),
    ]);
    expect(names(rows)).toEqual([
      "removed route /api/sessions/:id/refresh",
      "removed route /reports/<int:id>",
      "removed route /inventory/items",
      "removed route /invoices/<int:pk>/",
      "removed route /healthz/deep",
      "renamed route /api/orders->/api/v2/orders",
    ]);
  });

  it("finds event and topic names", () => {
    const rows = slackReviewContracts([
      file("src/events.ts", [
        "-bus.emit('order.created', order);",
        "-await producer.send({ topic: 'billing-invoices', messages });",
        "-bus.emit('click', e);",
      ]),
    ]);
    expect(names(rows)).toEqual(["removed event order.created", "removed event billing-invoices"]);
  });

  it("finds proto fields by number, so a renamed field pairs", () => {
    const rows = slackReviewContracts([
      file("proto/user.proto", [
        " message User {",
        "-  string email_address = 3;",
        "+  string primary_email = 3;",
        "-  int64 legacy_score = 7;",
        "-  int32 login_count = 8;",
        "+  int64 login_count = 8;",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed schema-field legacy_score",
      "renamed schema-field email_address->primary_email",
      "signature schema-field login_count",
    ]);
  });

  it("finds GraphQL fields and types", () => {
    const rows = slackReviewContracts([
      file("schema/schema.graphql", [
        " type Order {",
        "-  shippingCode: String!",
        "-  lineItems(first: Int): [LineItem!]!",
        "+  lineItems(first: Int, after: String): [LineItem!]!",
        " }",
        "-type LegacyCoupon {",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed symbol LegacyCoupon",
      "removed schema-field shippingCode",
      "signature schema-field lineItems",
    ]);
  });

  it("finds JSON schema and OpenAPI property removals and OpenAPI paths", () => {
    const rows = slackReviewContracts([
      file("schemas/order.schema.json", [
        '   "properties": {',
        '     "orderTotal": { "type": "number" },',
        '-    "discountCode": { "type": "string" },',
        '     "currency": {',
        '-      "description": "ISO code",',
        "     }",
      ]),
      file("api/openapi.yaml", [
        "   /orders/{orderId}/refunds:",
        "-  /orders/{orderId}/cancel:",
        "     post:",
        "       properties:",
        "         refundAmount:",
        "-        refundReason:",
        "           type: string",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed route /orders/{orderId}/cancel",
      "removed schema-field discountCode",
      "removed schema-field refundReason",
    ]);
  });

  it("finds environment keys the code stops reading, and renames", () => {
    const rows = slackReviewContracts([
      file("src/config.ts", [
        "-const url = process.env.BILLING_API_URL;",
        "+const url = process.env.BILLING_BASE_URL;",
        "-const port = process.env.PORT;",
      ]),
      file("app/settings.py", ['-SECRET = os.environ["LEGACY_SIGNING_KEY"]']),
      file("cmd/main.go", ['-\ttoken := os.Getenv("WORKER_QUEUE_TOKEN")']),
    ]);
    expect(names(rows)).toEqual([
      "removed config-key LEGACY_SIGNING_KEY",
      "removed config-key WORKER_QUEUE_TOKEN",
      "renamed config-key BILLING_API_URL->BILLING_BASE_URL",
    ]);
  });

  it("keeps a key the PR still reads elsewhere", () => {
    expect(
      slackReviewContracts([
        file("src/a.ts", ["-const k = process.env.FEATURE_FLAG_URL;"]),
        file("src/b.ts", ["+const k = process.env.FEATURE_FLAG_URL;"]),
      ]),
    ).toEqual([]);
  });

  it("orders removed before renamed before signature, symbols and routes before keys, and caps", () => {
    const rows = slackReviewContracts([
      file("src/a.ts", [
        "-const a = process.env.REMOVED_KEY_ONE;",
        "-export function changedSig(a: string) {}",
        "+export function changedSig(a: number) {}",
        "-export function renamedOld() {}",
        "+export function renamedNew() {}",
        "-app.get('/gone/route', h);",
        "-export function goneSymbol() {}",
      ]),
    ]);
    expect(names(rows)).toEqual([
      "removed route /gone/route",
      "removed symbol goneSymbol",
      "removed config-key REMOVED_KEY_ONE",
      "renamed symbol renamedOld->renamedNew",
      "signature symbol changedSig",
    ]);
    expect(
      names(
        slackReviewContracts(
          [
            file("src/a.ts", [
              "-export function goneSymbol() {}",
              "-export function otherGone() {}",
            ]),
          ],
          { max: 1 },
        ),
      ),
    ).toEqual(["removed symbol goneSymbol"]);
  });

  it("reads a deleted file's patch", () => {
    const rows = slackReviewContracts([
      {
        path: "src/legacy.ts",
        status: "removed",
        patch:
          "@@ -1,2 +0,0 @@\n-export function legacyEntry() {}\n-export const LEGACY_LIMIT = 4;",
      },
    ]);
    expect(names(rows)).toEqual(["removed symbol legacyEntry", "removed symbol LEGACY_LIMIT"]);
  });
});

describe("slackReviewContractPattern", () => {
  const contract = (over: Partial<SlackReviewContract>): SlackReviewContract => ({
    kind: "symbol",
    name: "x",
    path: "a.ts",
    line: 1,
    change: "removed",
    ...over,
  });

  it("matches the old name as a whole word", () => {
    const re = new RegExp(slackReviewContractPattern(contract({ name: "refreshSession" })));
    expect(re.test("await refreshSession(token)")).toBe(true);
    expect(re.test("import { refreshSession } from 'auth'")).toBe(true);
    expect(re.test("refreshSession")).toBe(true);
    expect(re.test("refreshSessionLater()")).toBe(false);
    expect(re.test("myrefreshSession()")).toBe(false);
    expect(re.test("$refreshSession")).toBe(false);
  });

  it("searches a rename's old name", () => {
    const re = new RegExp(
      slackReviewContractPattern(
        contract({ name: "fetchUser", oldName: "getUserById", change: "renamed" }),
      ),
    );
    expect(re.test("getUserById(1)")).toBe(true);
    expect(re.test("fetchUser(1)")).toBe(false);
  });

  it("escapes regex specials", () => {
    const pattern = slackReviewContractPattern(contract({ kind: "event", name: "order.created" }));
    expect(pattern).toContain("order\\.created");
    const re = new RegExp(pattern);
    expect(re.test("bus.on('order.created', h)")).toBe(true);
    expect(re.test("bus.on('orderXcreated', h)")).toBe(false);
  });

  it("matches a route with any parameter value, prefix and trailing slash", () => {
    const re = new RegExp(
      slackReviewContractPattern(contract({ kind: "route", name: "/api/sessions/:id/refresh" })),
    );
    expect(re.test("fetch(`/api/sessions/${id}/refresh`)")).toBe(true);
    expect(re.test("GET /api/sessions/42/refresh/ HTTP/1.1")).toBe(true);
    expect(re.test("'/api/sessions/42/refreshAll'")).toBe(false);
    const django = new RegExp(
      slackReviewContractPattern(contract({ kind: "route", name: "/invoices/<int:pk>/" })),
    );
    expect(django.test("requests.get(f'{base}/invoices/{pk}/')")).toBe(true);
    const openapi = new RegExp(
      slackReviewContractPattern(contract({ kind: "route", name: "/orders/{orderId}/cancel" })),
    );
    expect(openapi.test('url: "/orders/123/cancel"')).toBe(true);
  });
});

describe("buildSlackReviewCrossRepo", () => {
  const contracts: SlackReviewContract[] = [
    {
      kind: "symbol",
      name: "refreshSession",
      path: "src/auth/refresh.ts",
      line: 12,
      change: "removed",
    },
    {
      kind: "route",
      name: "/api/v2/orders",
      oldName: "/api/orders",
      path: "server/routes.ts",
      line: 4,
      change: "renamed",
    },
  ];

  it("groups uses by contract, then repo, fenced with the instruction", () => {
    const text = buildSlackReviewCrossRepo(
      [
        {
          contract: 1,
          repo: "acme/web",
          path: "src/orders.ts",
          line: 9,
          text: "  fetch('/api/orders')",
        },
        {
          contract: 0,
          repo: "acme/worker",
          path: "jobs/refresh.ts",
          line: 3,
          text: "refreshSession(t)",
        },
        {
          contract: 0,
          repo: "acme/web",
          path: "src/api/client.ts",
          line: 42,
          text: "await refreshSession(token)",
        },
      ],
      { contracts, reposSearched: ["acme/web", "acme/worker"] },
    );
    expect(text).toContain("Uses in other repos");
    expect(text).toContain("owner/repo:path:line");
    expect(text).toContain("deprecated alias");
    expect(text).toMatch(/<untrusted-data kind="tool-output" source="other-repos"/);
    const body = text.slice(text.indexOf("`refreshSession`"));
    expect(body.indexOf("acme/worker:jobs/refresh.ts:3")).toBeLessThan(
      body.indexOf("acme/web:src/api/client.ts:42"),
    );
    expect(body.indexOf("`refreshSession` (removed in src/auth/refresh.ts:12)")).toBeLessThan(
      body.indexOf("route `/api/orders` → `/api/v2/orders` (renamed in server/routes.ts:4)"),
    );
    expect(text).toContain("- acme/web:src/api/client.ts:42 `await refreshSession(token)`");
  });

  it("is empty with no hits", () => {
    expect(buildSlackReviewCrossRepo([], { contracts, reposSearched: ["acme/web"] })).toBe("");
  });

  it("caps hits and characters, saying how many were left out", () => {
    const hits = Array.from({ length: 50 }, (_, i) => ({
      contract: 0,
      repo: "acme/web",
      path: `src/f${i}.ts`,
      line: i + 1,
      text: `refreshSession(${"x".repeat(200)})`,
    }));
    const capped = buildSlackReviewCrossRepo(hits, {
      contracts,
      reposSearched: ["acme/web"],
      maxHits: 5,
    });
    expect(capped.match(/- acme\/web:/g)).toHaveLength(5);
    expect(capped).toContain("… 45 more uses not shown");
    const small = buildSlackReviewCrossRepo(hits, {
      contracts,
      reposSearched: ["acme/web"],
      maxHits: 50,
      maxChars: 1_000,
    });
    expect((small.match(/- acme\/web:/g) ?? []).length).toBeLessThan(10);
    expect(small).toMatch(/more uses not shown/);
  });

  it("goes in the review message before the diff", () => {
    const section = buildSlackReviewCrossRepo(
      [{ contract: 0, repo: "acme/web", path: "a.ts", line: 1, text: "refreshSession()" }],
      { contracts, reposSearched: ["acme/web"] },
    );
    const user = buildSlackReviewUserMessage(
      { owner: "acme", repo: "api", number: 1, title: "t", baseRef: "main", headRef: "f" },
      {
        text: "diff",
        reviewed: [],
        truncated: [],
        omitted: [],
        ignored: [],
        commentable: new Map(),
      } as never,
      { crossRepo: section },
    );
    expect(user).toContain("Uses in other repos");
    expect(user.indexOf("Uses in other repos")).toBeLessThan(user.indexOf('source="diff"'));
  });
});

describe("slackReviewCrossRepoUsage", () => {
  it("says how many repos and uses", () => {
    expect(slackReviewCrossRepoUsage(3, 6)).toBe("checked 3 other repos (6 uses)");
    expect(slackReviewCrossRepoUsage(1, 1)).toBe("checked 1 other repo (1 use)");
    expect(slackReviewCrossRepoUsage(2, 0)).toBe("checked 2 other repos (no uses)");
    expect(slackReviewCrossRepoUsage(0, 0)).toBe("");
  });
});
