---
"@neo4j/graphql": patch
---

Fix a nested `@cypher` field whose statement uses `UNION`. Only the first branch saw `this` as the parent; the other branches matched every node, so the field returned other nodes' results. Each statement now runs in its own `CALL (this) { ... }` subquery, so every branch sees the parent. Root `@cypher` fields run in `CALL () { ... }`, the Cypher 25 form.
