# FreshFlow — Batch Distribution & Order Operations Console

FreshFlow is a wholesale fresh-food distribution console built with Angular 21 (Standalone Components + Signals + SSR) and a deterministic, deep-cloned in-memory backend (`MockApiService`) behind an abstract `FreshFlowApi` contract.

---

## Operational Issues Solved

| # | Operational Issue | How FreshFlow Solves It |
| --- | --- | --- |
| 1 | **Orders accepted despite insufficient eligible inventory** | `createOrder` and the Order Inspector evaluate every line via `planFefoAllocation` & `evaluateBatch` (excluding held/quarantined batches, batches expiring before delivery, and batches below customer `minimumRemainingShelfLifeDays`). Orders with shortfalls are blocked by default (`INSUFFICIENT_STOCK`) unless explicitly flagged for `PENDING_REVIEW` substitution. |
| 2 | **Inventory allocated inefficiently** | `rankEligibleBatches` and `planFefoAllocation` provide 1-click **FEFO Auto-Allocation** across multi-batch splits (`B-001` -> `B-002` -> `B-039`) and highlight `FEFO #1` in the manual picker so earlier-expiring eligible stock is never skipped unintentionally. |
| 3 | **Products approaching expiration overlooked** | The **Inventory & Expiry** tab (`classifyBatchExpiry`) flags `EXPIRED`, `CRITICAL` (0-2d), `URGENT` (3-4d), and `WARNING` (5-7d) batches, calculates EGP value at risk, lists eligible open orders that can consume near-expiry batches, and supports `HOLD` / `QUARANTINE` status transitions. |
| 4 | **Customer pricing agreements incorrectly applied** | `resolveUnitPrice` enforces deterministic precedence (`PricingAgreement` priority > `Promotion` > `basePrice`), requires **dual opt-in** (`customer.allowContractPromotionStacking && agreement.allowPromotionStacking`) before stacking promos onto contract rates, locks `unitPriceSnapshot` on creation, and runs `auditOrderItemPricing` on existing orders to surface historical discrepancies (e.g. `ORD-1014` `OI-14-2`). |
| 5 | **Orders exceeding customer credit limits** | `credit.ts` tracks `totalExposure = outstandingBalance + activeReservations` and enforces `ACCOUNT_ON_HOLD` and `CREDIT_BLOCK` on both `createOrder` and `allocate`. The **Customers & Pricing** view shows live credit utilization and allows recording payments or toggling holds. |
| 6 | **Partial fulfillment & substitutions handled inconsistently** | `dispatchFulfillment` ships partial or full quantities from allocated stock, records numbered `Fulfillment` shipments (`FUL-xxx`), decrements batch `receivedQty` & `allocatedQty`, prevents over-allocation past `requestedQty - fulfilledQty` (e.g. `ORD-1006`), and converts `creditReservation` into `outstandingBalance`. `proposeSubstitution` / `respondToSubstitution` enforce a customer-approval workflow with credit & version checks. |
| 7 | **Operational data becoming outdated while employees work** | Optimistic locking (`expectedBatchVersion` / `expectedOrderVersion`) catches concurrent edits with `VERSION_CONFLICT` and a server-diff conflict prompt, `operationId` guarantees idempotent retries on `NETWORK` failures, and the header provides `Last synced`, manual `Refresh`, and `Auto-Sync` (10s polling). |

---

## Project Structure

- `src/app/core/models/models.ts` — Domain interfaces (`Order`, `InventoryBatch`, `Customer`, `PricingAgreement`, `Promotion`, `Fulfillment`, `SubstitutionRequest`, etc.).
- `src/app/core/domain/eligibility.ts` — Shelf-life rules (`ALLOCATION_DATE` vs `DELIVERY_DATE`), batch availability, and FEFO ranking.
- `src/app/core/domain/allocation.ts` — Multi-batch FEFO split planner (`planFefoAllocation`) and expiry urgency classifier (`classifyBatchExpiry`).
- `src/app/core/domain/pricing.ts` — Contract/promotion precedence, dual-opt-in stacking, and historical price audit.
- `src/app/core/domain/credit.ts` — Credit exposure calculation and `ACCOUNT_ON_HOLD` / `CREDIT_BLOCK` validation.
- `src/app/core/api/fresh-flow-api.ts` & `mock-api.service.ts` — Abstract API token and deep-cloned, idempotent, optimistic-locking mock server using `src/app/core/data/seed-data.json`.
- `src/app/core/state/fresh-flow.store.ts` — Signal-based root store managing snapshots, KPIs, stale-response sequence guards, conflict modals, and idempotent retries.
- `src/app/core/i18n/i18n.service.ts` — Bilingual English (`LTR`) / Arabic (`RTL`) translation service.
- `src/app/features/overview/` — Operations overview dashboard (`/overview`) with clickable alert cards linking to source records.
- `src/app/features/orders/` — Orders directory (`/orders`), Reactive New Order modal, and tabbed Order Detail workspace (`/orders/:id` with Allocation, Fulfillment, and Substitutions tabs).
- `src/app/features/inventory/` — Expiry urgency dashboard (`/inventory`), eligible-order matching, batch `HOLD`/`QUARANTINE` controls, and concurrency simulator.
- `src/app/features/fulfillment/` — Cross-order dispatch queue, shipment history, and substitution approval center (`/fulfillment`).
- `src/app/features/customers/` — Two-tab Customers & Pricing workspace (`/customers`): Credit & Accounts | Agreements & Price Simulator.

