/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { Neo4jGraphQL } from "../../../src";
import { formatCypher, formatParams, translateQuery } from "../utils/tck-test-utils";

describe("Cypher Aggregations DateTime", () => {
    let typeDefs: string;
    let neoSchema: Neo4jGraphQL;

    beforeAll(() => {
        typeDefs = /* GraphQL */ `
            type Movie @node {
                createdAt: DateTime!
            }
        `;

        neoSchema = new Neo4jGraphQL({
            typeDefs,
        });
    });

    test("Min", async () => {
        const query = /* GraphQL */ `
            {
                moviesConnection {
                    aggregate {
                        node {
                            createdAt {
                                min
                            }
                        }
                    }
                }
            }
        `;

        const result = await translateQuery(neoSchema, query);

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            CALL () {
              MATCH (this:Movie)
              WITH DISTINCT this
              RETURN {min: head([var0 IN [datetime(toString(min(this.createdAt)))] WHERE var0 IS NOT NULL | toString(datetime({datetime: var0, timezone: var0.offset}))])} AS var1
            }
            RETURN {aggregate: {node: {createdAt: var1}}} AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`"{}"`);
    });

    test("Max", async () => {
        const query = /* GraphQL */ `
            {
                moviesConnection {
                    aggregate {
                        node {
                            createdAt {
                                max
                            }
                        }
                    }
                }
            }
        `;

        const result = await translateQuery(neoSchema, query);

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            CALL () {
              MATCH (this:Movie)
              WITH DISTINCT this
              RETURN {max: head([var0 IN [datetime(toString(max(this.createdAt)))] WHERE var0 IS NOT NULL | toString(datetime({datetime: var0, timezone: var0.offset}))])} AS var1
            }
            RETURN {aggregate: {node: {createdAt: var1}}} AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`"{}"`);
    });

    test("Min and Max", async () => {
        const query = /* GraphQL */ `
            {
                moviesConnection {
                    aggregate {
                        node {
                            createdAt {
                                min
                                max
                            }
                        }
                    }
                }
            }
        `;

        const result = await translateQuery(neoSchema, query);

        expect(formatCypher(result.cypher)).toMatchInlineSnapshot(`
            "CYPHER 25
            CALL () {
              MATCH (this:Movie)
              WITH DISTINCT this
              RETURN {min: head([var0 IN [datetime(toString(min(this.createdAt)))] WHERE var0 IS NOT NULL | toString(datetime({datetime: var0, timezone: var0.offset}))]), max: head([var1 IN [datetime(toString(max(this.createdAt)))] WHERE var1 IS NOT NULL | toString(datetime({datetime: var1, timezone: var1.offset}))])} AS var2
            }
            RETURN {aggregate: {node: {createdAt: var2}}} AS this"
        `);

        expect(formatParams(result.params)).toMatchInlineSnapshot(`"{}"`);
    });
});
