# AI Usage Log (`AI_USAGE.md`)

This log documents how AI tools were used during the development of FreshFlow, which suggestions were accepted or rejected, and concrete cases where AI-generated code or assumptions were wrong and had to be corrected.

---

## Tooling Used

- **Antigravity (Google DeepMind agentic IDE assistant)** powered by Gemini models, used interactively inside the `FreshFlow` workspace for domain design, Angular 21 Signals UI scaffolding, unit test authoring, and documentation drafting.

---

## Representative Prompts & Outcomes

| Area | Prompt / Goal | Accepted / Modified / Rejected | Rationale |
| --- | --- | --- | --- |
| Domain Core | "Design pure TypeScript engines for FEFO batch eligibility, pricing agreement + promotion precedence, and customer credit exposure against `seed-data.json`." | **Accepted with verification** | Pure functions (`eligibility.ts`, `pricing.ts`, `credit.ts`, `allocation.ts`) are deterministic, framework-agnostic, and easy to unit-test with Vitest. |
| Mock Backend | "Extend `FreshFlowApi` and `MockApiService` to enforce credit limits, partial fulfillment, substitutions, batch quarantine, and order creation." | **Modified after review** | Caught missing `fulfilledQty` subtraction, missing `CREDIT_BLOCK` enforcement, and SSR/type issues (detailed below). |
| UI Architecture | "Build a 3-view Angular 21 Signals workspace (`Orders & Allocation`, `Inventory & Expiry`, `Customers & Pricing`) with a Simulation Tools bar." | **Accepted with refinement** | Kept UI dependencies zero-bloat (no heavy third-party component library) and fixed Angular strict-template / TypeScript recursion typing errors flagged by `ng build`. |
| Substitution Rules | "Enforce `Product.substitutableWith` strictly when proposing substitutions." | **Rejected** | Strict enforcement would reject `SUB-001` in `seed-data.json` (`P-008` -> `P-007` where `P-008.substitutableWith` is `[]`). Changed to surface `substitutableWith` as `[Recommended]` while allowing operator overrides with customer approval. |

---

## Cases Where AI Output Was Wrong & How They Were Fixed

### Case 1: Over-Allocation Bug on Partially Fulfilled Orders (`MockApiService.allocate`)
- **What was wrong:** The initial starter implementation of `MockApiService.allocate` checked remaining line capacity using only `alreadyAllocated + cmd.quantity > item.requestedQty`, completely ignoring `item.fulfilledQty` (which was also omitted from the `OrderItem` TypeScript interface in `models.ts`, even though `seed-data.json` lines for `ORD-1006`, `ORD-1012`, and `ORD-1018` contain `"fulfilledQty": 30`, `23`, and `9`).
- **Impact:** On `ORD-1006` (`OI-8`, `requestedQty: 50`, `fulfilledQty: 30`), an operator could allocate another `50` units (80 total!) instead of the actual `20` remaining units.
- **How it was fixed:**
  1. Added `fulfilledQty?: number` to `OrderItem` in `src/app/core/models/models.ts`.
  2. Updated `MockApiService.allocate` in `src/app/core/api/mock-api.service.ts` to enforce `alreadyAllocated + (item.fulfilledQty ?? 0) + cmd.quantity <= item.requestedQty`.
  3. Extracted `remainingItemQty` in `src/app/core/domain/allocation.ts` so the FEFO planner and UI use the exact same formula.
  4. Added a regression test in `src/app/core/api/mock-api.service.spec.ts` verifying `ORD-1006` allows `20` and rejects `21` with `VALIDATION`.

### Case 2: Declared-but-Unenforced `CREDIT_BLOCK` & Missing Order-Level Guards
- **What was wrong:** `fresh-flow-api.ts` declared `'CREDIT_BLOCK'` in `ApiErrorCode` and `models.ts` included `creditReservation` on `Order`, yet `MockApiService.allocate` only checked `customer.status === 'ON_HOLD'` and never evaluated whether total exposure (`outstandingBalance + activeReservations`) exceeded `creditLimit`. Similarly, `MockApiService` had no `createOrder` validation against insufficient *eligible* inventory.
- **Impact:** Orders and allocations could silently exceed customer credit limits (e.g., `CUST-001` only has 902 EGP headroom before hitting its 100,000 EGP limit) and new orders could be accepted without checking shelf-life-eligible stock.
- **How it was fixed:**
  1. Built `src/app/core/domain/credit.ts` with `evaluateCreditExposure`, `validateCreditForAmount`, and `validateCreditForAllocation`, and verified the math against `CUST-001` and `CUST-005` in `credit.spec.ts`.
  2. Wired `validateCreditForAllocation` into `MockApiService.allocate` and `validateCreditForAmount` + `planFefoAllocation` into `MockApiService.createOrder`.
  3. Added tests in `mock-api.service.spec.ts` verifying `CREDIT_BLOCK` and `INSUFFICIENT_STOCK` enforcement.

### Case 3: Wrong FEFO Batch Expectation & Non-Eligible Test Batch Selection
- **What was wrong:** When writing unit tests for `planFefoAllocation` (`allocation.spec.ts`) and `MockApiService` (`mock-api.service.spec.ts`), AI initially assumed `ORD-1001` (`OI-1`: 100 KG Tomatoes `P-001`) would pull from `B-001` -> `B-002` -> `B-003`, and assumed `B-010` / `B-006` were valid for `ORD-1006` / `CUST-002`.
- **Why it failed:** Running Vitest immediately exposed two data realities:
  - `B-039` (`2026-12-16`) expires earlier than `B-003` (`2026-12-20`), so the real FEFO planner correctly selected `B-039` before `B-003`.
  - `B-010` (`2026-12-06`) expires *before* `ORD-1006`'s delivery date (`2026-12-07`), and `B-006` (`2026-12-04`) fails `CUST-002`'s 5-day minimum remaining shelf life (`SHELF_LIFE_TOO_SHORT`).
- **How it was fixed:** Kept the strict domain logic intact and updated the test assertions and batch fixtures (`B-023` and `B-007`) to reflect true FEFO ordering and shelf-life eligibility.

### Case 4: TypeScript Recursive Return Inference & Strict Template Diagnostics in `FreshFlowStore`
- **What was wrong:** Initial Angular store mutation methods (`allocateBatch`, `releaseAllocation`, etc.) omitted explicit `Promise<ApiResult<...>>` return types while passing a self-referencing retry callback `() => this.allocateBatch(...)`, and `orders-page.component.html` indexed `draftOrderPreview()?.lines[$index]` without narrowing.
- **How it was fixed:** `ng build` caught `TS7023`/`TS7024` and `TS2532`/`NG8107`; added explicit return types in `fresh-flow.store.ts`, typed `selectedOrder` with `.at(0) ?? null`, and narrowed `draftOrderPreview()` before indexing `lines`.
