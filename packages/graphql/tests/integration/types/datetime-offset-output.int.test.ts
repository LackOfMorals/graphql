/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

// DateTime values, including ones stored with a zone name, reach clients as UTC ISO 8601 strings.
describe("DateTime output format", () => {
    const testHelper = new TestHelper();
    let Event: UniqueType;

    beforeEach(async () => {
        Event = testHelper.createUniqueType("Event");

        await testHelper.executeCypher(`
            CREATE (:${Event} {
                name: "a",
                at: datetime("2020-06-01T10:20:30.120[Europe/London]"),
                ats: [datetime("2020-01-01T10:20:30.000001+01:00[Europe/Stockholm]"), datetime("2020-01-01T00:00:00Z")]
            })
            CREATE (:${Event} {name: "b"})
            CREATE (:${Event} {name: "c", at: datetime("2021-01-01T00:00:00.5-05:30")})
        `);

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Event} @node {
                    name: String!
                    at: DateTime
                    ats: [DateTime!]
                }
            `,
        });
    });

    afterEach(async () => {
        await testHelper.close();
    });

    test("fields and list fields, with null kept", async () => {
        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            query {
                ${Event.plural}(sort: [{ name: ASC }]) {
                    name
                    at
                    ats
                }
            }
        `);

        expect(result.errors).toBeUndefined();
        expect(result.data?.[Event.plural]).toEqual([
            {
                name: "a",
                at: "2020-06-01T09:20:30.120Z",
                ats: ["2020-01-01T09:20:30.000Z", "2020-01-01T00:00:00.000Z"],
            },
            { name: "b", at: null, ats: null },
            { name: "c", at: "2021-01-01T05:30:00.500Z", ats: null },
        ]);
    });

    test("aggregations, with null when nothing matches", async () => {
        const query = (name: string) => /* GraphQL */ `
            query {
                ${Event.operations.connection}(where: { name: { in: ${name} } }) {
                    aggregate {
                        node {
                            at {
                                min
                                max
                            }
                        }
                    }
                }
            }
        `;

        const all = await testHelper.executeGraphQL(query(`["a", "b", "c"]`));
        expect(all.errors).toBeUndefined();
        expect(all.data?.[Event.operations.connection]).toEqual({
            aggregate: {
                node: { at: { min: "2020-06-01T09:20:30.120Z", max: "2021-01-01T05:30:00.500Z" } },
            },
        });

        const none = await testHelper.executeGraphQL(query(`["b"]`));
        expect(none.errors).toBeUndefined();
        expect(none.data?.[Event.operations.connection]).toEqual({
            aggregate: { node: { at: { min: null, max: null } } },
        });
    });
});
