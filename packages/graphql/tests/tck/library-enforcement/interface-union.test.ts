/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../src";
import { formatCypher, translateQuery } from "../utils/tck-test-utils";

const typeDefs = /* GraphQL */ `
    interface Content {
        title: String!
    }

    type Movie implements Content @node {
        title: String!
    }

    type Series implements Content @node {
        title: String!
    }

    union Subject = Movie | Series

    type Person @node {
        name: String!
        favourite: Content @relationship(type: "FAVOURITE", direction: OUT, required: true)
        featured: Subject @relationship(type: "FEATURED", direction: OUT, required: true)
    }
`;

const flagOn = new Neo4jGraphQL({
    typeDefs,
    features: { libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true } },
});
const flagOff = new Neo4jGraphQL({ typeDefs });

describe("interface and union targets (flag on)", () => {
    test("replacing an interface-typed to-one runs the removals before the additions, then validates once", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updatePeople(
                        where: { name: { eq: "p" } }
                        update: { favourite: { disconnect: {}, connect: { where: { node: { title: { eq: "m" } } } } } }
                    ) {
                        people {
                            name
                        }
                    }
                }
            `
        );
        const cypher = formatCypher(result.cypher);
        // every DELETE comes before every CREATE, and there is a single validation after both
        expect(cypher.lastIndexOf("DELETE")).toBeLessThan(cypher.indexOf("CREATE"));
        expect(cypher.match(/apoc\.util\.validate/g)).toHaveLength(1);
        expect(cypher).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Person)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
              OPTIONAL MATCH (this)-[this1:FAVOURITE]->(this2:Movie)
              WITH *
              DELETE this1
            }
            CALL (this) {
              CALL apoc.lock.nodes([var3 IN [this] WHERE var3 IS NOT NULL])
              OPTIONAL MATCH (this)-[this4:FAVOURITE]->(this5:Series)
              WITH *
              DELETE this4
            }
          }
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this6:Movie)
              WHERE this6.title = $param1
              WITH *
              CALL apoc.lock.nodes([var7 IN [this] WHERE var7 IS NOT NULL])
              CREATE (this)-[this8:FAVOURITE]->(this6)
            }
            CALL (this) {
              MATCH (this9:Series)
              WHERE this9.title = $param2
              WITH *
              CALL apoc.lock.nodes([var10 IN [this] WHERE var10 IS NOT NULL])
              CREATE (this)-[this11:FAVOURITE]->(this9)
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:FAVOURITE]->(this12)
          } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.favourite must have exactly one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("deleting a type that an interface-typed required field can point at: capture, lock, delete, validate survivors", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    deleteMovies(where: { title: { eq: "m" } }) {
                        nodesDeleted
                    }
                }
            `
        );
        const cypher = formatCypher(result.cypher);
        expect(cypher).toMatch(/\(this\d+:Person\)-\[:FAVOURITE\]->\(this\)/);
        expect(cypher).toMatch(/\(this\d+:Person\)-\[:FEATURED\]->\(this\)/);
        expect(cypher).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Movie)
          WHERE this.title = $param0
          WITH *
          CALL (this) {
            OPTIONAL MATCH (this0:Person)-[:FAVOURITE]->(this)
            RETURN collect(DISTINCT this0) AS var1
          }
          CALL (this) {
            OPTIONAL MATCH (this2:Person)-[:FEATURED]->(this)
            RETURN collect(DISTINCT this2) AS var3
          }
          CALL apoc.lock.nodes((([] + var1) + var3))
          WITH *
          DETACH DELETE this
          WITH collect(var1) AS var4, collect(var3) AS var5, collect(this) AS var6
          CALL apoc.util.validate(any(this7 IN coll.flatten(var4, 2147483647) WHERE (NOT (this7 IN coll.flatten(var6, 2147483647)) AND COUNT {
            (this7)-[:FAVOURITE]->(this8)
          } <> 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.favourite must have exactly one relationship', [0])
          CALL apoc.util.validate(any(this9 IN coll.flatten(var5, 2147483647) WHERE (NOT (this9 IN coll.flatten(var6, 2147483647)) AND COUNT {
            (this9)-[:FEATURED]->(this10)
          } <> 1)), '@neo4j/graphql/RELATIONSHIP-REQUIREDPerson.featured must have exactly one relationship', [0])"
        `);
    });

    test("flag off: deleting a union member is unchanged", async () => {
        const result = await translateQuery(
            flagOff,
            /* GraphQL */ `
                mutation {
                    deleteSeries(where: { title: { eq: "s" } }) {
                        nodesDeleted
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Series)
          WHERE this.title = $param0
          DETACH DELETE this"
        `);
    });
});
