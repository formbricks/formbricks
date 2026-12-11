# A contract is marked explicitly

A self-hosted instance gets `plan: lite | pro` with its license from the license server, and an active key whose check carries no `plan` is a contract. On Cloud, a `contract` feature on its own $0 Stripe product marks a contract; the plan's tag does not count. A contract never sees an upsell, and a feature its contract lacks is Hidden.

## Considered Options

- **Inferring a contract from its features** (for example "few features means Lite"): rejected because a surveys-only contract looks like a self-serve plan, and the guess fails toward showing offers to a contract.
- **Reading the `custom` plan tag on Cloud**: rejected because legacy products tagged `custom` would become contracts by accident.
- **A stored setting**: rejected because it can disagree with the license or the plan.

## Consequences

- A self-hosted key without `plan` fails toward contract on purpose: fewer upsells, never offers to a contract.
- Rollout order: the license server returns `plan` first, and existing deals get the `contract` product before the app ships. Otherwise Lite keys look like contracts and Cloud contracts see Pro upsells.
- Making a new custom deal on Cloud includes attaching the `contract` product. There is no guard in code.
- Before existing deals get `contract`, sales confirms every Cloud organization on a `custom` or `unknown` plan.
