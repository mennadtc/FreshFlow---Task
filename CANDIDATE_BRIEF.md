# FreshFlow — Frontend Engineering Challenge
## Candidate Brief | Angular 19+


**Team:** Individual submission (same brief and dataset for all candidates)  
**Backend:** Mock API with simulated server behavior  
**Currency / timezone:** EGP / Africa-Cairo

## 1. Business context

FreshFlow is a wholesale distributor supplying fresh food to restaurants, hotels and retailers. Its operations span customer orders, customer-specific pricing, credit exposure, perishable inventory batches, allocation, substitutions, partial fulfillment and dispatch.

The current process is fragmented. Employees sometimes commit stock that is already reserved, overlook shelf-life constraints, apply the wrong commercial terms, or lose track of outstanding quantities after partial shipments.

Build a unified operational frontend that helps employees make correct decisions across the order lifecycle.

This is not a collection of CRUD pages. The quality of the business workflow and consistency between modules matter more than the number of screens.

## 2. Required outcomes

An operations employee should be able to:
1. See an operational overview and navigate from an alert to its source record.
2. Search, filter and inspect customer orders.
3. Review customer status, applicable price and credit exposure.
4. Inspect inventory at batch level, including received, allocated and available quantities.
5. Allocate eligible stock to order items, including across multiple batches.
6. Handle full, partial and unavailable allocation outcomes.
7. Create and track partial fulfillment shipments without losing the original order quantities.
8. propose a product substitution and represent its approval state.
9. See meaningful loading, empty, validation, conflict and failure states.
10. Refresh or revisit a workflow without displaying contradictory data.

## 3. Required application areas

### A. Operations overview
Show useful operational indicators such as pending review, allocation issues, expiring batches, dispatch queue and customer credit alerts. Indicators must link to relevant records.

### B. Orders workspace
Provide list/search/filter, order details, line items, requested delivery date, customer context, pricing snapshot, status and fulfillment progress. Support permitted edits and processing actions with clear feedback.

### C. Inventory workspace
Show product and batch-level inventory. Distinguish physical quantity, allocated quantity and available quantity. Surface expiry, warehouse and batch status.

### D. Allocation workflow
Allow an employee to inspect eligible batches and allocate quantities to order lines. Support multiple batches per line and show the outcome for full, partial or unavailable stock.

### E. Customer & commercial context
Show customer status, credit limit, outstanding balance, payment terms, minimum remaining shelf life and applicable pricing agreements.

### F. Fulfillment & dispatch
Show shipment history and remaining quantities. Support more than one shipment per order. Preserve the original order line and make substitutions traceable.

## 4. Business principles

Your implementation must respect these principles:
- Inventory must never become negative.
- Already committed stock is not freely available.
- Batch eligibility must account for expiration and the customer's minimum remaining shelf life.
- Customer-specific agreements must be considered when calculating price.
- Credit exposure must be visible before commercial acceptance.
- Partial shipment does not mean the original order is complete.
- A substitution must be traceable and must not silently overwrite the original requested product.
- Changes must be reflected consistently in related areas.
- A failed operation must be distinguishable from an operation awaiting confirmation.

Where the brief or dataset leaves a decision open, document your assumption and explain why you chose it. Do not silently invent business behavior.

## 5. Required demonstrable workflows

**Workflow 1 — Review an order**
- Find a pending order.
- Inspect customer, items, pricing and credit context.
- Identify blockers or warnings.
- Process it only when the required conditions are met.
- Verify the resulting state.

**Workflow 2 — Allocate inventory**
- Select an order requiring allocation.
- Inspect eligible batches.
- Allocate across one or more batches.
- Handle insufficient stock.
- Verify updated availability and allocation totals.

**Workflow 3 — Partial fulfillment**
- Open an order that cannot be fully fulfilled.
- Create a shipment for available quantities.
- Preserve outstanding quantities.
- Create a subsequent shipment if stock becomes available.
- Do not mark the order complete until all required quantities are fulfilled or explicitly resolved.

**Workflow 4 — Commercial restriction**
- Inspect an order for a customer with credit or account restrictions.
- Explain the exposure and show the appropriate processing outcome.

**Workflow 5 — Substitution**
- Inspect the supplied substitution request.
- Show requested and proposed products, quantities and price impact.
- Represent customer approval as a distinct state.

## 6. Technical constraints and expectations

- Use Angular 19 or later and TypeScript.
- Use a feature-oriented structure with clear separation of presentation, application orchestration and business/domain logic.
- Use typed models and explicit service contracts.
- Use Angular Signals, RxJS or both; explain the choice.
- Use Reactive Forms where forms are appropriate.
- Keep business calculations and state transitions out of templates.
- Handle asynchronous reads/writes, stale responses, loading, errors and conflicts.
- Provide responsive, accessible, professional enterprise UI.
- Include meaningful unit tests for critical calculations and transitions.
- Do not hard-code business decisions inside individual components.
- You may use a lightweight chart/table library, but do not spend the challenge on decorative UI.

## 7. Mock API requirement

No real backend is required. Use the supplied `seed-data.json` as the initial dataset.

Create a mock API/service layer that behaves asynchronously. At minimum:
- Reads and writes should have realistic latency.
- Writes should return typed success/failure outcomes.
- Support a version or conflict mechanism for at least one inventory update.
- Keep data changes centralized so all features observe consistent state.
- Do not mutate shared seed objects directly from UI components.

You may use an in-memory implementation, a local development server, or another documented simulation approach. Explain its limitations.

## 8. Dataset

The supplied dataset includes customers, products, agreements, promotions, inventory batches, orders, fulfillments, substitution requests, warehouses, suppliers and simulation settings.

Treat IDs as stable references. You may add data if needed, but do not remove or alter the supplied scenarios in a way that makes them easier.

## 9. Deliverables

Submit a Git repository containing:
1. Working Angular application and source code.
2. README with prerequisites, setup and run instructions.
3. Architecture overview and a short explanation of key design decisions.
4. Business assumptions and unresolved questions.
5. Unit tests and instructions to run them.
6. A short demo (live or recorded) of the five workflows.
7. A brief note describing AI tools used and which parts you personally reviewed or changed.

## 10. Timebox

Three calendar days from the challenge start. Prioritize a coherent end-to-end vertical slice over shallow implementation of every screen.

Suggested planning:
- Day 1: domain understanding, assumptions, architecture, core navigation and order review.
- Day 2: inventory, allocation, commercial checks and state synchronization.
- Day 3: fulfillment, edge cases, tests, documentation and polish.

This is guidance, not a mandated implementation sequence.

## 11. AI tools

AI coding assistants and agents are allowed. You remain accountable for every line of code, business rule, test and design decision. During review, you may be asked to explain, modify or extend any part of the submission without relying on generated explanations.

## 12. Evaluation

We evaluate business understanding, architecture, state consistency, problem solving, code quality, testing, usability and ownership. A visually complete application is not sufficient if the business workflow is incorrect.
