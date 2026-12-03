# FreshFlow — Complete Project Guide & Specification Compliance

This guide explains how the **FreshFlow** application works from top to bottom, how to use every screen and workflow during a live review, and how the implementation satisfies every requirement in `CANDIDATE_BRIEF.md`, `MOCK_API_CONTRACT.md`, and `CANDIDATE_VERIFICATION_SCENARIOS.md`.

---

## 1. How the Project Is Organized

```text
src/app/
├── core/
│   ├── models/models.ts             # TypeScript interfaces for seed-data.json + runtime Allocations
│   ├── data/seed-data.json          # Initial wholesale dataset (8 customers, 12 products, 60 batches, 20 orders)
│   ├── domain/                      # Pure, framework-free business rules (easy to test & audit)
│   │   ├── eligibility.ts           # Shelf-life math, availableQty, evaluateBatch, FEFO ranking
│   │   ├── allocation.ts            # Multi-batch FEFO split planner + expiry urgency classification
│   │   ├── pricing.ts               # Contract agreement & promotion precedence + historical snapshot audit
│   │   └── credit.ts                # Credit exposure (outstanding + reservations) & ON_HOLD / CREDIT_BLOCK
│   ├── api/
│   │   ├── fresh-flow-api.ts        # Abstract DI contract (swappable with real HttpClient later)
│   │   └── mock-api.service.ts      # Single authoritative in-memory server with latency, version locks, idempotency
│   ├── state/
│   │   └── fresh-flow.store.ts      # Angular Signals root store, KPI derivations, stale-response guard, conflict modal
│   └── i18n/
│       └── i18n.service.ts          # Bilingual EN (LTR) / AR (RTL) translation & status labels
└── features/                        # Lazy-loaded routes via loadComponent
    ├── overview/                    # Operations Overview dashboard (/overview) linking directly to records
    ├── orders/                      # Orders directory (/orders) + tabbed Order Detail workspace (/orders/:id)
    ├── inventory/                   # Batch expiry triage, eligible-order matching, HOLD/QUARANTINE (/inventory)
    ├── fulfillment/                 # Cross-order dispatch queue, shipment history & substitutions (/fulfillment)
    └── customers/                   # Two-tab Credit & Accounts + Agreements & Price Simulator (/customers)
```

### Key Data Flow Rule
1. **UI components never read or mutate `seed-data.json` directly.** Every read and write passes through `FreshFlowStore` -> `FreshFlowApi` (`MockApiService`).
2. `MockApiService` deep-clones (`structuredClone`) every response so UI code cannot accidentally mutate server state.
3. Every write command includes:
   - `operationId`: guarantees **idempotency** (retrying after a `NETWORK` drop never double-allocates or double-ships).
   - `expectedBatchVersion` or `expectedOrderVersion`: guarantees **optimistic locking** (stale writes return `VERSION_CONFLICT` with the latest server entity).

---

## 2. How to Run & Test

```bash
npm install      # Install dependencies (once)
npm start        # Start dev server at http://localhost:4200
npm test         # Run Vitest unit tests (via ng test)
npm run build    # Verify production + SSR build
```

---

## 3. How to Use Each Area of the Application

