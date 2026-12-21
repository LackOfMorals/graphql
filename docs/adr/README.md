# Architecture decision records

One file per decision: `NNNN-kebab-title.md`, numbered in sequence.

## When an ADR is needed

A decision about architecture, the Cypher dialect or database floor,
the public API, generated-schema shape, or dependencies. Edits that are
stylistic or easy to reverse don't need one.

## Format

```markdown
---
id: ADR-NNNN
title: <short imperative title>
status: proposed | accepted | superseded | rejected
area: dialect | schema | translation | execution | auth | subscriptions | api | tooling
breaking: true | false
supersedes: []
---

## Context
## Decision
## Consequences
(including migration impact for users when `breaking: true`)
## Alternatives considered
## Later references
```

## Lifecycle

* A `proposed` ADR lands on its own, before any implementation.
* Only a human maintainer sets `accepted`. Implementation PRs cite
  accepted ADRs only.
* Accepted ADRs are immutable. To change a decision, write a new ADR and
  add a **Later references** line to the old one.
* ADRs are public: no internal ticket numbers, person names,
  credentials or unreleased plans.
