/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * How deep does the library-side relationship guard hold?
 *
 * `Link` points at the next `Link` (optional to-one), has exactly one `Anchor` (required to-one) and at least one `Tag`
 * (required list). Because it refers to itself, one schema gives a mutation of any depth: depth N means the guarded
 * write is applied to the Link reached by N nested `update`s from the Link the mutation starts at.
 *
 * Every rejection is checked twice: the error, and that nothing was written.
 *
 * Requires APOC Core (`apoc.lock.nodes`, `apoc.util.validate`).
 */

const DEPTHS = [0, 1, 2, 3, 4, 6, 8];

describe("nested mutations: relationship guard by depth", () => {
    const testHelper = new TestHelper();
    let Link: UniqueType;
    let Anchor: UniqueType;
    let Tag: UniqueType;

    beforeEach(async () => {
        Link = testHelper.createUniqueType("Link");
        Anchor = testHelper.createUniqueType("Anchor");
        Tag = testHelper.createUniqueType("Tag");

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Link} @node {
                    name: String!
                    next: ${Link} @relationship(type: "NEXT", direction: OUT)
                    anchor: ${Anchor} @relationship(type: "ANCHORED", direction: OUT, required: true)
                    tags: [${Tag}!]! @relationship(type: "TAGGED", direction: OUT, required: true)
                }
                type ${Anchor} @node {
                    name: String!
                }
                type ${Tag} @node {
                    name: String!
                }
            `,
            features: {
                libraryEnforcement: { relationshipCardinality: true, toOneRelationshipMutations: true },
            },
        });
    });

    afterEach(async () => {
        await testHelper.close();
    });

    /** `inner`, wrapped in `depth` nested `next: { update: { node: ... } }` */
    function nest(depth: number, inner: string): string {
        return depth === 0 ? inner : `next: { update: { node: { ${nest(depth - 1, inner)} } } }`;
    }

    function updateAtDepth(depth: number, inner: string): string {
        return /* GraphQL */ `
            mutation {
                ${Link.operations.update}(where: { name: { eq: "L0" } }, update: { ${nest(depth, inner)} }) {
                    ${Link.plural} { name }
                }
            }
        `;
    }

    /**
     * L0 -> L1 -> ... -> L<length-1>. Each has its own anchor `A<i>` and tag `T<i>`; every anchor is also available as a
     * spare `A<i>b`, and `S` is a spare Link nothing points at.
     */
    async function seedChain(length: number, { tail = true } = {}) {
        await testHelper.executeCypher(
            `
            UNWIND range(0, $length - 1) AS i
            CREATE (l:${Link} {name: "L" + i})
            CREATE (l)-[:ANCHORED]->(:${Anchor} {name: "A" + i})
            CREATE (l)-[:TAGGED]->(:${Tag} {name: "T" + i})
            CREATE (:${Anchor} {name: "A" + i + "b"})
            WITH collect(l) AS links
            UNWIND range(0, size(links) - 2) AS i
            WITH links, i
            WHERE $tail OR i < size(links) - 2
            WITH links[i] AS a, links[i + 1] AS b
            CREATE (a)-[:NEXT]->(b)
            `,
            { length, tail }
        );
        await testHelper.executeCypher(`CREATE (:${Link} {name: "S"})-[:ANCHORED]->(:${Anchor} {name: "SA"})`);
        await testHelper.executeCypher(`MATCH (l:${Link} {name: "S"}) CREATE (l)-[:TAGGED]->(:${Tag} {name: "ST"})`);
    }

    async function count(cypher: string): Promise<number> {
        const rows = await testHelper.executeCypher(cypher);
        return rows.records[0]?.get("c").toNumber();
    }

    const edgesFrom = (name: string, type: string) =>
        count(`MATCH (:${Link} {name: $n})-[r:${type}]->() RETURN count(r) AS c`.replace("$n", `"${name}"`));

    describe.each(DEPTHS)("depth %i", (depth) => {
        const at = `L${depth}`;

        test("connect a second edge to an optional to-one field is rejected", async () => {
            // the node at this depth already has a next
            await seedChain(depth + 2);
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `next: { connect: { where: { node: { name: { eq: "X" } } } } }`)
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesFrom(at, "NEXT")).toBe(1);
        });

        test("connect to an optional to-one field with no edge succeeds", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `next: { connect: { where: { node: { name: { eq: "X" } } } } }`)
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesFrom(at, "NEXT")).toBe(1);
        });

        test("nested create onto an optional to-one field that has an edge is rejected and writes nothing", async () => {
            await seedChain(depth + 2);
            const before = await count(`MATCH (n:${Link}) RETURN count(n) AS c`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `next: { create: { node: { name: "new", anchor: { connect: { where: { node: { name: { eq: "A0b" } } } } }, tags: { connect: [{ where: { node: { name: { eq: "T0" } } } }] } } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await count(`MATCH (n:${Link}) RETURN count(n) AS c`)).toBe(before);
        });

        test("disconnecting the only anchor (required to-one) is rejected and writes nothing", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(updateAtDepth(depth, `anchor: { disconnect: {} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edgesFrom(at, "ANCHORED")).toBe(1);
        });

        test("replacing the anchor (disconnect and connect in one mutation) succeeds", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "A${depth}b" } } } } }`
                )
            );
            expect(result.errors).toBeUndefined();
            const rows = await testHelper.executeCypher(
                `MATCH (:${Link} {name: "${at}"})-[:ANCHORED]->(a) RETURN collect(a.name) AS c`
            );
            expect(rows.records[0]?.get("c")).toEqual([`A${depth}b`]);
        });

        test("connecting a second anchor is rejected", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `anchor: { connect: { where: { node: { name: { eq: "A${depth}b" } } } } }`)
            );
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edgesFrom(at, "ANCHORED")).toBe(1);
        });

        test("deleting the only anchor via nested delete is rejected and the anchor remains", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(updateAtDepth(depth, `anchor: { delete: {} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (a:${Anchor} {name: "A${depth}"}) RETURN count(a) AS c`)).toBe(1);
        });

        test("disconnecting the last tag (required list) is rejected, one of two is accepted", async () => {
            await seedChain(depth + 1);
            const rejected = await testHelper.executeGraphQL(
                updateAtDepth(depth, `tags: [{ disconnect: [{ where: { node: { name: { eq: "T${depth}" } } } }] }]`)
            );
            expect(rejected.errors?.[0]?.message).toContain("must have at least one relationship");
            expect(await edgesFrom(at, "TAGGED")).toBe(1);

            await testHelper.executeCypher(
                `MATCH (l:${Link} {name: "${at}"}) CREATE (l)-[:TAGGED]->(:${Tag} {name: "extra"})`
            );
            const accepted = await testHelper.executeGraphQL(
                updateAtDepth(depth, `tags: [{ disconnect: [{ where: { node: { name: { eq: "T${depth}" } } } }] }]`)
            );
            expect(accepted.errors).toBeUndefined();
            expect(await edgesFrom(at, "TAGGED")).toBe(1);
        });

        test("deleting the last tag via nested delete is rejected and the tag remains", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `tags: [{ delete: [{ where: { node: { name: { eq: "T${depth}" } } } }] }]`)
            );
            expect(result.errors?.[0]?.message).toContain("must have at least one relationship");
            expect(await count(`MATCH (t:${Tag} {name: "T${depth}"}) RETURN count(t) AS c`)).toBe(1);
        });
    });

    describe.each([1, 2, 3, 4, 6])("create chain of depth %i", (depth) => {
        /** createLinks with `depth` nested creates; `skipAnchorAt` leaves that level without its required anchor */
        function createChain(skipAnchorAt?: number): string {
            const level = (i: number): string => {
                const anchor =
                    i === skipAnchorAt ? "" : `anchor: { connect: { where: { node: { name: { eq: "A0b" } } } } }`;
                const next = i < depth ? `next: { create: { node: { ${level(i + 1)} } } }` : "";
                return `name: "C${i}", ${anchor}, tags: { connect: [{ where: { node: { name: { eq: "T0" } } } }] }, ${next}`;
            };
            return /* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [{ ${level(0)} }]) {
                        ${Link.plural} { name }
                    }
                }
            `;
        }

        beforeEach(async () => {
            await seedChain(1);
        });

        test("every level has its required relationships: succeeds", async () => {
            const result = await testHelper.executeGraphQL(createChain());
            expect(result.errors).toBeUndefined();
            expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "C" RETURN count(n) AS c`)).toBe(depth + 1);
        });

        test.each(Array.from({ length: depth + 1 }, (_, i) => i))(
            "level %i missing its required anchor: rejected and nothing is written",
            async (skip) => {
                const result = await testHelper.executeGraphQL(createChain(skip));
                expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
                expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "C" RETURN count(n) AS c`)).toBe(0);
            }
        );
    });

    describe.each([1, 2, 3, 4, 6])("delete chain of depth %i", (depth) => {
        /** deleteLinks L0 with nested deletes down the `next` chain, and at the bottom the anchor of the last link */
        function deleteChain(): string {
            const level = (i: number): string =>
                i === depth
                    ? `anchor: { where: { node: { name: { eq: "A${depth}" } } } }`
                    : `next: { where: { node: { name: { eq: "L${i + 1}" } } }, delete: { ${level(i + 1)} } }`;
            return /* GraphQL */ `
                mutation {
                    ${Link.operations.delete}(where: { name: { eq: "L0" } }, delete: { ${level(0)} }) {
                        nodesDeleted
                    }
                }
            `;
        }

        test("deleting a node together with the anchor it requires succeeds only because the owner goes too", async () => {
            await seedChain(depth + 1, { tail: true });
            const result = await testHelper.executeGraphQL(deleteChain());
            expect(result.errors).toBeUndefined();
            expect(await count(`MATCH (a:${Anchor} {name: "A${depth}"}) RETURN count(a) AS c`)).toBe(0);
        });
    });

    describe.each([1, 2, 3, 4, 6])("concurrent writers at depth %i", (depth) => {
        const WRITERS = 16;

        test("concurrent connects to the optional to-one field of the Link at that depth leave one edge", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`UNWIND range(1, $n) AS i CREATE (:${Link} {name: "X" + i})`, {
                n: WRITERS,
            });
            const results = await Promise.all(
                Array.from({ length: WRITERS }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateAtDepth(depth, `next: { connect: { where: { node: { name: { eq: "X${i + 1}" } } } } }`)
                    )
                )
            );
            expect(results.filter((r) => !r.errors)).toHaveLength(1);
            expect(await edgesFrom(`L${depth}`, "NEXT")).toBe(1);
        });

        test("concurrent anchor replacements all succeed and leave one anchor", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`UNWIND range(1, $n) AS i CREATE (:${Anchor} {name: "R" + i})`, {
                n: WRITERS,
            });
            const results = await Promise.all(
                Array.from({ length: WRITERS }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateAtDepth(
                            depth,
                            `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "R${i + 1}" } } } } }`
                        )
                    )
                )
            );
            expect(results.flatMap((r) => r.errors ?? [])).toEqual([]);
            expect(await edgesFrom(`L${depth}`, "ANCHORED")).toBe(1);
        });

        test("concurrent removals of the tags of the Link at that depth never leave it with none", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(
                `MATCH (l:${Link} {name: "L${depth}"}) UNWIND range(1, 5) AS i CREATE (l)-[:TAGGED]->(:${Tag} {name: "E" + i})`
            );
            const names = ["T" + depth, "E1", "E2", "E3", "E4", "E5"];
            await Promise.all(
                names.map((n) =>
                    testHelper.executeGraphQL(
                        updateAtDepth(depth, `tags: [{ disconnect: [{ where: { node: { name: { eq: "${n}" } } } }] }]`)
                    )
                )
            );
            expect(await edgesFrom(`L${depth}`, "TAGGED")).toBeGreaterThanOrEqual(1);
        });
    });

    test("writers reaching the same Link at different depths are serialised by the same lock", async () => {
        await seedChain(5);
        await testHelper.executeCypher(`UNWIND range(1, 12) AS i CREATE (:${Link} {name: "X" + i})`);
        // L3 is reached at depth 3 from L0, but also directly: here L2 -> L3 is skipped by starting at L3 itself
        const viaPath = (i: number) =>
            testHelper.executeGraphQL(
                updateAtDepth(3, `next: { disconnect: {}, connect: { where: { node: { name: { eq: "X${i}" } } } } }`)
            );
        const direct = (i: number) =>
            testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.update}(
                        where: { name: { eq: "L3" } }
                        update: { next: { disconnect: {}, connect: { where: { node: { name: { eq: "X${i}" } } } } } }
                    ) { ${Link.plural} { name } }
                }
            `);
        const results = await Promise.all(
            Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? viaPath(i + 1) : direct(i + 1)))
        );
        expect(results.flatMap((r) => r.errors ?? [])).toEqual([]);
        expect(await edgesFrom("L3", "NEXT")).toBe(1);
    });
});

describe("nested mutations: the same races with the guard off must break (proves the tests can fail)", () => {
    const testHelper = new TestHelper();
    let Link: UniqueType;

    beforeEach(async () => {
        Link = testHelper.createUniqueType("Link");
        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Link} @node {
                    name: String!
                    next: ${Link} @relationship(type: "NEXT", direction: OUT)
                }
            `,
            features: { libraryEnforcement: { relationshipCardinality: false, toOneRelationshipMutations: true } },
        });
    });

    afterEach(async () => {
        await testHelper.close();
    });

    test.each([0, 2, 4])("depth %i: concurrent connects leave more than one edge", async (depth) => {
        await testHelper.executeCypher(
            `UNWIND range(0, $d) AS i CREATE (:${Link} {name: "L" + i}) WITH 1 AS x UNWIND range(1, 16) AS j CREATE (:${Link} {name: "X" + j})`,
            { d: depth }
        );
        await testHelper.executeCypher(
            `MATCH (a:${Link}), (b:${Link}) WHERE a.name STARTS WITH "L" AND b.name STARTS WITH "L" AND toInteger(substring(b.name, 1)) = toInteger(substring(a.name, 1)) + 1 CREATE (a)-[:NEXT]->(b)`
        );
        // the tail has no next yet: remove the one the chain gave it, if any
        const nest = (d: number, inner: string): string =>
            d === 0 ? inner : `next: { update: { node: { ${nest(d - 1, inner)} } } }`;
        await Promise.all(
            Array.from({ length: 16 }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation {
                        ${Link.operations.update}(
                            where: { name: { eq: "L0" } }
                            update: { ${nest(depth, `next: { connect: { where: { node: { name: { eq: "X${i + 1}" } } } } }`)} }
                        ) { ${Link.plural} { name } }
                    }
                `)
            )
        );
        const rows = await testHelper.executeCypher(
            `MATCH (:${Link} {name: "L${depth}"})-[r:NEXT]->() RETURN count(r) AS c`
        );
        expect(rows.records[0]?.get("c").toNumber()).toBeGreaterThan(1);
    });
});
