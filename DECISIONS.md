# Architecture & Domain Decisions (`DECISIONS.md`)

This document records the core architectural and domain design decisions in FreshFlow, along with the alternatives considered and explicit trade-offs accepted.

---

## Decision 1: Batch Ordering Strategy — FEFO with Deterministic Tie-Breakers

- **Context:** Fresh food batches spoil quickly, and different customers require different minimum remaining shelf life (`minimumRemainingShelfLifeDays`). Naive FIFO (by `receivedDate`) or arbitrary batch selection leaves older-expiring batches stranded until they spoil.
- **Decision:** Enforce **FEFO (First-Expiry-First-Out)** in `rankEligibleBatches` (`src/app/core/domain/eligibility.ts`) and `planFefoAllocation` (`src/app/core/domain/allocation.ts`):
  1. Filter to eligible batches (`status === 'AVAILABLE'`, `expiryDate >= deliveryDate`, `remainingShelfLifeDays >= customer.minimumRemainingShelfLifeDays`, `availableQty > 0`).
  2. Sort ascending by `expiryDate`, breaking ties by `receivedDate` ascending (oldest stock out first), then `batch.id` ascending for determinism.
  3. Automatically split allocations across multiple batches when the earliest batch lacks full quantity (e.g., `ORD-1001` `OI-1` splits 100 KG across `B-001` -> `B-002` -> `B-039`).
- **Alternatives Considered:**
  1. *FIFO (`receivedDate` first):* Rejected because a fresher supplier lot received earlier with a longer shelf life would displace a lot received yesterday that expires tomorrow.
  2. *Warehouse-Affinity First (single warehouse before FEFO):* Rejected as default because saving a single transfer trip costs far less than losing a perishable batch to spoilage.
  3. *Single-Batch-Only Allocation:* Rejected because wholesale orders like `ORD-1001` (100 KG) routinely exceed individual batch capacity (`B-001` only has 30 KG available).
- **Trade-offs:** FEFO maximizes waste reduction and shelf-life compliance, at the cost of occasionally splitting a single order line across warehouses (`WH-A` and `WH-C`). Manual override remains available in the UI with a visual `FEFO #1` badge so dispatchers can still choose a single warehouse when logistics outweigh expiry risk.

---

## Decision 2: Shelf-Life Measurement Basis — Configurable `ALLOCATION_DATE` (Default) vs `DELIVERY_DATE`

- **Context:** "Minimum remaining shelf life (days)" can be measured either from the business date when stock is allocated (`meta.asOf` = `2026-12-01`) or from the customer's `requestedDeliveryDate`.
- **Decision:** Default `ShelfLifeBasis` to `ALLOCATION_DATE` while **always** enforcing `expiryDate >= deliveryDate`, and expose a live toggle to `DELIVERY_DATE` (`evaluateBatch` in `src/app/core/domain/eligibility.ts` and Simulation Tools in the UI).
- **Alternatives Considered:**
  1. *Always `DELIVERY_DATE`:* Stricter for customers, but rejects batches like `B-001` (`2026-12-05`) for `CUST-001` (`min 3 days`, `delivery 2026-12-04`, only 1 day left after delivery), leaving near-expiry stock unallocated.
  2. *Always `ALLOCATION_DATE` without delivery check:* Dangerous because a batch valid today could expire before the truck arrives (`B-009` expires `2026-12-02` for `2026-12-03` delivery).
- **Trade-offs:** Defaulting to `ALLOCATION_DATE` + hard `EXPIRES_BEFORE_DELIVERY` guard maximizes utilization of short-lived produce while never delivering expired goods. Switching to `DELIVERY_DATE` in one click lets operations tighten standards for retail chains without code changes.

---

## Decision 3: Customer Pricing Precedence & Dual-Opt-In Promotion Stacking

