/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../../../src";
import { formatCypher, formatParams, translateQuery } from "../../../utils/tck-test-utils";

describe("Cypher -> Connections -> Filtering -> Relationship -> Temporal", () => {
    let typeDefs: string;
    let neoSchema: Neo4jGraphQL;

    beforeAll(() => {
        typeDefs = /* GraphQL */ `
            type Movie @node {
                title: String!
                actors: [Actor!]! @relationship(type: "ACTED_IN", properties: "ActedIn", direction: IN)
            }

            type Actor @node {
                name: String!
                movies: [Movie!]! @relationship(type: "ACTED_IN", properties: "ActedIn", direction: OUT)
            }

            type ActedIn @relationshipProperties {
                startDate: Date
                endDateTime: DateTime
            }
        `;

        neoSchema = new Neo4jGraphQL({
            typeDefs,
        });
    });

    test("GT and LT", async () => {
        const query = /* GraphQL */ `
            query {
                movies {
                    title
                    actorsConnection(
                        where: {
                            edge: { startDate: { gt: "2000-01-01" }, endDateTime: { lt: "2010-01-01T00:00:00.000Z" } }
                        }
                    ) {
                        edges {
                            properties {
                                startDate
                                endDateTime
                            }
                            node {
                                name
                            }
                        }
                    }
                }
            }
        `;

        const result = await translateQuery(neoSchema, query);

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            MATCH (this:Movie)
            CALL (this) {
              MATCH (this)<-[this0:ACTED_IN]-(this1:Actor)
              WHERE (this0.startDate > $param0 AND this0.endDateTime < datetime($param1))
              WITH collect({node: this1, relationship: this0}) AS edges
              CALL (edges) {
                UNWIND edges AS edge
                WITH edge.node AS this1, edge.relationship AS this0
                RETURN collect({properties: {startDate: this0.startDate, endDateTime: head([var2 IN [datetime(toString(this0.endDateTime))] WHERE var2 IS NOT NULL | toString(datetime({datetime: var2, timezone: var2.offset}))]), __resolveType: 'ActedIn'}, node: {name: this1.name, __resolveType: 'Actor'}}) AS var3
              }
              RETURN {edges: var3} AS var4
            }
            RETURN this { .title, actorsConnection: var4 } AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`
            "{
                \\"param0\\": {
                    \\"year\\": 2000,
                    \\"month\\": 1,
                    \\"day\\": 1
                },
                \\"param1\\": \\"2010-01-01T00:00:00.000Z\\"
            }"
        `);
    });
});
