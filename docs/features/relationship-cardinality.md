# Relationship cardinality

> **Experimental, opt-in.** Requires APOC Core (`apoc.lock.nodes` and
> `apoc.util.validate`). Decision record: ADR-0002.

Neo4j cannot limit how many relationships a node has. With this feature
on, `@neo4j/graphql` enforces the limits your schema implies, inside the
Cypher it generates, and the limits hold under concurrent writes.

## Rules

| Field | Rule | Error when broken |
| --- | --- | --- |
| `director: Person` | at most one edge | `Movie.director can only have one relationship` |
| `director: Person` with `required: true` | exactly one edge | `Movie.director must have exactly one relationship` |
| `actors: [Person!]!` with `required: true` | at least one edge | `Movie.actors must have at least one relationship` |

A rejected write is rolled back completely, and the error is a
`Neo4jGraphQLRelationshipValidationError`.

## Enable it

```typescript
import { Neo4jGraphQL } from "@neo4j/graphql";

const typeDefs = /* GraphQL */ `
    type Movie @node {
        title: String!
        director: Person! @relationship(type: "DIRECTED", direction: IN, required: true)
        producer: Person @relationship(type: "PRODUCED", direction: IN)
    }

    type Person @node {
        name: String!
    }
`;

const neoSchema = new Neo4jGraphQL({
    typeDefs,
    driver,
    features: {
        libraryEnforcement: {
            // Lock, write and validate on every write that changes an edge count
            relationshipCardinality: true,
            // connect, update and disconnect inputs for to-one fields
            toOneRelationshipMutations: true,
        },
    },
});
```

Replacing a required to-one relationship in one mutation is valid,
because the rules are checked at the end of the mutation:

```graphql
mutation {
    updateMovies(
        where: { title: { eq: "The Matrix" } }
        update: {
            director: {
                disconnect: {}
                connect: { where: { node: { name: { eq: "Lana Wachowski" } } } }
            }
        }
    ) {
        movies {
            title
        }
    }
}
```

## Audit existing data first

The rules apply to writes from the moment the flags are on. They say
nothing about data already in the database. `validateData()` reports
the nodes that break each rule, is read-only, and does not need the
flags:

```typescript
await neoSchema.getSchema();
const { violations, skipped } = await neoSchema.validateData({ sampleSize: 10 });
// violations: [{ entity, relationship, rule, message, count, sample: [elementId, ...] }]
```

## Things to know

* Writes to the same node queue on its lock. Writes that don't collide
  showed no measurable cost; writes to a single very hot node are
  slower.
* If you pass your own transaction, the library cannot retry a
  deadlock for you; retry `Neo.TransientError.Transaction.DeadlockDetected`.
* `@cypher` mutations run your own Cypher and are not guarded.
