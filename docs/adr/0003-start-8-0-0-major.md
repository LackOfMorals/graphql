---
id: ADR-0003
title: Start the 8.0.0 major line of @neo4j/graphql on dev
status: accepted
area: tooling
breaking: true
supersedes: []
---

## Context

ADR-0001 (Neo4j 2026.11+ and Cypher 25 only) is breaking and needs a
major version. ADR-0002 (relationship cardinality) ships opt-in and
plans to turn on by default in that major. The 7.x line (last release
7.6.9) has no open major in progress, so neither change can land.

Upstream prepared 5.0.0 and 7.0.0 on `dev`: changesets prerelease mode
with the `alpha` tag (`.changeset/pre.json`), then leaving pre mode for
the final release.

Upstream's `Release` workflow also runs on forks when `dev` is pushed.
On this fork it fails while changesets are pending, and when none are
pending it runs `changeset publish`. In pre mode it would open
`Version Packages (alpha)` PRs and try to publish to npm.

## Decision

* `dev` becomes the 8.0.0 line of `@neo4j/graphql`. It enters
  changesets pre mode with the `alpha` tag. A `major` changeset starts
  the line, so the next version is `8.0.0-alpha.0`.
* Breaking changes may land on `dev`. Each one needs:
  * an accepted ADR with `breaking: true`;
  * a `major` changeset;
  * an entry in `docs/migration/8.0.0.md` with the steps to migrate.
* The scope of 8.0.0 is the breaking changes recorded in accepted ADRs.
  Today these are ADR-0001, and ADR-0002's change of default. Each lands
  in its own PR.
* 8.0.0 is final when every in-scope ADR has landed, the migration guide
  is complete, and a maintainer runs `changeset pre exit`.
* The last 7.x commit is `762b3600c` on `dev`. A `7.x` branch is cut
  from it only when a 7.x fix is needed.
* The `Release` workflow runs only in `neo4j/graphql`. The fork versions
  locally with `changeset version` and never publishes to npm.
  Changelog links point to this fork, where the PRs live.
* `@neo4j/introspector` stays on its own version line (5.x). It is
  outside this major.

## Consequences

* Breaking. Users stay on 7.x until they migrate with
  `docs/migration/8.0.0.md`.
* `dev` no longer takes 7.x-compatible work by default. A 7.x fix goes
  on `7.x` once that branch exists.
* Minor and patch changesets merged while in pre mode roll into the
  8.0.0 changelog. ADR-0002's minor changeset is one of these.
* Leaving pre mode is a maintainer step, not an agent step.

## Alternatives considered

* A separate `8.x` branch for the major, with `dev` staying 7.x: this
  was rejected. Every change would be dual-landed, while the 7.x line
  has no planned work. It also differs from how upstream ran 5.0 and
  7.0.
* Bumping to `8.0.0` straight away, without pre mode: this was
  rejected. Version numbers then gave no sign that the line was
  incomplete, before the breaking changes had landed.

## Later references
