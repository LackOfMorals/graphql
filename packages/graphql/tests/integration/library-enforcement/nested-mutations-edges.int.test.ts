/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * Where does the relationship guard stop holding? Shapes beyond "one operation at depth N" (see nested-mutations.int.test.ts):
 * very deep nesting, batched creates, several operations on one field, operations nested inside connect/disconnect,
 * targets shared between nodes, and writers that lock nodes in opposite orders.
 *
 * Each test states the behaviour we want. A failing test is a gap, not a mistake in the test.
 */
describe("nested mutations: edges of the guard", () => {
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

    const A = (n: string) => `{ where: { node: { name: { eq: "${n}" } } } }`;

    function nest(depth: number, inner: string): string {
        return depth === 0 ? inner : `next: { update: { node: { ${nest(depth - 1, inner)} } } }`;
    }

    async function count(cypher: string, params: Record<string, unknown> = {}): Promise<number> {
        const rows = await testHelper.executeCypher(cypher, params);
        return rows.records[0]?.get("c").toNumber();
    }

    const edgesFrom = (name: string, type: string) =>
        count(`MATCH (:${Link} {name: $name})-[r:${type}]->() RETURN count(r) AS c`, { name });

    /** Link `name` with its own anchor `A<name>`, tag `T<name>`, and optionally a next */
    async function link(name: string, next?: string) {
        await testHelper.executeCypher(
            `CREATE (l:${Link} {name: $name})-[:ANCHORED]->(:${Anchor} {name: "A" + $name})
             CREATE (l)-[:TAGGED]->(:${Tag} {name: "T" + $name})`,
            { name }
        );
        if (next) {
            await testHelper.executeCypher(
                `MATCH (a:${Link} {name: $name}), (b:${Link} {name: $next}) CREATE (a)-[:NEXT]->(b)`,
                { name, next }
            );
        }
    }

    const update = (where: string, inner: string) => /* GraphQL */ `
        mutation {
            ${Link.operations.update}(where: { name: { eq: "${where}" } }, update: { ${inner} }) {
                ${Link.plural} { name }
            }
        }
    `;

    describe("very deep nesting", () => {
        // Neo4j 2026.09 plans nested subqueries exponentially (depth 18 takes seconds, depth 20 minutes); 2026.11 does not
        // (depth 100 plans in under a second). Run these on 2026.11 or later.
        test.each([12, 20, 40])("depth %i: a second edge is still rejected", async (depth) => {
            await testHelper.executeCypher(
                `UNWIND range(0, $d + 1) AS i CREATE (:${Link} {name: "L" + i}) WITH 1 AS x CREATE (:${Link} {name: "X"})`,
                { d: depth }
            );
            await testHelper.executeCypher(
                `UNWIND range(0, $d) AS i MATCH (a:${Link} {name: "L" + i}), (b:${Link} {name: "L" + (i + 1)}) CREATE (a)-[:NEXT]->(b)`,
                { d: depth }
            );
            const result = await testHelper.executeGraphQL(update("L0", nest(depth, `next: { connect: ${A("X")} }`)));
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesFrom(`L${depth}`, "NEXT")).toBe(1);
        });
    });

    describe("several operations on one field in one input", () => {
        test("create and connect on the same optional to-one field of a new node: rejected, nothing written", async () => {
            await link("S");
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [{
                        name: "N",
                        anchor: { connect: ${A("AS")} },
                        tags: { connect: [${A("TS")}] },
                        next: { connect: ${A("X")}, create: { node: { name: "M", anchor: { connect: ${A("AS")} }, tags: { connect: [${A("TS")}] } } } }
                    }]) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await count(`MATCH (n:${Link} {name: "N"}) RETURN count(n) AS c`)).toBe(0);
        });

        test("create and connect on the same to-one field under an update: rejected", async () => {
            await link("L0");
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
            const result = await testHelper.executeGraphQL(
                update(
                    "L0",
                    `next: { connect: ${A("X")}, create: { node: { name: "M", anchor: { connect: ${A("AL0")} }, tags: { connect: [${A("TL0")}] } } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesFrom("L0", "NEXT")).toBe(0);
        });
    });

    describe("batched create (several inputs in one mutation)", () => {
        const input = (name: string, extra = "") =>
            `{ name: "${name}", anchor: { connect: ${A("AS")} }, tags: { connect: [${A("TS")}] }, ${extra} }`;

        beforeEach(async () => {
            await link("S");
            await testHelper.executeCypher(`CREATE (:${Link} {name: "X"})`);
        });

        test("two inputs, one missing its required anchor: rejected, nothing written", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [
                        ${input("B1")},
                        { name: "B2", tags: { connect: [${A("TS")}] } }
                    ]) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "B" RETURN count(n) AS c`)).toBe(0);
        });

        test("two inputs with a nested create two levels deep, the deepest missing its anchor: rejected", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [
                        ${input("B1", `next: { create: { node: { name: "B1n", tags: { connect: [${A("TS")}] } } } }`)},
                        ${input("B2")}
                    ]) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "B" RETURN count(n) AS c`)).toBe(0);
        });

        test("two inputs with a nested create two levels deep, all complete: succeeds", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [
                        ${input("B1", `next: { create: { node: { name: "B1n", anchor: { connect: ${A("AS")} }, tags: { connect: [${A("TS")}] } } } }`)},
                        ${input("B2")}
                    ]) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors).toBeUndefined();
            expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "B" RETURN count(n) AS c`)).toBe(3);
        });

        test("two inputs, one with create and connect on the same to-one field: rejected", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.create}(input: [
                        ${input("B1", `next: { connect: ${A("X")}, create: { node: { name: "B1n", anchor: { connect: ${A("AS")} }, tags: { connect: [${A("TS")}] } } } }`)},
                        ${input("B2")}
                    ]) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await count(`MATCH (n:${Link}) WHERE n.name STARTS WITH "B" RETURN count(n) AS c`)).toBe(0);
        });
    });

    describe("operations nested inside connect and disconnect", () => {
        test("connect whose nested connect gives the connected node a second next: rejected", async () => {
            await link("L0");
            await link("Y");
            await link("X", "Y"); // X already has a next
            await link("Z");
            const result = await testHelper.executeGraphQL(
                update(
                    "L0",
                    `next: { connect: { where: { node: { name: { eq: "X" } } }, connect: { next: { where: { node: { name: { eq: "Z" } } } } } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesFrom("X", "NEXT")).toBe(1);
            expect(await edgesFrom("L0", "NEXT")).toBe(0);
        });

        test("disconnect whose nested disconnect removes the disconnected node's only anchor: rejected", async () => {
            await link("X");
            await link("L0", "X");
            const result = await testHelper.executeGraphQL(
                update(
                    "L0",
                    `next: { disconnect: { where: { node: { name: { eq: "X" } } }, disconnect: { anchor: { where: { node: { name: { eq: "AX" } } } } } } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edgesFrom("X", "ANCHORED")).toBe(1);
            expect(await edgesFrom("L0", "NEXT")).toBe(1);
        });
    });

    describe("a nested disconnect inside a disconnect", () => {
        const nested = (tag: string) =>
            update(
                "L0",
                `next: { disconnect: { where: { node: { name: { eq: "X" } } }, disconnect: { tags: [{ where: { node: { name: { eq: "${tag}" } } } }] } } }`
            );

        test("valid: the disconnected node keeps one of its two tags", async () => {
            await link("X");
            await link("L0", "X");
            await testHelper.executeCypher(
                `MATCH (x:${Link} {name: "X"}) CREATE (x)-[:TAGGED]->(:${Tag} {name: "extra"})`
            );
            const result = await testHelper.executeGraphQL(nested("extra"));
            expect(result.errors).toBeUndefined();
            expect(await edgesFrom("L0", "NEXT")).toBe(0);
            expect(await edgesFrom("X", "TAGGED")).toBe(1);
        });

        // The source node comes from the outer disconnect's OPTIONAL MATCH and is null here; the lock must skip it.
        test("the outer filter matches nothing: nothing to do, as without the guard", async () => {
            await link("X");
            await link("L0"); // L0 has no next, so there is nothing to disconnect
            const result = await testHelper.executeGraphQL(nested("TX"));
            expect(result.errors).toBeUndefined();
            expect(await edgesFrom("X", "TAGGED")).toBe(1);
        });
    });

    describe("targets shared between nodes", () => {
        test.each([0, 1, 3])(
            "depth %i: deleting an anchor that another Link outside the mutation also needs is rejected",
            async (depth) => {
                // L0 -> ... -> L<depth>; the Link at depth shares its anchor with a bystander
                for (let i = depth; i >= 0; i--) {
                    await link(`L${i}`, i < depth ? `L${i + 1}` : undefined);
                }
                await testHelper.executeCypher(
                    `MATCH (a:${Anchor} {name: "AL${depth}"}) CREATE (:${Link} {name: "By"})-[:ANCHORED]->(a)
                     WITH 1 AS x MATCH (l:${Link} {name: "By"}) CREATE (l)-[:TAGGED]->(:${Tag} {name: "TBy"})`
                );
                const result = await testHelper.executeGraphQL(update("L0", nest(depth, `anchor: { delete: {} }`)));
                expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
                expect(await count(`MATCH (a:${Anchor} {name: "AL${depth}"}) RETURN count(a) AS c`)).toBe(1);
            }
        );

        test("one mutation updating several roots at once: each root is guarded", async () => {
            await link("T1");
            await link("R1", "T1");
            await link("R2");
            await link("X");
            // R1 already has a next, R2 does not: connecting X to both must fail as a whole
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Link.operations.update}(
                        where: { name: { startsWith: "R" } }
                        update: { next: { connect: ${A("X")} } }
                    ) { ${Link.plural} { name } }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edgesFrom("R1", "NEXT")).toBe(1);
            expect(await edgesFrom("R2", "NEXT")).toBe(0);
        });
    });

    describe("replacing a required list entry in one mutation", () => {
        test.each([0, 2, 4])("depth %i: disconnect the only tag and connect another succeeds", async (depth) => {
            await link("L0");
            for (let i = 1; i <= depth; i++) {
                await link(`L${i}`);
                await testHelper.executeCypher(
                    `MATCH (a:${Link} {name: $a}), (b:${Link} {name: $b}) CREATE (a)-[:NEXT]->(b)`,
                    { a: `L${i - 1}`, b: `L${i}` }
                );
            }
            await testHelper.executeCypher(`CREATE (:${Tag} {name: "new"})`);
            const result = await testHelper.executeGraphQL(
                update("L0", nest(depth, `tags: [{ disconnect: [${A(`TL${depth}`)}], connect: [${A("new")}] }]`))
            );
            expect(result.errors).toBeUndefined();
            const rows = await testHelper.executeCypher(
                `MATCH (:${Link} {name: "L${depth}"})-[:TAGGED]->(t) RETURN collect(t.name) AS c`
            );
            expect(rows.records[0]?.get("c")).toEqual(["new"]);
        });
    });

    describe("writers that lock nodes in opposite orders", () => {
        test("a ring of two Links updated from both ends: deadlocks are retried, the rules hold", async () => {
            await link("P");
            await link("Q");
            await testHelper.executeCypher(
                `MATCH (p:${Link} {name: "P"}), (q:${Link} {name: "Q"}) CREATE (p)-[:NEXT]->(q), (q)-[:NEXT]->(p)
                 WITH 1 AS x UNWIND range(1, 12) AS i CREATE (:${Anchor} {name: "R" + i})`
            );
            const replaceBoth = (root: string, i: number) =>
                update(
                    root,
                    `anchor: { disconnect: {}, connect: ${A(`R${i}`)} }, next: { update: { node: { anchor: { disconnect: {}, connect: ${A(`R${i}`)} } } } }`
                );
            const results = await Promise.all(
                Array.from({ length: 12 }, (_, i) =>
                    testHelper.executeGraphQL(replaceBoth(i % 2 === 0 ? "P" : "Q", i + 1))
                )
            );
            expect(results.flatMap((r) => r.errors ?? []).map((e) => e.message)).toEqual([]);
            expect(await edgesFrom("P", "ANCHORED")).toBe(1);
            expect(await edgesFrom("Q", "ANCHORED")).toBe(1);
        });
    });
});
