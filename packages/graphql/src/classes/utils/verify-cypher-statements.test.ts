/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { mergeTypeDefs } from "@graphql-tools/merge";
import { gql } from "graphql-tag";
import type { Driver } from "neo4j-driver";
import { Neo4jError } from "neo4j-driver";
import { generateModel } from "../../schema-model/generate-model";
import { Neo4jGraphQLSchemaValidationError } from "../Error";
import { buildCypherStatementCheck, collectCypherStatements, verifyCypherStatements } from "./verify-cypher-statements";

describe("@cypher statement check", () => {
    const typeDefs = gql`
        interface Production {
            title: String
            rating: Float @cypher(statement: "RETURN 1.0 AS r", columnName: "r")
        }

        type Movie implements Production @node {
            title: String
            rating: Float @cypher(statement: "RETURN 1.0 AS r", columnName: "r")
            actorCount: Int @cypher(statement: "MATCH (this)<-[:ACTED_IN]-(a) RETURN count(a) AS c", columnName: "c")
            actors: [Actor!]! @relationship(type: "ACTED_IN", direction: IN, properties: "ActedIn")
        }

        type Actor @node {
            name: String
        }

        type ActedIn @relationshipProperties {
            role: String
            roleUpper: String @cypher(statement: "RETURN toUpper(this.role) AS u", columnName: "u")
        }

        type Query {
            topMovie: Movie @cypher(statement: "MATCH (m:Movie) RETURN m LIMIT 1", columnName: "m")
        }
    `;

    test("collects each statement once per Type.field, with what `this` is", () => {
        const sites = collectCypherStatements(generateModel(mergeTypeDefs(typeDefs)));

        expect(sites.map(({ location, target }) => [location, target]).sort()).toEqual([
            ["ActedIn.roleUpper", "relationship"],
            ["Movie.actorCount", "node"],
            ["Movie.rating", "node"],
            ["Production.rating", "node"],
            ["Query.topMovie", "root"],
        ]);
    });

    test("wraps node, relationship and root statements as the library runs them", () => {
        const statement = "RETURN 1 AS x";

        expect(buildCypherStatementCheck({ location: "T.f", statement, target: "node" })).toMatchInlineSnapshot(`
          "MATCH (this)
          CALL (this) {
            WITH this AS this
            RETURN 1 AS x
          }
          RETURN *"
        `);
        expect(buildCypherStatementCheck({ location: "T.f", statement, target: "relationship" }))
            .toMatchInlineSnapshot(`
              "MATCH (this0)-[this]->(this1)
              CALL (this) {
                WITH this AS this
                RETURN 1 AS x
              }
              RETURN *"
            `);
        expect(buildCypherStatementCheck({ location: "Query.f", statement, target: "root" })).toMatchInlineSnapshot(`
          "CALL {
            RETURN 1 AS x
          }
          RETURN *"
        `);
    });

    test("runs each statement as CYPHER 25 EXPLAIN and lists every failure", async () => {
        const queries: string[] = [];
        const driver = {
            session: () => ({
                run: (cypher: string) => {
                    queries.push(cypher);
                    if (cypher.includes("SET a = b")) {
                        return Promise.reject(
                            new Neo4jError(
                                "Invalid input 'NODE' for b.",
                                "Neo.ClientError.Statement.TypeError",
                                "22N27",
                                ""
                            )
                        );
                    }
                    return Promise.resolve({ records: [] });
                },
                close: () => Promise.resolve(),
            }),
        } as unknown as Driver;

        const check = verifyCypherStatements({
            driver,
            sites: [
                { location: "Movie.ok", statement: "RETURN 1 AS x", target: "node" },
                { location: "Mutation.copy", statement: "MATCH (a), (b) SET a = b RETURN a", target: "root" },
            ],
        });

        await expect(check).rejects.toThrow(
            new Neo4jGraphQLSchemaValidationError(
                "These @cypher statements do not compile as Cypher 25:\nMutation.copy: 22N27 Invalid input 'NODE' for b."
            )
        );
        expect(queries).toHaveLength(2);
        expect(queries.every((q) => q.startsWith("CYPHER 25\nEXPLAIN "))).toBe(true);
    });
});
