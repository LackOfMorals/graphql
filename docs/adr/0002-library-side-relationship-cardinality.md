---
id: ADR-0002
title: Enforce relationship cardinality in the generated Cypher
status: accepted
area: translation
breaking: false
supersedes: []
---

## Context

A to-one relationship field (`employer: Company`) implies at most one
edge per source node. A required relationship implies at least one.
Neo4j has no constraint on how many relationships a node has, and the
library generates no check either. So two concurrent writers can give a
person two employers, and nothing fails. Customers have asked for this
to be enforced.

Two gaps hide the problem today:

* The schema has no signal for "required". The validator rejects `T!`
  on a to-one relationship, and requires `[T!]!` on lists, where an
  empty list is valid.
* To-one relationships have no `connect`, `update` or `disconnect`
  inputs, so the to-one rule is almost unreachable through the API.

A prototype on 7.6.8 was tested against Neo4j 2026.11 at depth, under
concurrency, on interface and union targets, with authorization,
relationship properties and subscriptions, on three-member clusters,
and on Aura (5.27). Every concurrency test fails with the guard
removed and passes with it on.

## Decision

* `@relationship(required: true)` marks a required relationship.
  Rules: a to-one field has at most one edge (exactly one if required);
  a required list has at least one.
* Every write that can change an edge count follows lock, write,
  validate, inside the managed transaction:
  `apoc.lock.nodes` on the affected nodes, the write, then
  `apoc.util.validate` over a `COUNT {}` of edges. Check-then-write and
  write-then-verify were both shown to break under concurrency.
* A write that adds edges checks only upper bounds, and a write that
  removes edges checks only lower bounds. Validation in an update runs
  once at the end of the mutation, so a replace (disconnect plus
  connect) is valid. Removals run before additions.
* Creates check that required relationships were supplied. Deletes lock
  and re-check the nodes that require a relationship to the deleted
  nodes, ignoring nodes deleted by the same statement.
* To-one fields get `connect`, `update` and `disconnect` inputs.
* `Neo4jGraphQL.validateData()` audits existing data against the rules,
  read-only and without the flags.
* Opt-in on the current major, behind
  `features.libraryEnforcement.relationshipCardinality` and
  `features.libraryEnforcement.toOneRelationshipMutations`. With the
  flags off, generated Cypher is unchanged. The Cypher 25 major
  (ADR-0001) turns both on by default, with a migration guide.

## Consequences

* APOC Core stays a hard dependency for this feature. This defers the
  "remove APOC" improvement for cardinality until Cypher 25 offers a
  native lock and a native way to fail a query.
* A violation reaches the caller as
  `Neo4jGraphQLRelationshipValidationError`. The message is matched by
  the existing `RELATIONSHIP_REQUIREMENT_PREFIX` text match in
  `Executor.formatError`. This is known debt: the GQLSTATUS-based error
  mapping replaces it.
* Writes to a hot node serialise on its lock. Uncontended writes showed
  no measurable cost. Deletes on the single hottest node lost about 45%
  throughput on one server and more on a cluster.
* When the caller passes its own transaction, the driver does not retry
  deadlocks for them; they must retry.
* `@cypher` mutations run the user's own Cypher and are outside the
  guard.

## Alternatives considered

* Check-then-write and write-then-verify without a lock: rejected,
  violated in 25 of 25 concurrent trials.
* GRAPH TYPE with a unique key on each to-one edge: lock-free and holds
  for every writer, but it cannot express "at least one", fails losers
  with a non-retryable error, and replaces a database's constraints when
  applied. It is deferred to its own ADR, with native UUID ids, which it
  depends on.
* A plain-Cypher lock (`SET` then `REMOVE` a property): untested, and
  still needs APOC to raise the error.

## Later references

* ADR-0003 makes 8.0.0, on `dev`, the major that turns enforcement on
  by default. That change needs its own `major` changeset.
