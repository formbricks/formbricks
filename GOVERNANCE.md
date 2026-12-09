# Governance

This document describes how the Formbricks project makes decisions, who holds which role, and how the
project keeps running when a person leaves.

## Governance model

Formbricks is a company-led open-source project, also called a single-vendor project. Formbricks GmbH owns
the project and makes all final decisions: product direction, the [roadmap](ROADMAP.md), what is merged and
what is released. In the usual taxonomy this is the benevolent-dictator model, with the company as the
deciding party.

The community gives input through [GitHub issues](https://github.com/formbricks/formbricks/issues) and
[GitHub discussions](https://github.com/formbricks/formbricks/discussions). Code contributions from outside
the company are currently accepted only as an exception; see [CONTRIBUTING.md](CONTRIBUTING.md). Everyone who
takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## How decisions are made

- **Product direction and roadmap.** The CEO decides.
- **Technical direction.** The CTO decides. Architecture decisions are recorded in [`docs/adr`](docs/adr).
- **Changes to the code.** Every change goes through a pull request. It needs the automated checks to pass
  and the approval of at least one maintainer before it is merged. The process is described in
  [Code reviews](https://formbricks.com/docs/development/standards/qa/code-reviews).
- **Releases.** The release manager decides when a release ships and which fixes are backported, within
  the [release and maintenance policy](https://formbricks.com/docs/self-hosting/advanced/release-maintenance-policy).
- **Disputes.** When maintainers disagree, the CTO decides technical matters, and the CEO decides product
  and company matters. Their decision is final.

## Key roles

These are the people who hold a role in the project.

| Role                       | Person                                                                          | Responsibilities                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CEO                        | Johannes Dancker                                                                | Company vision and strategy, product-market direction, partnerships, hiring.                                                                                              |
| CTO and security officer   | Matthias Nannt ([@mattinannt](https://github.com/mattinannt))                   | Technical strategy and architecture, the engineering team, technology standards, security and compliance. Receives vulnerability reports sent to security@formbricks.com. |
| Senior backend engineer    | Tiago Chagas Farto                                                              | Leads backend development.                                                                                                                                                |
| Senior full-stack engineer | Javier Aguilar ([@itsjavi](https://github.com/itsjavi))                         | Leads frontend development.                                                                                                                                               |
| Full-stack engineer        | Anshuman Pandey ([@pandeymangg](https://github.com/pandeymangg))                | Features, tests, code review, bug fixing, documentation.                                                                                                                  |
| Full-stack engineer        | Dhruwang Jariwala ([@Dhruwang](https://github.com/Dhruwang))                    | Features, tests, code review, bug fixing, documentation.                                                                                                                  |
| DevOps engineer            | Bhagya Amarasinghe ([@BhagyaAmarasinghe](https://github.com/BhagyaAmarasinghe)) | Infrastructure as code, deployment.                                                                                                                                       |

## Project roles

The project also has three functional roles. A person can hold more than one.

### Maintainer

Held by the CTO and the engineers listed under [Key roles](#key-roles).

A maintainer can review and merge pull requests. A maintainer must:

- Review changes as described in
  [Code reviews](https://formbricks.com/docs/development/standards/qa/code-reviews) and against
  [CODING_STANDARDS.md](CODING_STANDARDS.md).
- Merge only pull requests that pass the automated checks and have at least one approval.

### Release manager

Held by the CTO, or by a maintainer the CTO names for a release.

The release manager must:

- Cut the `release/x.y` branch for each minor release and decide which fixes are backported to maintained
  versions, following the
  [release and maintenance policy](https://formbricks.com/docs/self-hosting/advanced/release-maintenance-policy).
- Publish each release on [GitHub Releases](https://github.com/formbricks/formbricks/releases) with its
  release notes and upgrade impact. Publishing starts the release workflow
  ([`formbricks-release.yml`](.github/workflows/formbricks-release.yml)), which builds, tests, signs and
  publishes the container image and publishes the Helm chart.

### Security contact

Held by the CTO, Matthias Nannt.

The security contact must:

- Receive vulnerability reports at security@formbricks.com and answer within the times set in
  [SECURITY.md](SECURITY.md).
- Verify each report, coordinate the fix and its release, and credit the reporter on request.
- Approve any backport that goes beyond the release and maintenance policy.

## Continuity

The project is owned by Formbricks GmbH, not by an individual, so it does not depend on one person. More
than one employee holds owner rights on the Formbricks GitHub organization, and each of them can create and
close issues, merge pull requests and publish releases. Releases are built and published by GitHub Actions,
not from a personal machine: publishing a GitHub release runs
[`formbricks-release.yml`](.github/workflows/formbricks-release.yml). Shared credentials are kept in the
company's secret store, not with one person. If one person is unable or unwilling to continue, the others
can keep the project running within a week.

## Changes to this document

Formbricks GmbH maintains this document. Changes are made by pull request, like any other change.
