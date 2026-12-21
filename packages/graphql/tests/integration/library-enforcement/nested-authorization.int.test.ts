/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * The guard shares nested operations with authorization rules, which add their own validations, and a mutation's
 * response can select nested fields, aggregations and `@cypher` fields after the guarded write.
 *
 * Requires APOC Core.
 */
describe("nested mutations: authorization, aggregation and @cypher fields with the guard on", () => {
    const testHelper = new TestHelper();
    const secret = "secret";
    let Link: UniqueType;
    let Anchor: UniqueType;
    let Tag: UniqueType;

    beforeEach(async () => {
        Link = testHelper.createUniqueType("Link");
        Anchor = testHelper.createUniqueType("Anchor");
        Tag = testHelper.createUniqueType("Tag");

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type JWTPayload @jwt {
                    roles: [String!]!
                }
                type ${Link} @node {
                    name: String!
                    next: ${Link} @relationship(type: "NEXT", direction: OUT)
                    anchor: ${Anchor} @relationship(type: "ANCHORED", direction: OUT, required: true)
                    tags: [${Tag}!]! @relationship(type: "TAGGED", direction: OUT, required: true)
                    reachable: Int
                        @cypher(statement: "MATCH (this)-[:NEXT*]->(n) RETURN count(n) AS c", columnName: "c")
                }
                type ${Anchor} @node @authorization(validate: [{ where: { jwt: { roles_INCLUDES: "admin" } } }]) {
                    name: String!
                }
                type ${Tag} @node {
                    name: String!
                }
            `,
            features: {
                authorization: { key: secret },
                libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true },
            },
        });
    });

    afterEach(async () => {
        await testHelper.close();
    });

    const admin = () => testHelper.createBearerToken(secret, { roles: ["admin"] });
    const user = () => testHelper.createBearerToken(secret, { roles: ["user"] });

    function nest(depth: number, inner: string): string {
        return depth === 0 ? inner : `next: { update: { node: { ${nest(depth - 1, inner)} } } }`;
    }

    const update = (depth: number, inner: string, selection = `name`) => /* GraphQL */ `
        mutation {
            ${Link.operations.update}(where: { name: { eq: "L0" } }, update: { ${nest(depth, inner)} }) {
                ${Link.plural} { ${selection} }
            }
        }
    `;

    async function seedChain(length: number) {
        await testHelper.executeCypher(
            `
            UNWIND range(0, $length - 1) AS i
            CREATE (l:${Link} {name: "L" + i})
            CREATE (l)-[:ANCHORED]->(:${Anchor} {name: "A" + i})
            CREATE (l)-[:TAGGED]->(:${Tag} {name: "T" + i})
            CREATE (:${Anchor} {name: "A" + i + "b"})
            WITH collect(l) AS links
            UNWIND range(0, size(links) - 2) AS i
            WITH links[i] AS a, links[i + 1] AS b
            CREATE (a)-[:NEXT]->(b)
            `,
            { length }
        );
    }

    async function anchorsOf(name: string): Promise<string[]> {
        const rows = await testHelper.executeCypher(
            `MATCH (:${Link} {name: $name})-[:ANCHORED]->(a) RETURN collect(a.name) AS c`,
            { name }
        );
        return rows.records[0]?.get("c");
    }

    describe.each([0, 2, 4])("depth %i", (depth) => {
        const replace = `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "A${depth}b" } } } } }`;

        test("a caller without the role is refused and nothing changes", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQLWithToken(update(depth, replace), user());
            expect(result.errors?.[0]?.message).toContain("Forbidden");
            expect(await anchorsOf(`L${depth}`)).toEqual([`A${depth}`]);
        });

        test("an authorised caller that breaks the rule is rejected by the guard", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQLWithToken(
                update(depth, `anchor: { disconnect: {} }`),
                admin()
            );
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await anchorsOf(`L${depth}`)).toEqual([`A${depth}`]);
        });

        test("an authorised caller replacing the anchor succeeds", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQLWithToken(update(depth, replace), admin());
            expect(result.errors).toBeUndefined();
            expect(await anchorsOf(`L${depth}`)).toEqual([`A${depth}b`]);
        });
    });

    test("the response can select nested fields, an aggregation, a sort and a @cypher field after a guarded write", async () => {
        await seedChain(4);
        const selection = `
            name
            reachable
            next { name next { name tagsConnection { totalCount } } }
            tagsConnection(sort: [{ node: { name: ASC } }]) { totalCount aggregate { count { nodes } } }
        `;
        const result = await testHelper.executeGraphQLWithToken(
            update(3, `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "A3b" } } } } }`, selection),
            admin()
        );
        expect(result.errors).toBeUndefined();
        const links = (result.data as any)[Link.operations.update][Link.plural];
        expect(links).toHaveLength(1);
        expect(links[0].reachable).toBe(3);
        expect(links[0].tagsConnection.totalCount).toBe(1);
        expect(links[0].tagsConnection.aggregate.count.nodes).toBe(1);
        expect(links[0].next.next.tagsConnection.totalCount).toBe(1);
    });

    test("a rejected write returns an error instead of data, whatever the response selects", async () => {
        await seedChain(4);
        const result = await testHelper.executeGraphQLWithToken(
            update(3, `anchor: { disconnect: {} }`, `name reachable next { name }`),
            admin()
        );
        expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
        expect(await anchorsOf("L3")).toEqual(["A3"]);
    });
});
