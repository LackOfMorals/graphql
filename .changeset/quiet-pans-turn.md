---
"@neo4j/graphql": major
---

Every query the library sends now runs as `CYPHER 25` (ADR-0001). This includes generated queries, the compatibility and index checks, `validateData()` and CDC subscriptions. The `addVersionPrefix` query option has been removed, and passing it now throws an error. See `docs/migration/8.0.0.md`.
