---
"@neo4j/graphql": patch
---

`DateTime` fields and aggregations are now formatted with native Cypher 25 functions instead of `apoc.date.convertFormat`, which Neo4j 2026.11 deprecates. The library no longer requires that APOC function. The relationship cardinality guard uses `coll.flatten` instead of `apoc.coll.flatten`. Results are unchanged.
