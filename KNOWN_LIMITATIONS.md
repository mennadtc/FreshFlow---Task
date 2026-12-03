# Known Limitations (`KNOWN_LIMITATIONS.md`)

This document lists the known technical, operational, and domain limitations of the current **FreshFlow** implementation, along with why each exists and how it would be addressed in production.

---

## 1. Persistence & Backend Simulation

1. **In-Memory Store Only (No Database or Cross-Reload Persistence)**
   - **Behavior:** `MockApiService` (`src/app/core/api/mock-api.service.ts`) holds all mutable state (`customers`, `batches`, `orders`, `allocations`, `fulfillments`, `substitutionRequests`) in browser/process memory initialized from `seed-data.json`.
   - **Impact:** A hard browser refresh resets all session allocations, newly created orders, fulfillments, and status changes back to the seed state.
   - **Production Path:** Replace `MockApiService` behind the `FreshFlowApi` DI token with an `HttpClient` implementation backed by a relational/transactional database.

2. **Single-Thread Concurrency Simulation**
   - **Behavior:** A single JavaScript runtime cannot execute true parallel database transactions or row-level locks. Concurrent updates are simulated deterministically via `simulation.serverEvents` (`EVT-001` on `B-001`) and the manual `Sim -10` / `Simulate Other Operator` controls.
   - **Impact:** Between two browser tabs, each tab owns its own isolated `MockApiService` instance rather than sharing a live server state.

3. **In-Memory Idempotency Cache Growth**
   - **Behavior:** `MockApiService` stores every `operationId` result in an unbounded `Map<string, unknown>` for the lifetime of the session (cleared only on `reset()`).
   - **Production Path:** Store idempotency keys server-side with a TTL (e.g., 24 hours).

---

## 2. Seed Data & Pre-Existing Records

4. **Pre-Seed `ALLOCATED` Orders Lack Explicit Batch-Level `Allocation` Rows**
   - **Behavior:** `seed-data.json` marks `ORD-1004`, `ORD-1011`, and `ORD-1017` as `ALLOCATED` and stores aggregate `allocatedQty` values on `inventoryBatches`, without supplying batch-to-order-line `Allocation` join rows.
   - **Impact:** Pre-seed `ALLOCATED` orders can be dispatched in `Fulfillment & Dispatch` (`isLegacyPreAllocated`), but their pre-seed batch reservations cannot be individually released per batch without creating session allocations first.

5. **Historical Seed Pricing Discrepancies Are Read-Only**
   - **Behavior:** `auditOrderItemPricing` (`src/app/core/domain/pricing.ts`) detects and highlights discrepancies on existing seed orders (e.g., `ORD-1014` `OI-14-2` where `PROMO-003` was not reflected in `unitPriceSnapshot`), without modifying `unitPriceSnapshot`.
   - **Impact:** Repricing an already-created order requires cancelling and recreating the order or issuing a manual credit adjustment outside the app.

---

## 3. Domain & Operational Scope

6. **Date-Only Shelf-Life Arithmetic & Static Reference Clock**
   - **Behavior:** `daysBetween` (`src/app/core/domain/eligibility.ts`) calculates whole UTC calendar days between `YYYY-MM-DD` dates using `seed-data.json`'s `meta.asOf` (`2026-12-01`) as the business reference date.
   - **Impact:** Intra-day cutoff hours, supplier cold-chain temperature breaches, and real-time clock progression are not modeled.

7. **Cross-Warehouse Transfers & Logistics Costing Not Modeled**
   - **Behavior:** `planFefoAllocation` (`src/app/core/domain/allocation.ts`) ranks eligible batches purely by FEFO (`expiryDate` -> `receivedDate` -> `id`) across `WH-A`, `WH-B`, and `WH-C` without computing inter-warehouse transfer lead times or freight costs.

8. **Order Credit Reservations Use Whole-Line Values**
   - **Behavior:** `createOrder` reserves `sum(requestedQty * unitPriceSnapshot)` and `dispatchFulfillment` transfers `shippedQty * unitPriceSnapshot` from `creditReservation` to `outstandingBalance`. Partial returns, damaged-in-transit credits, and tax/VAT calculations are not modeled.

---

## 4. Security, Freshness & Localization

9. **No Authentication or Role-Based Access Control (RBAC)**
   - **Behavior:** Any user in the demo UI can perform warehouse allocations, quarantine batches, approve customer substitutions, record payments, and release customer credit holds.
   - **Production Path:** Enforce server-side authorization separating Warehouse Operators, Sales Reps, and Credit Supervisors.

10. **Polling-Based Freshness (10s `Auto-Sync`)**
    - **Behavior:** When `Auto-Sync` is enabled, the UI polls every 10 seconds instead of using WebSockets or Server-Sent Events. Between polls, stale state is still protected at write time by optimistic `version` checks (`VERSION_CONFLICT`).

11. **Single Currency (`EGP`) & Partial Dynamic Data Localization**
    - **Behavior:** All monetary values assume `EGP` with no multi-currency FX conversion. While all UI labels, navigation, statuses, and eligibility/pricing codes switch cleanly between English (`LTR`) and Arabic (`RTL`), seed entity names (such as customer and product names in `seed-data.json`) and API error message strings remain in English.

---

## ملخص القيود المعروفة (بالعربية)

1. **التخزين في الذاكرة فقط:** يتم حفظ التعديلات مؤقتاً داخل `MockApiService`، وأي إعادة تحميل كاملة للصفحة تعيد البيانات لحالة `seed-data.json` الأصلية.
2. **محاكاة التزامن على خيط واحد:** لا يمكن لـ JavaScript في المتصفح محاكاة قفل قواعد البيانات الحقيقي؛ لذا تتم محاكاة التعديل المتزامن عبر `EVT-001` على `B-001` وأدوات المحاكاة (`Sim -10`).
3. **الطلبات المخصصة مسبقاً في البيانات الأولية (`ORD-1004`, `ORD-1011`, `ORD-1017`):** لا تحتوي على جدول ربط صريح للتشغيلات في `seed-data.json`، لذا يمكن شحنها مباشرة ولكن لا يمكن تحرير مخصصاتها القديمة على مستوى كل تشغيلة.
4. **حساب الصلاحية بالتاريخ فقط:** المقارنة تعتمد على الأيام (`YYYY-MM-DD`) مقارنةً بتاريخ المرجع `2026-12-01` دون ساعات اليوم أو قراءات التبريد.
5. **عدم وجود تسجيل دخول أو صلاحيات أدوار (`RBAC`):** كل أزرار الموافقة وفك الإيقاف المالي متاحة للمراجع في واجهة العرض.
6. **عملة واحدة (`EGP`) وتحديث دوري (`Auto-Sync` كل 10 ثوانٍ):** مع الاعتماد على التحقق من رقم الإصدار (`version`) لمنع الكتابة فوق أي تعديل أحدث.
