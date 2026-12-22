/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../src";
import { formatCypher, translateQuery } from "../utils/tck-test-utils";

const typeDefs = /* GraphQL */ `
    type Person @node {
        name: String!
        employer: Company @relationship(type: "WORKS_AT", direction: OUT)
        spouse: Person @relationship(type: "SPOUSE_OF", direction: OUT, required: true)
        tags: [Tag!]! @relationship(type: "TAGGED", direction: OUT, required: true)
    }

    type Tag @node {
        name: String!
    }

    type Company @node {
        name: String!
    }
`;

const connectEmployer = /* GraphQL */ `
    mutation {
        updatePeople(
            where: { name: { eq: "a" } }
            update: { employer: { connect: { where: { node: { name: { eq: "c" } } } } } }
        ) {
            people {
                name
            }
        }
    }
`;

const disconnectEmployer = /* GraphQL */ `
    mutation {
        updatePeople(
            where: { name: { eq: "a" } }
            update: { employer: { disconnect: { where: { node: { name: { eq: "c" } } } } } }
        ) {
            people {
                name
            }
        }
    }
`;

describe("to-one relationship mutations (opt-in)", () => {
    test("flag off: schema has no to-one connect", async () => {
        const neoSchema = new Neo4jGraphQL({ typeDefs });
        await expect(translateQuery(neoSchema, connectEmployer)).rejects.toThrow();
    });

    const neoSchema = new Neo4jGraphQL({
        typeDefs,
        features: { libraryEnforcement: { toOneRelationshipMutations: true } },
    });

    test("connect", async () => {
        const result = await translateQuery(neoSchema, connectEmployer);
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this0:Company)
              WHERE this0.name = $param1
              CREATE (this)-[this1:WORKS_AT]->(this0)
            }
          }
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("disconnect", async () => {
        const result = await translateQuery(neoSchema, disconnectEmployer);
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              OPTIONAL MATCH (this)-[this0:WORKS_AT]->(this1:Company)
              WHERE this1.name = $param1
              WITH *
              DELETE this0
            }
          }
          WITH this
          RETURN this { .name } AS this"
        `);
    });
});

const mutation = (field: string, op: "connect" | "disconnect", where: string) => /* GraphQL */ `
    mutation {
        updatePeople(
            where: { name: { eq: "a" } }
            update: { ${field}: { ${op}: ${field === "tags" ? "[" : ""}{ where: { node: { name: { eq: "${where}" } } } }${field === "tags" ? "]" : ""} } }
        ) {
            people {
                name
            }
        }
    }
`;

describe("library-side relationship guard (flag on)", () => {
    const neoSchema = new Neo4jGraphQL({
        typeDefs,
        features: {
            libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true },
        },
    });

    test("optional to-one connect: lock, create, validate count > 1", async () => {
        const result = await translateQuery(neoSchema, mutation("employer", "connect", "c"));
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this0:Company)
              WHERE this0.name = $param1
              WITH *
              CALL apoc.lock.nodes([var1 IN [this] WHERE var1 IS NOT NULL])
              CREATE (this)-[this2:WORKS_AT]->(this0)
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:WORKS_AT]->(this3:Company)
          } > 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.employer can only have one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("optional to-one disconnect: locks before reading the old edge, so a replace that waited does not remove a stale edge", async () => {
        const result = await translateQuery(neoSchema, mutation("employer", "disconnect", "c"));
        const cypher = formatCypher(result.cypher);
        expect(cypher).toContain("apoc.lock.nodes");
        expect(cypher.indexOf("apoc.lock.nodes")).toBeLessThan(
            cypher.search(/OPTIONAL MATCH \(this\)-\[this\d+:WORKS_AT\]/)
        );
    });

    test("required to-one connect: validate count <> 1", async () => {
        const result = await translateQuery(neoSchema, mutation("spouse", "connect", "b"));
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this0:Person)
              WHERE this0.name = $param1
              WITH *
              CALL apoc.lock.nodes([var1 IN [this] WHERE var1 IS NOT NULL])
              CREATE (this)-[this2:SPOUSE_OF]->(this0)
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:SPOUSE_OF]->(this3:Person)
          } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.spouse must have exactly one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("required to-one disconnect: lock, delete, validate count <> 1", async () => {
        const result = await translateQuery(neoSchema, mutation("spouse", "disconnect", "b"));
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
              OPTIONAL MATCH (this)-[this1:SPOUSE_OF]->(this2:Person)
              WHERE this2.name = $param1
              WITH *
              DELETE this1
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:SPOUSE_OF]->(this3:Person)
          } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.spouse must have exactly one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("required list disconnect: lock, delete, validate count < 1", async () => {
        const result = await translateQuery(neoSchema, mutation("tags", "disconnect", "t"));
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
              OPTIONAL MATCH (this)-[this1:TAGGED]->(this2:Tag)
              WHERE this2.name = $param1
              WITH *
              DELETE this1
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:TAGGED]->(this3:Tag)
          } < 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.tags must have at least one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("required list connect: cannot break at-least-one, no guard", async () => {
        const result = await translateQuery(neoSchema, mutation("tags", "connect", "t"));
        expect(formatCypher(result.cypher)).not.toContain("apoc.lock.nodes");
    });

    test("required to-one replace: one validate after both writes", async () => {
        const result = await translateQuery(
            neoSchema,
            /* GraphQL */ `
                mutation {
                    updatePeople(
                        where: { name: { eq: "a" } }
                        update: {
                            spouse: {
                                disconnect: { where: { node: { name: { eq: "old" } } } }
                                connect: { where: { node: { name: { eq: "new" } } } }
                            }
                        }
                    ) {
                        people {
                            name
                        }
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
              OPTIONAL MATCH (this)-[this1:SPOUSE_OF]->(this2:Person)
              WHERE this2.name = $param1
              WITH *
              DELETE this1
            }
          }
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this3:Person)
              WHERE this3.name = $param2
              WITH *
              CALL apoc.lock.nodes([var4 IN [this] WHERE var4 IS NOT NULL])
              CREATE (this)-[this5:SPOUSE_OF]->(this3)
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:SPOUSE_OF]->(this6:Person)
          } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.spouse must have exactly one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
        expect(result.cypher.match(/apoc\.util\.validate/g)).toHaveLength(1);
    });
});

