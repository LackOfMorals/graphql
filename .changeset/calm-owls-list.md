---
"@neo4j/introspector": patch
---

Fix introspection on Neo4j 2026.11 and later, where Cypher 25 is the default language: property types reported with Cypher 25 names (`INTEGER`, `LIST<STRING NOT NULL>`, ...) were all introspected as `String`. Both Cypher 25 and Cypher 5 type names are now mapped.