- **Context:** FreshFlow has catalog `basePrice`, customer-specific `PricingAgreement`s (with `priority`, date windows, and `allowPromotionStacking`), and product `Promotion`s, plus a customer-level `allowContractPromotionStacking` flag. Incorrectly stacking or ignoring agreements causes margin leakage or customer disputes.
- **Decision:** Implemented deterministic precedence in `resolveUnitPrice` (`src/app/core/domain/pricing.ts`):
  1. Active `PricingAgreement`s for `(customerId, productId)` on `asOfDate` are sorted by `priority` DESC, `unitPrice` ASC, `id` ASC.
  2. Active `Promotion`s for `productId` on `asOfDate` are sorted by `discountPercent` DESC, `id` ASC.
  3. If a contract agreement applies, it replaces `basePrice`. A promotion stacks on top of the contract price **only when BOTH** `customer.allowContractPromotionStacking === true` **AND** `agreement.allowPromotionStacking === true`.
  4. Order creation locks `unitPriceSnapshot` onto `OrderItem` (never recomputed retroactively), while `auditOrderItemPricing` highlights historical snapshot discrepancies on existing seed orders (e.g. `ORD-1014` `OI-14-2`).
- **Alternatives Considered:**
  1. *Best-Price-Wins (automatically take `min(contract, promoPrice)`):* Simpler for buyers, but violates negotiated B2B contract terms where fixed contract rates exclude seasonal promos.
  2. *Always Stack:* Causes unintended double-discounting (e.g., `CUST-001` `AGR-001` explicitly sets `allowPromotionStacking: false`).
  3. *Dynamic Repricing on Open Orders:* Rejected because changing prices after order confirmation breaks invoice expectations and `creditReservation`.
- **Trade-offs:** Dual opt-in prevents accidental margin erosion and makes the exact pricing trace inspectable (`ignoredPromotionReason`), though it requires explicit configuration on both customer and agreement records.

---

## Decision 4: Frontend State Management — Signal-Based Root Store + Abstract API Boundary

- **Context:** Multiple screens (`Orders & Allocation`, `Inventory & Expiry`, `Customers & Pricing`) read and mutate overlapping entities (orders, batches, allocations, customer balances). Mutating shared objects directly in components risks stale cross-view state or accidental store corruption.
- **Decision:** Use an Angular Signals facade (`FreshFlowStore` in `src/app/core/state/fresh-flow.store.ts`) backed by an abstract DI token `FreshFlowApi` (`MockApiService` today), where the API returns `structuredClone` copies and the store refreshes authoritative snapshots after every mutation.
- **Alternatives Considered:**
  1. *NgRx Store + Effects:* Full Redux boilerplate (actions, reducers, selectors, effects) for a 3-route app would slow iteration without adding runtime guarantees over typed Signals + pure domain functions.
  2. *Component-Local State Only:* Rejected because allocating on `/orders` or quarantining a batch on `/inventory` must immediately update KPI badges, credit exposure, and availability across all views.
- **Trade-offs:** A single `FreshFlowStore` with `computed()` selectors keeps reactive derivations (`atRiskBatches`, `creditRiskCount`, `planFefoAllocation`) fast and synchronous in components while keeping `MockApiService` completely swappable for an `HttpClient` backend.

---

## Decision 5: Concurrency Control — Optimistic Locking (`version`) + Idempotent `operationId`

- **Context:** Warehouse operators and sales reps work simultaneously against the same inventory batches and orders (`EVT-001` on `B-001`), and mobile/warehouse tablets experience transient network drops.
- **Decision:** Every write command carries `expectedBatchVersion` or `expectedOrderVersion` plus a client-generated `operationId`:
  - If the server's `version` has moved ahead, `MockApiService` rejects with `VERSION_CONFLICT` and returns the latest `currentBatch` / `currentOrder`, triggering a conflict resolution prompt in the UI rather than silently overwriting.
  - Every `operationId` is memoized on the server (`this.operations` map) so retrying after a `NETWORK` failure returns the original result without double-allocating or double-shipping.
- **Alternatives Considered:**
  1. *Pessimistic Locking (checkout/lease on batch while viewing):* Rejected because an operator leaving an order tab open would lock perishable inventory for everyone else.
  2. *Last-Write-Wins (no version check):* Rejected because concurrent allocations could silently push `allocatedQty > receivedQty` (overselling stock).
- **Trade-offs:** Operators occasionally see a conflict modal during high-contention batches (`B-001`) and must confirm retrying with the updated available quantity, in exchange for strict stock-integrity guarantees.

