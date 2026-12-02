# Candidate Verification Scenarios

Use these as minimum self-checks. They are not an exhaustive test suite.

1. **Inventory arithmetic:** for each batch, available quantity must never be greater than received minus allocated.
2. **Allocation across batches:** one order line can be fulfilled from more than one eligible batch without exceeding requested quantity.
3. **Insufficient stock:** a request larger than eligible available stock produces a partial or rejected outcome; it must not create negative inventory.
4. **Shelf-life rule:** show why a batch is ineligible for a customer/order whose minimum remaining shelf life is not met.
5. **Price snapshot:** changing the catalog or agreement after an order was created must not silently rewrite its stored order price.
6. **Credit/account restriction:** show the exposure and distinguish a credit limit issue from an account-on-hold restriction.
7. **Partial shipment:** shipment quantities accumulate; requested quantity remains unchanged; remaining quantity is visible.
8. **Substitution:** requested product, proposed product, approval state and price difference remain traceable.
9. **Stale response:** a slower response for an older search/filter must not overwrite a newer result.
10. **Write conflict:** a stale allocation command must not overwrite newer server state.
11. **Write failure:** a failed write must not leave a false success state.
12. **Refresh/re-entry:** after refresh or navigation, the UI must reload the authoritative state rather than rely on stale component-local state.

For each scenario, document the expected result and the test that verifies it.
