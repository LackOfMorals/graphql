/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../src";
import { formatCypher, translateQuery } from "../utils/tck-test-utils";

const typeDefs = /* GraphQL */ `
    type Link @node {
        name: String!
        next: Link @relationship(type: "NEXT", direction: OUT, properties: "NextProps")
        anchor: Anchor @relationship(type: "ANCHORED", direction: OUT, required: true, properties: "AnchorProps")
    }

    type Anchor @node {
        name: String!
    }

    type NextProps @relationshipProperties {
        since: Int!
        note: String
    }

    type AnchorProps @relationshipProperties {
        role: String!
    }
`;

const flagOn = new Neo4jGraphQL({
    typeDefs,
    features: { libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true } },
});

describe("relationship properties with the guard on", () => {
    test("connect with edge data: lock, create with the properties, validate", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updateLinks(
                        where: { name: { eq: "a" } }
                        update: {
                            next: { connect: { where: { node: { name: { eq: "x" } } }, edge: { since: 7, note: "n" } } }
                        }
                    ) {
                        links {
                            name
                        }
                    }
                }
            `
        );
        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Link)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this0:Link)
              WHERE this0.name = $param1
              WITH *
              CALL apoc.lock.nodes([var1 IN [this] WHERE var1 IS NOT NULL])
              CREATE (this)-[this2:NEXT]->(this0)
              SET
                this2.since = $param2,
                this2.note = $param3
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:NEXT]->(this3:Link)
          } > 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDLink.next can only have one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("replace a required to-one with new edge data: removals first, one validation at the end", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updateLinks(
                        where: { name: { eq: "a" } }
                        update: {
                            anchor: {
                                disconnect: {}
                                connect: { where: { node: { name: { eq: "b" } } }, edge: { role: "new" } }
                            }
                        }
                    ) {
                        links {
                            name
                        }
                    }
                }
            `
        );
        const cypher = formatCypher(result.cypher);
        expect(cypher.lastIndexOf("DELETE")).toBeLessThan(cypher.indexOf("CREATE"));
        expect(cypher.match(/apoc\.util\.validate/g)).toHaveLength(1);
        expect(cypher).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Link)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            CALL (this) {
              CALL apoc.lock.nodes([var0 IN [this] WHERE var0 IS NOT NULL])
              OPTIONAL MATCH (this)-[this1:ANCHORED]->(this2:Anchor)
              WITH *
              DELETE this1
            }
          }
          WITH *
          CALL (*) {
            CALL (this) {
              MATCH (this3:Anchor)
              WHERE this3.name = $param1
              WITH *
              CALL apoc.lock.nodes([var4 IN [this] WHERE var4 IS NOT NULL])
              CREATE (this)-[this5:ANCHORED]->(this3)
              SET this5.role = $param2
            }
          }
          WITH *
          CALL apoc.util.validate((this IS NOT NULL AND COUNT {
            (this)-[:ANCHORED]->(this6:Anchor)
          } <> 1), '@neo4j/graphql/RELATIONSHIP-REQUIREDLink.anchor must have exactly one relationship', [0])
          WITH this
          RETURN this { .name } AS this"
        `);
    });

    test("updating only edge properties needs no guard", async () => {
        const result = await translateQuery(
            flagOn,
            /* GraphQL */ `
                mutation {
                    updateLinks(
                        where: { name: { eq: "a" } }
                        update: { next: { update: { edge: { since: { set: 99 } } } } }
                    ) {
                        links {
                            name
                        }
                    }
                }
            `
        );
        const cypher = formatCypher(result.cypher);
        expect(cypher).not.toContain("apoc.lock.nodes");
        expect(cypher).not.toContain("apoc.util.validate");
        expect(cypher).toMatchInlineSnapshot(`
          "CYPHER 25
          MATCH (this:Link)
          WITH *
          WHERE this.name = $param0
          WITH *
          CALL (*) {
            MATCH (this)-[this0:NEXT]->(this1:Link)
            WITH *
            SET this0.since = $param1
          }
          WITH this
          RETURN this { .name } AS this"
        `);
    });
});
