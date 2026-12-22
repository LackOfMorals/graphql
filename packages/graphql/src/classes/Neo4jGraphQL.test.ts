/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { GraphQLSchema } from "graphql";
import type { Driver } from "neo4j-driver";
import { DBMS_COMPONENTS_QUERY, REQUIRED_APOC_FUNCTIONS } from "../constants";
import { getErrorAsync, NoErrorThrownError } from "../../tests/utils/get-error";
import Neo4jGraphQL from "./Neo4jGraphQL";

describe("Neo4jGraphQL", () => {
    test("should construct", () => {
        // @ts-ignore
        expect(new Neo4jGraphQL({ typeDefs: "type User {id: ID}" })).toBeInstanceOf(Neo4jGraphQL);
    });

    describe("methods", () => {
        describe("checkNeo4jCompat", () => {
            test("should throw neo4j-driver Driver missing", async () => {
                const neoSchema = new Neo4jGraphQL({ typeDefs: "type User {id: ID}" });

                await expect(neoSchema.checkNeo4jCompat()).rejects.toThrow(`neo4j-driver Driver missing`);
            });
        });

        describe("getSchema checks the database", () => {
            const typeDefs = /* GraphQL */ `
                type Movie @node {
                    title: String
                }
            `;

            function fakeDriver(version: string): { driver: Driver; queries: string[] } {
                const queries: string[] = [];
                const session = {
                    run: (cypher: string) => {
                        queries.push(cypher);
                        const row: Record<string, unknown> =
                            cypher === DBMS_COMPONENTS_QUERY
                                ? { version, edition: "enterprise" }
                                : { functions: REQUIRED_APOC_FUNCTIONS };
                        return Promise.resolve({ records: [{ get: (key: string) => row[key], toObject: () => row }] });
                    },
                    close: () => Promise.resolve(),
                };
                const driver = {
                    session: () => session,
                    verifyConnectivity: () => Promise.resolve(),
                } as unknown as Driver;
                return { driver, queries };
            }

            test("rejects a Neo4j version below 2026.11", async () => {
                const { driver } = fakeDriver("5.26.0");
                const neoSchema = new Neo4jGraphQL({ typeDefs, driver });

                await expect(neoSchema.getSchema()).rejects.toThrow(
                    "Expected minimum Neo4j version: '2026.11', received: '5.26.0'"
                );
            });

            test("probes the version without a Cypher prefix, once", async () => {
                const { driver, queries } = fakeDriver("2026.11.0");
                const neoSchema = new Neo4jGraphQL({ typeDefs, driver });

                await neoSchema.getSchema();
                await neoSchema.getSchema();

                expect(queries.filter((q) => q === DBMS_COMPONENTS_QUERY)).toHaveLength(1);
                expect(queries.filter((q) => q.startsWith("CYPHER 25\n"))).toHaveLength(1);
            });

            test("does not touch the database without a constructor driver", async () => {
                const neoSchema = new Neo4jGraphQL({ typeDefs });

                await expect(neoSchema.getSchema()).resolves.toBeDefined();
            });
        });

        describe("getExecutableSchema", () => {
            test("error should contain path", async () => {
                let schema: GraphQLSchema | undefined = undefined;
                const typeDefs = /* GraphQL */ `
                    type User @node @authorization(filter: [{ where: { banana: { id: "$jwt.sub" } } }]) {
                        id: ID
                    }
                `;
                const errors: Error[] = await getErrorAsync(async () => {
                    schema = await new Neo4jGraphQL({
                        typeDefs,
                    }).getExecutableSchema();
                });
                expect(errors).toHaveLength(1);
                expect(errors[0]).not.toBeInstanceOf(NoErrorThrownError);
                expect(errors[0]).toHaveProperty("path", ["User", "@authorization", "filter", 0, "where"]);
                expect(schema).toBeUndefined();
            });
        });
    });
});
