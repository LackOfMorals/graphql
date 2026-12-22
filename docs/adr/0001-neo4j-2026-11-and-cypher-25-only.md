---
id: ADR-0001
title: Support Neo4j 2026.11+ and Cypher 25 only
status: accepted
area: dialect
breaking: true
supersedes: []
---

## Context

The library prefixes every query with `CYPHER 5`
(`packages/graphql/src/classes/Executor.ts`, `SUPPORTED_CYPHER_VERSION`).
`addVersionPrefix` lets users drop that prefix, and the minimum database
version is `5.23` (`packages/graphql/src/constants.ts`). Supporting
several server versions and dialects multiplies the test matrix and
blocks the use of Cypher 25-only features, such as `uuid()`.

Evidence from the library-side enforcement prototype (on 7.6.8,
against Neo4j 2026.11.0):

* With the default prefix switched to `CYPHER 25`, the complete
  integration suite passed with the same counts as on Cypher 5
  (2831 passed, 0 failed). The query log confirmed the queries ran as
  Cypher 25.
* 1445 of 1459 generated-Cypher (TCK) snapshots differ, and the only
  difference found was the prefix line. Generated queries need no
  porting.
* With `addVersionPrefix: false`, a database whose default language is
  older runs the queries under that default. Cypher 25-only functions
  then fail with an unknown-function error. This was seen in a real
  server that turns the prefix off.
* Deeply nested operations (depth 15 and over) take seconds to plan on
  Neo4j 2026.08 to 2026.10, roughly doubling with each level, and about
  0.1 s on 2026.11.0. The library does not cause this: hand-written
  Cypher reproduces it.

## Decision

* The only supported database is Neo4j 2026.11 or later.
* Every generated query runs as `CYPHER 25`. The `addVersionPrefix`
  opt-out is removed.
* `MIN_NEO4J_VERSION` becomes `2026.11`. The compatibility check runs
  automatically when the schema is built, and fails fast.
* User `@cypher` statements are checked against Cypher 25 at schema
  build time.
* `@neo4j/cypher-builder` is upgraded only if a Cypher 25 feature we
  adopt needs it. The current output is already valid Cypher 25.

## Consequences

* Breaking change, released as a major version. Users on earlier Neo4j
  versions stay on the previous major.
* User `@cypher` statements written in Cypher 5-only syntax will fail.
  The release ships a migration guide and a startup check that lists
  each failing statement.
* All TCK snapshots are re-baselined (a prefix-line change) and
  verified with `VERIFY_TCK=true` against 2026.11.
* Code paths and tests for older versions are deleted.

## Alternatives considered

* Keep `CYPHER 5` with an opt-in to 25: rejected. It keeps the dual
  matrix that this decision exists to remove.
* A floor of 2026.08 (the first release with UUID property types):
  rejected because of the nested-operation planning cost on 2026.08 to
  2026.10.

## Later references

* ADR-0003 schedules this change for the 8.0.0 major line on `dev`.