### Top Bar & Simulation Tools (`app.html`)
- **Language Toggle (`العربية` / `English`):** Switches the entire interface between English (`LTR`) and Arabic (`RTL`) instantly via `I18nService` (`src/app/core/i18n/i18n.service.ts`), translating navigation, KPI cards, statuses, eligibility reasons, tables, and modals.
- **Navigation Bar:** Five lazy-loaded tabs (`Overview`, `Orders`, `Inventory & Expiry`, `Fulfillment & Subs`, `Customers & Pricing`) with live alert count pills.
- **Last Synced / Refresh / Auto-Sync:** Shows last sync time, lets you manually reload authoritative server state, or toggle 10-second polling (`Auto-Sync`).
- **Simulation Tools Drawer:**
  - **Shelf-Life Basis:** Switch between `ALLOCATION_DATE` (measured from `2026-12-01`) and `DELIVERY_DATE` (stricter, measured on each order's requested delivery date).
  - **Enable seed conflict EVT-001 on B-001:** Toggles deterministic concurrent operator interference on `B-001`.
  - **Simulate Other Operator (-10 on B-001):** Advances `B-001` on the server behind the UI's back so you can test stale-UI detection.
  - **Fail Next Write (Network):** Forces the very next write to fail with `NETWORK` (changing nothing) so you can click **Retry Same Operation** and prove idempotency.
  - **Reset Seed Data:** Restores the exact initial dataset at any time.

### Screen 1: Operations Overview (`/overview`)
- Displays clickable KPI tiles (`Pending Review`, `At-Risk Stock`, `Pending Substitutions`, `Ready to Dispatch`, `Credit & Hold Alerts`) and 4 operational alert panels linking directly to the corresponding filtered screen or `/orders/:id`.

### Screen 2: Orders Directory (`/orders`) & Order Detail (`/orders/:id`)
- **Orders List (`/orders`):** Search by Order ID or Customer Name, filter by Order Status (async stale-response guarded via `ordersQuerySeq`), inspect alert flags, create orders via **+ New Order** (Reactive Form with live price & eligibility preview), or click **Open & Allocate** to open `/orders/:id`.
- **Order Detail (`/orders/:id`):** Shows order version (`v#`), customer hold status, delivery date, min shelf life requirement, and live credit exposure bar (`Outstanding + Reservations / Limit`), split into **3 focused tabs**:
  - **Tab 1 — Items & FEFO Allocation:** Displays `Requested`, `Fulfilled`, `Session Allocated`, `Remaining to Allocate`, `Snapshot Price`, historical pricing mismatch alerts (e.g., `ORD-1014`), **Eligible vs Physical Stock**, **FEFO Split Preview**, **Auto-Allocate (FEFO)**, manual batch allocation/release with exact ineligibility reasons, and **Propose Substitution**.
  - **Tab 2 — Fulfillment & Dispatch:** Enter partial or full dispatch quantities for allocated lines and click **Dispatch Shipment** (`FUL-xxx`), reducing physical batch stock and transferring `creditReservation` to `outstandingBalance`.
  - **Tab 3 — Substitutions:** Review and **Approve** or **Reject** `PENDING_CUSTOMER_APPROVAL` requests while preserving original product, quantity, and price audit fields.

### Screen 3: Inventory & Expiry (`/inventory`)
- Lists all 60 batches sorted earliest-expiry first with `EXPIRED`, `CRITICAL` (0–2d), `URGENT` (3–4d), `WARNING` (5–7d), and `HEALTHY` (>7d) badges and EGP value at risk.
- **Eligible Open Orders column:** Clickable order badges linking straight to `/orders/:id` for near-expiry batches.
- **Status dropdown (`AVAILABLE` / `HOLD` / `QUARANTINE`):** Put compromised batches on hold/quarantine (with version checking) to block allocations immediately.
- **Sim -10 button:** Simulate another operator consuming 10 units on any batch on the server.

### Screen 4: Fulfillment & Substitutions Center (`/fulfillment`)
- Three cross-order tabs: **Ready to Dispatch** (links to `/orders/:id?tab=fulfillment`), **Shipment History** (all `FUL-xxx` records), and **Substitution Requests** (direct `Approve` / `Reject` actions across all orders).

### Screen 5: Customers & Pricing (`/customers`)
- Split into **2 clean tabs**:
  - **Credit & Accounts:** View all 8 customers, status, min shelf life, stacking policy, and credit exposure (`Outstanding + Reserved vs Limit`), **Record Payment**, or **Place Hold / Release Hold**.
  - **Agreements & Price Simulator:** Inspect active contracts & promotions and test any Customer + Product + Date in the **Pricing Precedence & Stacking Simulator**.

---

## 4. Verification Against `CANDIDATE_VERIFICATION_SCENARIOS.md`

| # | Scenario | Expected Result in FreshFlow | Verified By (Test File & Case) |
| --- | --- | --- | --- |
| 1 | **Inventory arithmetic** | `availableQty = max(0, receivedQty - allocatedQty)`, never negative. | `eligibility.spec.ts` -> *"available = received - allocated and never negative (scenario 1)"*; `mock-api.service.spec.ts` -> *"after refreshing the version the retry succeeds, and stock never goes negative (scenarios 3, 10)"* |
| 2 | **Allocation across batches** | Single order line splits across multiple eligible batches (FEFO) without exceeding requested qty. | `allocation.spec.ts` -> *"plans split FEFO allocation across multiple batches when first batch lacks full quantity (ORD-1001 OI-1)"* |
| 3 | **Insufficient stock** | Requests exceeding eligible stock reject (`INSUFFICIENT_STOCK`) without negative inventory; `createOrder` blocks shortfalls by default. | `mock-api.service.spec.ts` -> *"after refreshing the version the retry succeeds, and stock never goes negative"*, *"rejects new order creation when eligible inventory is insufficient or credit limit is exceeded"* |
| 4 | **Shelf-life rule** | `evaluateBatch` rejects batches expiring before delivery (`EXPIRES_BEFORE_DELIVERY`) or below `minimumRemainingShelfLifeDays` (`SHELF_LIFE_TOO_SHORT`) and surfaces reason in UI. | `eligibility.spec.ts` -> *"explains WHY a batch is ineligible: shelf life too short (scenario 4)"*, *"rejects a batch that expires before the delivery date"*; `mock-api.service.spec.ts` -> *"rejects a batch that fails the customer shelf-life rule with BATCH_INELIGIBLE"* |
| 5 | **Price snapshot** | Stored `OrderItem.unitPriceSnapshot` is immutable after order creation even if catalog/agreements change; `auditOrderItemPricing` highlights historical diffs read-only. | `mock-api.service.spec.ts` -> *"preserves historical OrderItem.unitPriceSnapshot even if catalog/agreements change later (scenario 5)"*; `pricing.spec.ts` -> *"audits historical order snapshots..."* |
| 6 | **Credit / account restriction** | Distinguishes `ACCOUNT_ON_HOLD` (e.g. `CUST-005`) from `CREDIT_BLOCK` (e.g. `CUST-001` headroom 902 EGP) and displays exposure bar. | `credit.spec.ts` -> *"blocks new order amount that would push customer past credit limit"*, *"blocks ON_HOLD customer with ACCOUNT_ON_HOLD"*; `mock-api.service.spec.ts` -> *"blocks allocation for an ON_HOLD customer"*, *"rejects new order creation when eligible inventory is insufficient or credit limit is exceeded"* |
| 7 | **Partial shipment** | `dispatchFulfillment` accumulates `fulfilledQty`, records `FUL-xxx` shipments, keeps `requestedQty` intact, and prevents over-allocating remaining qty. | `mock-api.service.spec.ts` -> *"prevents over-allocating beyond remaining unfulfilled qty on PARTIALLY_FULFILLED orders (ORD-1006)"*, *"creates an order with resolved contract/promo pricing snapshot and allows allocation + partial fulfillment"* |
| 8 | **Substitution** | `SubstitutionRequest` tracks `requestedProductId`, `proposedProductId`, `status` (`PENDING_CUSTOMER_APPROVAL` -> `APPROVED`/`REJECTED`), `proposedUnitPrice`, and preserves `substitutedFromProductId`, `originalRequestedQty`, `originalUnitPriceSnapshot`. | `mock-api.service.spec.ts` -> *"approves a substitution request, updates line product/price snapshot, and detects stale order version"* |
| 9 | **Stale response** | Monotonic `ordersQuerySeq` in `FreshFlowStore.fetchFilteredOrders` discards slower responses from older filters. | `fresh-flow.store.spec.ts` -> *"discards slower stale filter responses so older searches never overwrite newer results (scenario 9)"* |
| 10 | **Write conflict** | `expectedBatchVersion` / `expectedOrderVersion` mismatch returns `VERSION_CONFLICT` without mutating state, shows server batch modal, and never silently retries stale commands. | `mock-api.service.spec.ts` -> *"stale expected version => VERSION_CONFLICT, and it does not overwrite newer server state (scenario 10)"*; `fresh-flow.store.spec.ts` -> *"surfaces VERSION_CONFLICT modal on B-001 (EVT-001) and recovers cleanly when retried"* |
| 11 | **Write failure** | Simulated `NETWORK` write failure mutates nothing, surfaces retry button reusing the exact `operationId` (idempotency). | `mock-api.service.spec.ts` -> *"a failed write leaves no false success (scenario 11)"*, *"is idempotent: same operationId allocates once"*; `fresh-flow.store.spec.ts` -> *"supports idempotent retry on NETWORK failure without double-allocating"* |
| 12 | **Refresh / re-entry** | Navigating between routes or clicking `Refresh` / `Auto-Sync` calls `store.loadAll()` to reload authoritative server data. | `fresh-flow.store.spec.ts` -> *"reloads authoritative state on re-entry rather than keeping stale client data (scenario 12)"* |

---

## 5. Compliance Check Against `MOCK_API_CONTRACT.md` & `CANDIDATE_BRIEF.md`

- **Single authoritative store + deep cloning (`MOCK_API_CONTRACT.md`):** Followed in `MockApiService`; no component reads `seed-data.json` directly.
- **Latency, version checks, server-side validation, idempotency, failure simulation, reset (`MOCK_API_CONTRACT.md`):** All 7 required simulation behaviors are implemented and configurable via `configure()`, `failNextWriteOnce()`, `simulateConcurrentAllocation()`, and `reset()`.
- **5 Demonstrable Workflows (`CANDIDATE_BRIEF.md` §5):**
  1. *Review an order:* `ORD-1001`, `ORD-1014` (pricing audit), `ORD-1005` (`ON_HOLD`).
  2. *Allocate inventory:* `ORD-1001` (`OI-1` splits across `B-001` with `EVT-001` conflict -> `B-002` -> `B-039`), `ORD-1003` (`B-009` ineligible).
  3. *Partial fulfillment:* `ORD-1006` (30/50 fulfilled, allocate remaining 20 on `B-023`, dispatch partial shipment).
  4. *Commercial restriction:* `CUST-005` (`ACCOUNT_ON_HOLD`) and `CUST-001` (`CREDIT_BLOCK` past 902 EGP remaining).
  5. *Substitution:* `ORD-1003` (`SUB-001`, `P-008` -> `P-007`, approve/reject workflow).
- **Technical constraints (`CANDIDATE_BRIEF.md` §6):** Angular 21, feature-oriented separation, typed models & abstract `FreshFlowApi`, Signals (`FreshFlowStore`), Reactive Forms (`newOrderForm` & `subForm`), business math isolated in `core/domain/`, unit tests across domain, API, store, and app shell.
