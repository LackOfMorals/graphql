/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * Relationships with properties, at depth. The guard counts edges, so it must keep working when every connect and create
 * carries `edge` data, and it must not interfere with updates that only change edge properties.
 *
 * Requires APOC Core.
 */
describe("nested mutations: relationship properties", () => {
    const testHelper = new TestHelper();
    let Link: UniqueType;
    let Anchor: UniqueType;
    let Tag: UniqueType;
    let NextProps: UniqueType;
    let AnchorProps: UniqueType;
    let TagProps: UniqueType;

    beforeEach(async () => {
        Link = testHelper.createUniqueType("Link");
        Anchor = testHelper.createUniqueType("Anchor");
        Tag = testHelper.createUniqueType("Tag");
        NextProps = testHelper.createUniqueType("NextProps");
        AnchorProps = testHelper.createUniqueType("AnchorProps");
        TagProps = testHelper.createUniqueType("TagProps");

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Link} @node {
                    name: String!
                    next: ${Link} @relationship(type: "NEXT", direction: OUT, properties: "${NextProps}")
                    anchor: ${Anchor} @relationship(type: "ANCHORED", direction: OUT, required: true, properties: "${AnchorProps}")
                    tags: [${Tag}!]! @relationship(type: "TAGGED", direction: OUT, required: true, properties: "${TagProps}")
                }
                type ${Anchor} @node {
                    name: String!
                }
                type ${Tag} @node {
                    name: String!
                }
                type ${NextProps} @relationshipProperties {
                    since: Int!
                    note: String
                }
                type ${AnchorProps} @relationshipProperties {
                    role: String!
                }
                type ${TagProps} @relationshipProperties {
                    weight: Int!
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

    function nest(depth: number, inner: string): string {
        return depth === 0 ? inner : `next: { update: { node: { ${nest(depth - 1, inner)} } } }`;
    }

    const updateAtDepth = (depth: number, inner: string) => /* GraphQL */ `
        mutation {
            ${Link.operations.update}(where: { name: { eq: "L0" } }, update: { ${nest(depth, inner)} }) {
                ${Link.plural} { name }
            }
        }
    `;

    const A = (type: "node", field: string, value: string) => `{ where: { node: { ${field}: { eq: "${value}" } } } }`;
    const byName = (name: string) => A("node", "name", name);

    /** L0 -> L1 -> ... each with anchor A<i> (role "r<i>"), tag T<i> (weight 1), next edge since = i; spares A<i>b */
    async function seedChain(length: number) {
        await testHelper.executeCypher(
            `
            UNWIND range(0, $length - 1) AS i
            CREATE (l:${Link} {name: "L" + i})
            CREATE (l)-[:ANCHORED {role: "r" + i}]->(:${Anchor} {name: "A" + i})
            CREATE (l)-[:TAGGED {weight: 1}]->(:${Tag} {name: "T" + i})
            CREATE (:${Anchor} {name: "A" + i + "b"})
            WITH collect(l) AS links
            UNWIND range(0, size(links) - 2) AS i
            WITH links[i] AS a, links[i + 1] AS b, i
            CREATE (a)-[:NEXT {since: i}]->(b)
            `,
            { length }
        );
    }

    async function rows(cypher: string, params: Record<string, unknown> = {}) {
        const result = await testHelper.executeCypher(cypher, params);
        return result.records.map((r) => r.toObject());
    }

    const edgesOf = async (name: string, type: string) =>
        rows(
            `MATCH (:${Link} {name: $name})-[r:${type}]->(t) RETURN t.name AS target, properties(r) AS props ORDER BY t.name`,
            {
                name,
            }
        ).then((rs) =>
            rs.map((r) => ({
                target: r.target as string,
                props: Object.fromEntries(
                    Object.entries(r.props as Record<string, unknown>).map(([k, v]) => [
                        k,
                        typeof v === "object" && v !== null && "toNumber" in v
                            ? (v as { toNumber(): number }).toNumber()
                            : v,
                    ])
                ),
            }))
        );

    describe.each([0, 2, 4])("depth %i", (depth) => {
        const at = `L${depth}`;

        test("connect to an optional to-one field with edge data succeeds and stores the data", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `next: { connect: { where: { node: { name: { eq: "X" } } }, edge: { since: 7, note: "n" } } }`
                )
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesOf(at, "NEXT")).toEqual([{ target: "X", props: { since: 7, note: "n" } }]);
        });

        test("a second connect with edge data is rejected and the existing edge keeps its data", async () => {
            await seedChain(depth + 2);
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `next: { connect: { where: { node: { name: { eq: "X" } } }, edge: { since: 99 } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesOf(at, "NEXT")).toEqual([{ target: `L${depth + 1}`, props: { since: depth } }]);
        });

        test("nested create with edge data onto a field that has an edge is rejected and writes nothing", async () => {
            await seedChain(depth + 2);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `next: { create: { edge: { since: 1 }, node: { name: "new", anchor: { connect: { where: { node: { name: { eq: "A0b" } } }, edge: { role: "x" } } }, tags: { connect: [{ where: { node: { name: { eq: "T0" } } }, edge: { weight: 1 } }] } } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await rows(`MATCH (n:${Link} {name: "new"}) RETURN count(n) AS c`)).toEqual([
                expect.objectContaining({ c: expect.anything() }),
            ]);
            const created = await rows(`MATCH (n:${Link} {name: "new"}) RETURN count(n) AS c`);
            expect((created[0]?.c as { toNumber(): number }).toNumber()).toBe(0);
        });

        test("replacing the required anchor with new edge data succeeds", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "A${depth}b" } } }, edge: { role: "new" } } }`
                )
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesOf(at, "ANCHORED")).toEqual([{ target: `A${depth}b`, props: { role: "new" } }]);
        });

        test("disconnecting the only anchor is rejected and its edge data stays", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(updateAtDepth(depth, `anchor: { disconnect: {} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edgesOf(at, "ANCHORED")).toEqual([{ target: `A${depth}`, props: { role: `r${depth}` } }]);
        });

        test("updating only edge properties passes the guard and changes only those properties", async () => {
            await seedChain(depth + 2);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `next: { update: { edge: { since: { set: 99 }, note: { set: "changed" } } } }`)
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesOf(at, "NEXT")).toEqual([
                { target: `L${depth + 1}`, props: { since: 99, note: "changed" } },
            ]);
        });

        test("updating edge properties of a required to-one and of a required list passes the guard", async () => {
            await seedChain(depth + 1);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `anchor: { update: { edge: { role: { set: "boss" } } } }, tags: [{ update: { where: { node: { name: { eq: "T${depth}" } } }, edge: { weight: { set: 7 } } } }]`
                )
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesOf(at, "ANCHORED")).toEqual([{ target: `A${depth}`, props: { role: "boss" } }]);
            expect(await edgesOf(at, "TAGGED")).toEqual([{ target: `T${depth}`, props: { weight: 7 } }]);
        });

        test("replacing the only tag with another that carries edge data succeeds", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`CREATE (:${Tag} {name: "new"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(
                    depth,
                    `tags: [{ disconnect: [${byName(`T${depth}`)}], connect: [{ where: { node: { name: { eq: "new" } } }, edge: { weight: 5 } }] }]`
                )
            );
            expect(result.errors).toBeUndefined();
            expect(await edgesOf(at, "TAGGED")).toEqual([{ target: "new", props: { weight: 5 } }]);
        });

        test("disconnecting by an edge property keeps the rest, and removing the last one is rejected", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(
                `MATCH (l:${Link} {name: "${at}"}) CREATE (l)-[:TAGGED {weight: 2}]->(:${Tag} {name: "heavy"})`
            );
            const byWeight = (w: number) => `{ where: { edge: { weight: { eq: ${w} } } } }`;
            const first = await testHelper.executeGraphQL(
                updateAtDepth(depth, `tags: [{ disconnect: [${byWeight(2)}] }]`)
            );
            expect(first.errors).toBeUndefined();
            expect(await edgesOf(at, "TAGGED")).toEqual([{ target: `T${depth}`, props: { weight: 1 } }]);

            const last = await testHelper.executeGraphQL(
                updateAtDepth(depth, `tags: [{ disconnect: [${byWeight(1)}] }]`)
            );
            expect(last.errors?.[0]?.message).toContain("must have at least one relationship");
            expect(await edgesOf(at, "TAGGED")).toHaveLength(1);
        });

        test("a connect without its required edge property is refused before anything is written", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                updateAtDepth(depth, `next: { connect: { where: { node: { name: { eq: "X" } } } } }`)
            );
            expect(result.errors).toBeDefined();
            expect(await edgesOf(at, "NEXT")).toEqual([]);
        });
    });

    describe.each([1, 3])("create chain of depth %i", (depth) => {
        function createChain(skipAnchorAt?: number): string {
            const level = (i: number): string => {
                const anchor =
                    i === skipAnchorAt
                        ? ""
                        : `anchor: { connect: { where: { node: { name: { eq: "A0b" } } }, edge: { role: "c${i}" } } }`;
                const next = i < depth ? `next: { create: { edge: { since: ${i} }, node: { ${level(i + 1)} } } }` : "";
                return `name: "C${i}", ${anchor}, tags: { connect: [{ where: { node: { name: { eq: "T0" } } }, edge: { weight: ${i} } }] }, ${next}`;
            };
            return /* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [{ ${level(0)} }]) { ${Link.plural} { name } }
                }
            `;
        }

        beforeEach(async () => {
            await seedChain(1);
        });

        test("every level complete: succeeds and each edge keeps its data", async () => {
            const result = await testHelper.executeGraphQL(createChain());
            expect(result.errors).toBeUndefined();
            for (let i = 0; i <= depth; i++) {
                expect(await edgesOf(`C${i}`, "ANCHORED")).toEqual([{ target: "A0b", props: { role: `c${i}` } }]);
                expect(await edgesOf(`C${i}`, "TAGGED")).toEqual([{ target: "T0", props: { weight: i } }]);
            }
            for (let i = 0; i < depth; i++) {
                expect(await edgesOf(`C${i}`, "NEXT")).toEqual([{ target: `C${i + 1}`, props: { since: i } }]);
            }
        });

        test.each(Array.from({ length: depth + 1 }, (_, i) => i))(
            "level %i missing its required anchor: rejected and nothing is written",
            async (skip) => {
                const result = await testHelper.executeGraphQL(createChain(skip));
                expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
                const created = await rows(`MATCH (n:${Link}) WHERE n.name STARTS WITH "C" RETURN count(n) AS c`);
                expect((created[0]?.c as { toNumber(): number }).toNumber()).toBe(0);
            }
        );
    });

    describe.each([1, 3])("concurrent writers at depth %i", (depth) => {
        const WRITERS = 16;

        test("concurrent connects with different edge data leave one edge whose data is the winner's", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`UNWIND range(1, $n) AS i CREATE (:${Link} {name: "X" + i})`, {
                n: WRITERS,
            });
            const results = await Promise.all(
                Array.from({ length: WRITERS }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateAtDepth(
                            depth,
                            `next: { connect: { where: { node: { name: { eq: "X${i + 1}" } } }, edge: { since: ${i + 1} } } }`
                        )
                    )
                )
            );
            expect(results.filter((r) => !r.errors)).toHaveLength(1);
            const edges = await edgesOf(`L${depth}`, "NEXT");
            expect(edges).toHaveLength(1);
            // the target and the data come from the same writer
            expect(edges[0]?.target).toBe(`X${edges[0]?.props.since}`);
        });

        test("concurrent anchor replacements with different roles all succeed and leave one consistent edge", async () => {
            await seedChain(depth + 1);
            await testHelper.executeCypher(`UNWIND range(1, $n) AS i CREATE (:${Anchor} {name: "R" + i})`, {
                n: WRITERS,
            });
            const results = await Promise.all(
                Array.from({ length: WRITERS }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateAtDepth(
                            depth,
                            `anchor: { disconnect: {}, connect: { where: { node: { name: { eq: "R${i + 1}" } } }, edge: { role: "role${i + 1}" } } }`
                        )
                    )
                )
            );
            expect(results.flatMap((r) => r.errors ?? [])).toEqual([]);
            const edges = await edgesOf(`L${depth}`, "ANCHORED");
            expect(edges).toHaveLength(1);
            expect(edges[0]?.props.role).toBe(`role${edges[0]?.target.slice(1)}`);
        });
    });
});
