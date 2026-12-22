/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../src";
import { createBearerToken } from "../../utils/create-bearer-token";
import { formatCypher, formatParams, translateQuery } from "../utils/tck-test-utils";

describe("https://github.com/neo4j/graphql/issues/4405", () => {
    test("authorization should work when the filter value is an array", async () => {
        const typeDefs = /* GraphQL */ `
            type Movie @node {
                title: String
            }

            type Actor
                @node
                @authorization(
                    validate: [
                        {
                            when: [BEFORE]
                            operations: [READ]
                            where: { node: { actedInConnection: { some: { node: { title: { in: ["Matrix"] } } } } } }
                        }
                    ]
                ) {
                name: String!
                actedIn: [Movie!]! @relationship(type: "ACTED_IN", direction: OUT)
            }
        `;

        const neoSchema = new Neo4jGraphQL({ typeDefs, features: { authorization: { key: "secret" } } });

        const query = /* GraphQL */ `
            query actors {
                actors {
                    name
                }
            }
        `;

        const token = createBearerToken("secret", { roles: ["admin"], id: "something", email: "something" });
        const result = await translateQuery(neoSchema, query, { token });

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            MATCH (this:Actor)
            WITH *
            CALL apoc.util.validate(NOT ($isAuthenticated = true AND EXISTS {
              MATCH (this)-[this0:ACTED_IN]->(this1:Movie)
              WHERE ($param1 IS NOT NULL AND this1.title IN $param1)
            }), '@neo4j/graphql/FORBIDDEN', [])
            RETURN this { .name } AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`
            "{
                \\"isAuthenticated\\": true,
                \\"param1\\": [
                    \\"Matrix\\"
                ]
            }"
        `);
    });

    test("authorization should work when the filter value is an array, inside logical", async () => {
        const typeDefs = /* GraphQL */ `
            type Movie @node {
                title: String
            }

            type Actor
                @node
                @authorization(
                    validate: [
                        {
                            when: [BEFORE]
                            operations: [READ]
                            where: {
                                node: {
                                    actedInConnection: {
                                        some: {
                                            node: {
                                                OR: [
                                                    { title: { in: ["Matrix"] } }
                                                    { title: { in: ["Forrest Gump", "Top Gun"] } }
                                                ]
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    ]
                ) {
                name: String!
                actedIn: [Movie!]! @relationship(type: "ACTED_IN", direction: OUT)
            }
        `;

        const neoSchema = new Neo4jGraphQL({ typeDefs, features: { authorization: { key: "secret" } } });

        const query = /* GraphQL */ `
            query actors {
                actors {
                    name
                }
            }
        `;

        const token = createBearerToken("secret", { roles: ["admin"], id: "something", email: "something" });
        const result = await translateQuery(neoSchema, query, { token });

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            MATCH (this:Actor)
            WITH *
            CALL apoc.util.validate(NOT ($isAuthenticated = true AND EXISTS {
              MATCH (this)-[this0:ACTED_IN]->(this1:Movie)
              WHERE (($param1 IS NOT NULL AND this1.title IN $param1) OR ($param2 IS NOT NULL AND this1.title IN $param2))
            }), '@neo4j/graphql/FORBIDDEN', [])
            RETURN this { .name } AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`
            "{
                \\"isAuthenticated\\": true,
                \\"param1\\": [
                    \\"Matrix\\"
                ],
                \\"param2\\": [
                    \\"Forrest Gump\\",
                    \\"Top Gun\\"
                ]
            }"
        `);
    });
});
