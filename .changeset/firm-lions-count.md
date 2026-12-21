---
"@neo4j/graphql": minor
---

Add opt-in, library-enforced relationship cardinality. Under `features.libraryEnforcement`, `relationshipCardinality` enforces at most one edge on to-one fields, plus `@relationship(required: true)`, safely under concurrent writes (requires APOC Core). `toOneRelationshipMutations` adds `connect`, `update` and `disconnect` inputs for to-one fields, and `Neo4jGraphQL.validateData()` audits existing data against the rules.