---

## Decision 6: Credit Limit Accounting — Active Order Reservations + Outstanding Balance Gate

- **Context:** Checking only `customer.outstandingBalance` against `creditLimit` misses unshipped open orders, allowing concurrent orders to breach credit limits (`CUST-001` has 65,000 balance + 34,098 reserved across 3 orders = 99,098 against a 100,000 limit).
- **Decision:** Implemented `evaluateCreditExposure` and `validateCreditForAmount` / `validateCreditForAllocation` (`src/app/core/domain/credit.ts`):
  - `totalExposure = outstandingBalance + sum(creditReservation for PENDING_REVIEW | ALLOCATED | PARTIALLY_FULFILLED | ON_HOLD orders)`.
  - Both `createOrder` and `allocate` enforce `customer.status !== 'ON_HOLD'` (`ACCOUNT_ON_HOLD`) and `projectedExposure <= creditLimit` (`CREDIT_BLOCK`).
  - When `dispatchFulfillment` ships goods, `shippedValue` moves from `order.creditReservation` to `customer.outstandingBalance`.
- **Alternatives Considered:**
  1. *Invoice-Only Credit Check (ignore `creditReservation`):* Rejected because unfulfilled orders would not reserve credit, letting a customer place 5 simultaneous orders under the limit and breach it on fulfillment.
  2. *Reserve Credit Only at Allocation Time:* Rejected because accepting unreserved orders creates false demand commitments that fail later at the warehouse.
- **Trade-offs:** Cancelled or rejected orders must explicitly zero out `creditReservation` (handled in `cancelOrder`) so credit is not leaked.

---

## Decision 7: Partial Fulfillment & Two-Step Customer-Approved Substitutions

- **Context:** Perishable stock shortages require shipping available lines immediately (`PARTIALLY_FULFILLED`) and proposing substitute SKUs (`SUB-001`) without losing auditability or accidentally over-allocating already-shipped quantities.
- **Decision:**
  - Model shipments as explicit `Fulfillment` records (`FUL-xxx`, incrementing `shipmentNo`) and track `OrderItem.fulfilledQty`. Remaining allocatable quantity is strictly `requestedQty - fulfilledQty - sessionAllocatedQty`.
  - Model substitutions as a two-step `SubstitutionRequest` lifecycle (`PENDING_CUSTOMER_APPROVAL` -> `APPROVED` / `REJECTED`) using `resolveUnitPrice` for the substitute's price and checking credit delta before mutating the order line.
  - Treat `Product.substitutableWith` as **recommended** substitutes in the UI rather than a hard block, because real operational overrides exist in the dataset (`SUB-001` substitutes `P-007` Bananas for `P-008` Strawberries even though `P-008.substitutableWith` is `[]`).
- **Alternatives Considered:**
  1. *Direct In-Place Line Edit for Substitutions:* Rejected because it skips customer approval, loses the original requested product audit trail (`substitutedFromProductId`), and can break credit limits silently.
  2. *Strict `substitutableWith` Whitelist Only:* Rejected because it would block valid emergency substitutions like `SUB-001`.
- **Trade-offs:** Requires an explicit approval click before allocating stock to a substitute SKU, guaranteeing clean pricing, credit, and audit trails.

---

## Decision 8: In-Memory Deep-Cloned Mock Backend vs `localStorage` Persistence

- **Context:** The application must run zero-setup in Angular 21 (including SSR) and support deterministic testing and repeatable 45-minute live review demos.
- **Decision:** Keep the authoritative state in `MockApiService` in memory, deep-clone (`structuredClone`) every payload crossing the API boundary, and provide a 1-click `Reset Seed Data` control in the Simulation Tools drawer.
- **Alternatives Considered:**
  1. *`localStorage` Persistence:* Rejected as default because stale mutated state across browser reloads complicates repeatable demos and breaks SSR hydration parity (`window`/`localStorage` does not exist on the Node SSR server).
- **Trade-offs:** A full browser refresh resets the simulation to the initial seed dataset, which is documented under Known Limitations and pairs cleanly with a future `HttpClient` implementation of `FreshFlowApi`.