---

## Getting Started

```bash
npm install
npm start       # http://localhost:4200
npm test        # Vitest unit tests (via ng test)
npm run build   # Production + SSR build verification
```

---

## 45-Minute Live Review Walkthrough

1. **FEFO Split Allocation & Concurrency Conflict (`ORD-1001` + `B-001`)**:
   - Open `ORD-1001` (`Nile Garden Restaurant Group`, 100 KG Tomatoes `P-001`).
   - Click **Auto-Allocate (FEFO)** or allocate `25` KG from `B-001` (`v3`).
   - Seed event `EVT-001` simulates another operator taking 10 KG first -> **Version Conflict modal** appears showing `B-001` is now `v4` with `20` KG available -> click **Retry with v4** to safely allocate the clamped `20` KG.
2. **Idempotent Network Retry**:
   - Open **Simulation Tools** -> click **Fail Next Write (Network)** -> allocate on `B-002` -> observe `NETWORK` error banner with **Retry Same Operation** (reuses the same `operationId`, applying once).
3. **Insufficient Eligible Stock & Substitution Approval (`ORD-1003` + `B-009` + `SUB-001`)**:
   - Select `ORD-1003` (`OI-4`, 20 KG Strawberries `P-008`, delivery `2026-12-03`). Observe `B-009` (`2026-12-02`) is flagged `EXPIRES_BEFORE_DELIVERY`.
   - Under **Substitution Requests**, review `SUB-001` (`P-008` -> `P-007` Bananas @ 55 EGP) and click **Approve**, then **Auto-Allocate (FEFO)**.
4. **Partial Fulfillment & Over-Allocation Guard (`ORD-1006`)**:
   - Select `ORD-1006` (`PARTIALLY_FULFILLED`, 30/50 fulfilled). Observe `Remaining to Allocate: 20` and `B-010` rejected as `EXPIRES_BEFORE_DELIVERY`. Allocate 20 from `B-023`, then dispatch 10 KG in **Fulfillment & Partial Shipments** to watch `FUL-100` created and batch stock reduced.
5. **Pricing Agreements, Stacking & Historical Audit (`ORD-1014` & Customers Tab)**:
   - Open `ORD-1014` to see the **Pricing Discrepancy** alert (`OI-14-2` snapshot `120` vs `PROMO-003` `108` EGP).
   - Switch to **Customers & Pricing** and test the **Pricing Simulator** with `CUST-001 + P-001` (contract `85`, no stack) vs `CUST-002 + P-005` (`AGR-003` 37 + `PROMO-002` 5% = `35.15`).
6. **Credit Limit & Account Hold Enforcement (`CUST-005` & `CUST-001`)**:
   - Try allocating `ORD-1005` (`CUST-005` is `ON_HOLD`) -> blocked with `ACCOUNT_ON_HOLD`.
   - Try creating a new order for `CUST-001` exceeding its `902 EGP` remaining credit -> blocked with `CREDIT_BLOCK`.
7. **Near-Expiry Triage & Batch Quarantine (Inventory Tab)**:
   - Open **Inventory & Expiry**, filter by `CRITICAL` (`B-009`, `B-005`, `B-012`), inspect **Eligible Open Orders**, and toggle a batch to `QUARANTINE`.

---

## Known Limitations

1. **In-Memory Store Only (No Backend Persistence):** `MockApiService` stores state in browser/process memory (`this.data`). Refreshing the page resets all session allocations, newly created orders, and fulfillments back to `seed-data.json`.
2. **Single-Thread Concurrency Simulation:** A single JavaScript thread cannot model true multi-user database transactions or row-level locks. Concurrent edits are simulated via `simulation.serverEvents` (`EVT-001` on `B-001`) and the manual `Sim -10` trigger.
3. **Pre-Seed `ALLOCATED` Orders Lack Batch-Level Allocation Rows:** `seed-data.json` includes three pre-allocated orders (`ORD-1004`, `ORD-1011`, `ORD-1017`) and batch-level `allocatedQty` totals that do not map 1:1 to explicit `Allocation` records. Session allocations track exact batch links, while pre-seed `ALLOCATED` orders support dispatch without batch-level release until an explicit backend allocation table exists.
4. **Date-Only Shelf-Life Arithmetic:** `daysBetween` compares calendar dates (`YYYY-MM-DD`) in UTC rather than hour-by-hour timestamps, timezones, or cold-chain temperature telemetry.
5. **Single Currency & No Authentication/RBAC:** All amounts assume `EGP` (`seed-data.json` `meta.currency`) with no FX conversion, and there is no login or role separation between warehouse operators, sales reps, and credit supervisors (e.g., anyone can release a customer hold in the demo UI).
6. **Polling-Based Freshness:** `Auto-Sync` uses 10-second polling (`setInterval`) rather than WebSockets or Server-Sent Events; between polls, stale reads are caught safely at write time by optimistic `version` checks.

---

## Further Documentation

- [DECISIONS.md](./DECISIONS.md) — Architectural & domain decisions, alternatives considered, and trade-offs.
- [AI_USAGE.md](./AI_USAGE.md) — AI tooling usage, accepted/rejected suggestions, and wrong-output fixes.
- [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md) — Detailed list of known technical, data, and operational limitations.
- [PROJECT_GUIDE.md](./PROJECT_GUIDE.md) & [PROJECT_GUIDE_AR.md](./PROJECT_GUIDE_AR.md) — Walkthrough and specification compliance guide (EN / AR).
