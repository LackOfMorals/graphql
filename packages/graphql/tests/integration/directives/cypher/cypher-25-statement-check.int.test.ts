/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../../utils/graphql-types";
import { TestHelper } from "../../../utils/tests-helper";

describe("@cypher statements are compiled as Cypher 25 when the schema is built (ADR-0001)", () => {
    const testHelper = new TestHelper();
    let Movie: UniqueType;

    beforeEach(() => {
        Movie = testHelper.createUniqueType("Movie");
    });

    afterEach(async () => {
        await testHelper.close();
    });

    test("builds the schema when every statement is valid Cypher 25", async () => {
        const typeDefs = /* GraphQL */ `
            type ${Movie} @node {
                title: String
                titleUpper: String @cypher(statement: "RETURN toUpper(this.title) AS t", columnName: "t")
            }

            type Query {
                movieCount: Int! @cypher(statement: "MATCH (m:${Movie}) RETURN count(m) AS c", columnName: "c")
            }
        `;

        const neoSchema = await testHelper.initNeo4jGraphQL({ typeDefs });

        await expect(neoSchema.getSchema()).resolves.toBeDefined();
    });

    test("rejects the schema and names each statement that Cypher 25 rejects", async () => {
        // Cypher 5 accepts SET from a node; Cypher 25 requires properties(...)
        const typeDefs = /* GraphQL */ `
            type ${Movie} @node {
                title: String
                ok: String @cypher(statement: "RETURN this.title AS t", columnName: "t")
            }

            type Mutation {
                copyMovie(from: String!, to: String!): ${Movie}
                    @cypher(
                        statement: "MATCH (a:${Movie} {title: $from}), (b:${Movie} {title: $to}) SET b = a RETURN b"
                        columnName: "b"
                    )
            }
        `;

        const neoSchema = await testHelper.initNeo4jGraphQL({ typeDefs });

        const error = await neoSchema.getSchema().then(
            () => undefined,
            (e: unknown) => e as Error
        );

        expect(error?.message).toMatch(
            /^These @cypher statements do not compile as Cypher 25:\nMutation\.copyMovie: 22[0-9A-Z]{3} /
        );
        expect(error?.message).not.toContain(`${Movie}.ok`);
    });
});
