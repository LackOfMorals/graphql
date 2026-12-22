/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../../utils/graphql-types";
import { TestHelper } from "../../../utils/tests-helper";

// Every UNION branch of a @cypher statement must see `this` as the parent,
// whether the field is selected at the top level or nested.
describe("@cypher UNION statements keep `this` in every branch", () => {
    const testHelper = new TestHelper();

    let Song: UniqueType;
    let Album: UniqueType;
    let Artist: UniqueType;
    let Label: UniqueType;

    beforeEach(async () => {
        Song = testHelper.createUniqueType("Song");
        Album = testHelper.createUniqueType("Album");
        Artist = testHelper.createUniqueType("Artist");
        Label = testHelper.createUniqueType("Label");

        const typeDefs = /* GraphQL */ `
            type ${Song} @node {
                title: String!
            }

            type ${Album} @node {
                title: String!
            }

            union Work = ${Song} | ${Album}

            type ${Artist} @node {
                name: String!
                works: [Work!]!
                    @cypher(
                        statement: """
                        MATCH (this)-[:MADE]->(s:${Song}) RETURN s AS work
                        UNION
                        MATCH (this)-[:MADE]->(a:${Album}) RETURN a AS work
                        """
                        columnName: "work"
                    )
            }

            type ${Label} @node {
                name: String!
                artists: [${Artist}!]! @relationship(type: "SIGNED", direction: OUT)
            }
        `;

        await testHelper.executeCypher(`
            CREATE (l:${Label} {name: "label"})-[:SIGNED]->(a1:${Artist} {name: "a1"})
            CREATE (a1)-[:MADE]->(:${Song} {title: "s1"}), (a1)-[:MADE]->(:${Album} {title: "al1"})
            CREATE (a2:${Artist} {name: "a2"})-[:MADE]->(:${Album} {title: "al2"})
        `);

        await testHelper.initNeo4jGraphQL({ typeDefs });
    });

    afterEach(async () => {
        await testHelper.close();
    });

    const works = () => `works {
        ... on ${Song} { title }
        ... on ${Album} { title }
    }`;

    test("top-level field", async () => {
        const result = await testHelper.executeGraphQL(`
            query {
                ${Artist.plural}(sort: [{ name: ASC }]) {
                    name
                    ${works()}
                }
            }
        `);

        expect(result.errors).toBeUndefined();
        expect(result.data?.[Artist.plural]).toEqual([
            { name: "a1", works: expect.toIncludeSameMembers([{ title: "s1" }, { title: "al1" }]) },
            { name: "a2", works: [{ title: "al2" }] },
        ]);
    });

    test("nested field", async () => {
        const result = await testHelper.executeGraphQL(`
            query {
                ${Label.plural} {
                    artists {
                        name
                        ${works()}
                    }
                }
            }
        `);

        expect(result.errors).toBeUndefined();
        expect(result.data?.[Label.plural]).toEqual([
            {
                artists: [{ name: "a1", works: expect.toIncludeSameMembers([{ title: "s1" }, { title: "al1" }]) }],
            },
        ]);
    });
});
