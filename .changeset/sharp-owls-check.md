---
"@neo4j/graphql": major
---

`@cypher` statements are compiled as Cypher 25 when the schema is built (ADR-0001). When a driver is passed to the `Neo4jGraphQL` constructor, `getSchema()` and `getSubgraphSchema()` run each statement once with `CYPHER 25 EXPLAIN`, wrapped as it runs. They reject with a `Neo4jGraphQLSchemaValidationError` that lists every statement Neo4j rejects. See `docs/migration/8.0.0.md`.
