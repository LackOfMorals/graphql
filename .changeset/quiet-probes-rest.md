---
"@neo4j/graphql": patch
---

The library no longer queries `dbms.components()` on the first request of each process. Nothing used the result once the version check moved to schema build time (ADR-0001).
