---
"@neo4j/graphql": major
---

The minimum supported Neo4j version is now 2026.11 (ADR-0001). When a driver is passed to the `Neo4jGraphQL` constructor, `getSchema()` and `getSubgraphSchema()` run `checkNeo4jCompat()` once and reject on an older server or missing APOC functions. Relationship authorization filters always use `EXISTS` subqueries. `Neo4jDatabaseInfo.lte()` now includes the version itself. See `docs/migration/8.0.0.md`.