describe("required relationships on create (flag on)", () => {
    const flagOn = new Neo4jGraphQL({
        typeDefs,
        features: { libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true } },
    });

    const createWithTags = /* GraphQL */ `
        mutation {
            createPeople(input: [{ name: "a", tags: { connect: [{ where: { node: { name: { eq: "t" } } } }] } }]) {
                people {
                    name
                }
            }
        }
    `;

    const createWithoutRequired = /* GraphQL */ `
        mutation {
            createTags(input: [{ name: "t" }]) {
                tags {
                    name
                }
            }
        }
    `;

    test("flag off: no validation on create", async () => {
        const flagOff = new Neo4jGraphQL({ typeDefs });
        const result = await translateQuery(flagOff, createWithoutRequired);
        expect(result.cypher).not.toContain("apoc.util.validate");
    });

    test("entity without required relationships: no validation", async () => {
        const result = await translateQuery(flagOn, createWithoutRequired);
        expect(result.cypher).not.toContain("apoc.util.validate");
    });

    test("entity with required relationships: validates after nested writes", async () => {
        const result = await translateQuery(flagOn, createWithTags);
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          CALL () {
            CREATE (this0:Person)
            SET this0.name = $param0
            WITH *
            CALL (this0) {
              MATCH (this1:Tag)
              WHERE this1.name = $param1
              CREATE (this0)-[this2:TAGGED]->(this1)
            }
            WITH *
            CALL apoc.util.validate((this0 IS NOT NULL AND COUNT {
              (this0)-[:SPOUSE_OF]->(this3:Person)
            } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.spouse must have exactly one relationship', [0])
            WITH *
            CALL apoc.util.validate((this0 IS NOT NULL AND COUNT {
              (this0)-[:TAGGED]->(this4:Tag)
            } < 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.tags must have at least one relationship', [0])
            RETURN this0 AS this
          }
          WITH this
          CALL (this) {
            RETURN this { .name } AS var5
          }
          RETURN collect(var5) AS data"
        `);
        expect(result.cypher.match(/apoc\.util\.validate/g)).toHaveLength(2);
    });
});

describe("delete guard (flag on)", () => {
    const flagOn = new Neo4jGraphQL({
        typeDefs,
        features: { libraryEnforcement: { relationshipCardinality: true } },
    });
    const deleteTags = /* GraphQL */ `
        mutation {
            deleteTags(where: { name: { eq: "t" } }) {
                nodesDeleted
            }
        }
    `;

    test("flag off: delete is unchanged", async () => {
        const result = await translateQuery(new Neo4jGraphQL({ typeDefs }), deleteTags);
        expect(result.cypher).not.toContain("apoc.");
    });

    test("deleting a node that others require: capture and lock, delete, aggregate, validate survivors", async () => {
        const result = await translateQuery(flagOn, deleteTags);
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Tag)
          WHERE this.name = $param0
          WITH *
          CALL (this) {
            OPTIONAL MATCH (this0:Person)-[:TAGGED]->(this)
            RETURN collect(DISTINCT this0) AS var1
          }
          CALL apoc.lock.nodes(([] + var1))
          WITH *
          DETACH DELETE this
          WITH collect(var1) AS var2, collect(this) AS var3
          CALL apoc.util.validate(any(this4 IN coll.flatten(var2, 2147483647) WHERE (NOT (this4 IN coll.flatten(var3, 2147483647)) AND COUNT {
            (this4)-[:TAGGED]->(this5:Tag)
          } < 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.tags must have at least one relationship', [0])"
        `);
    });

    test("deleting a node nobody requires: unchanged", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    deleteCompanies(where: { name: { eq: "c" } }) {
                        nodesDeleted
                    }
                }
            `
        );
        expect(result.cypher).not.toContain("apoc.");
    });
});

describe("nested create guard (flag on)", () => {
    const flagOn = new Neo4jGraphQL({
        typeDefs,
        features: { libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true } },
    });

    test("update with nested create of an optional to-one: lock parent, create, validate at end", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updatePeople(
                        where: { name: { eq: "a" } }
                        update: { employer: { create: { node: { name: "c" } } } }
                    ) {
                        people {
                            name
                        }
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
            CREATE (this1:Company)
            MERGE (this)-[this2:WORKS_AT]->(this1)
            SET this1.name = $param1
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:WORKS_AT]->(this3:Company)
          } > 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.employer can only have one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });
});

describe("nested delete guard (flag on)", () => {
    const flagOn = new Neo4jGraphQL({
        typeDefs,
        features: { libraryEnforcement: { relationshipCardinality: true } },
    });

    test("update with nested delete of required targets: guard validates the surviving parent", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updatePeople(
                        where: { name: { eq: "a" } }
                        update: { tags: [{ delete: [{ where: { node: { name: { eq: "t" } } } }] }] }
                    ) {
                        people {
                            name
                        }
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            OPTIONAL MATCH (this)-[this0:TAGGED]->(this1:Tag)
            WHERE this1.name = $param1
            WITH *
            CALL (this1) {
              OPTIONAL MATCH (this2:Person)-[:TAGGED]->(this1)
              RETURN collect(DISTINCT this2) AS var3
            }
            CALL apoc.lock.nodes(([] + var3))
            WITH this0, collect(DISTINCT this1) AS var4, collect(var3) AS var5
            CALL (var4) {
              UNWIND var4 AS var6
              DETACH DELETE var6
            }
            WITH collect(var5) AS var7, collect(var4) AS var8
            CALL apoc.util.validate(any(this9 IN coll.flatten(var7, 2147483647) WHERE (NOT (this9 IN coll.flatten(var8, 2147483647)) AND COUNT {
              (this9)-[:TAGGED]->(this10:Tag)
            } < 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.tags must have at least one relationship', [0])
          }
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("delete mutation with nested delete: the parent is deleted afterwards, so it is not validated", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    deletePeople(
                        where: { name: { eq: "a" } }
                        delete: { tags: [{ where: { node: { name: { eq: "t" } } } }] }
                    ) {
                        nodesDeleted
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            OPTIONAL MATCH (this)-[this0:TAGGED]->(this1:Tag)
            WHERE this1.name = $param1
            WITH *
            CALL (this1) {
              OPTIONAL MATCH (this2:Person)-[:TAGGED]->(this1)
              RETURN collect(DISTINCT this2) AS var3
            }
            CALL apoc.lock.nodes(([] + var3))
            WITH this0, collect(DISTINCT this1) AS var4, collect(var3) AS var5
            CALL (var4) {
              UNWIND var4 AS var6
              DETACH DELETE var6
            }
            WITH collect(var5) AS var7, collect(var4) AS var8
            CALL apoc.util.validate(any(this9 IN coll.flatten(var7, 2147483647) WHERE (NOT (this9 IN (coll.flatten(var8, 2147483647) + [this])) AND COUNT {
              (this9)-[:TAGGED]->(this10:Tag)
            } < 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.tags must have at least one relationship', [0])
          }
          WITH *
          CALL (this) {
            OPTIONAL MATCH (this11:Person)-[:SPOUSE_OF]->(this)
            RETURN collect(DISTINCT this11) AS var12
          }
          CALL apoc.lock.nodes(([] + var12))
          WITH *
          DETACH DELETE this
          WITH collect(var12) AS var13, collect(this) AS var14
          CALL apoc.util.validate(any(this15 IN coll.flatten(var13, 2147483647) WHERE (NOT (this15 IN coll.flatten(var14, 2147483647)) AND COUNT {
            (this15)-[:SPOUSE_OF]->(this16:Person)
          } <> 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.spouse must have exactly one relationship', [0])"
        `);
    });
});
