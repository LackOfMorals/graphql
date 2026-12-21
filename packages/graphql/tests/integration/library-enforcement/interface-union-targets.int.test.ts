/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * Relationships whose target is an interface or a union. The edge count of a field spans every implementing type or
 * union member, so a rule on `favourite: Content` must hold across Movie and Series together.
 *
 * Requires APOC Core.
 */
describe("relationship guard: interface and union targets", () => {
    const testHelper = new TestHelper();
    let Content: UniqueType;
    let Movie: UniqueType;
    let Series: UniqueType;
    let Subject: UniqueType;
    let Person: UniqueType;

    beforeEach(async () => {
        Content = testHelper.createUniqueType("Content");
        Movie = testHelper.createUniqueType("Movie");
        Series = testHelper.createUniqueType("Series");
        Subject = testHelper.createUniqueType("Subject");
        Person = testHelper.createUniqueType("Person");

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                interface ${Content} {
                    title: String!
                }
                type ${Movie} implements ${Content} @node {
                    title: String!
                }
                type ${Series} implements ${Content} @node {
                    title: String!
                }
                union ${Subject} = ${Movie} | ${Series}
                type ${Person} @node {
                    name: String!
                    favourite: ${Content} @relationship(type: "FAVOURITE", direction: OUT, required: true)
                    pinned: ${Subject} @relationship(type: "PINNED", direction: OUT)
                    featured: ${Subject} @relationship(type: "FEATURED", direction: OUT, required: true)
                    watched: [${Content}!]! @relationship(type: "WATCHED", direction: OUT, required: true)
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

    async function count(cypher: string, params: Record<string, unknown> = {}): Promise<number> {
        const rows = await testHelper.executeCypher(cypher, params);
        return rows.records[0]?.get("c").toNumber();
    }

    const edges = (type: string) => count(`MATCH (:${Person} {name: "p"})-[r:${type}]->() RETURN count(r) AS c`);

    const where = (title: string) => `{ where: { node: { title: { eq: "${title}" } } } }`;

    const updateP = (inner: string) => /* GraphQL */ `
        mutation {
            ${Person.operations.update}(where: { name: { eq: "p" } }, update: { ${inner} }) {
                ${Person.plural} { name }
            }
        }
    `;

    /** p, with a favourite movie `fm`, one watched movie `wm`, plus spares of both types */
    async function seed({ favourite = true, watched = 1 } = {}) {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"})
             CREATE (:${Movie} {title: "m1"}), (:${Movie} {title: "m2"}), (:${Series} {title: "s1"}), (:${Series} {title: "s2"})`
        );
        if (favourite) {
            await testHelper.executeCypher(
                `MATCH (p:${Person} {name: "p"}) CREATE (p)-[:FAVOURITE]->(:${Movie} {title: "fm"})`
            );
        }
        for (let i = 0; i < watched; i++) {
            await testHelper.executeCypher(
                `MATCH (p:${Person} {name: "p"}) CREATE (p)-[:WATCHED]->(:${i % 2 === 0 ? Movie : Series} {title: "w${i}"})`
            );
        }
    }

    describe("interface-typed required to-one", () => {
        test("connecting a second favourite of the other implementing type is rejected", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(updateP(`favourite: { connect: ${where("s1")} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edges("FAVOURITE")).toBe(1);
        });

        test("disconnecting the only favourite is rejected", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(updateP(`favourite: { disconnect: ${where("fm")} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await edges("FAVOURITE")).toBe(1);
        });

        test("replacing the favourite with one of the other implementing type succeeds", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(
                updateP(`favourite: { disconnect: {}, connect: ${where("s1")} }`)
            );
            expect(result.errors).toBeUndefined();
            const rows = await testHelper.executeCypher(
                `MATCH (:${Person} {name: "p"})-[:FAVOURITE]->(f) RETURN collect(f.title) AS c`
            );
            expect(rows.records[0]?.get("c")).toEqual(["s1"]);
        });

        test("creating a person without a favourite is rejected and writes nothing", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Person.operations.create}(input: [{ name: "q", watched: { connect: [${where("w0")}] } }]) {
                        ${Person.plural} { name }
                    }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (n:${Person}) RETURN count(n) AS c`)).toBe(0);
        });

        test("deleting the only node a required interface-typed field points at is rejected", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Movie.operations.delete}(where: { title: { eq: "fm" } }) { nodesDeleted }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (m:${Movie} {title: "fm"}) RETURN count(m) AS c`)).toBe(1);
        });
    });

    describe("interface-typed required list", () => {
        test("disconnecting the last watched item is rejected, one of two (across types) is accepted", async () => {
            await seed({ watched: 1 });
            const rejected = await testHelper.executeGraphQL(updateP(`watched: [{ disconnect: [${where("w0")}] }]`));
            expect(rejected.errors?.[0]?.message).toContain("must have at least one relationship");
            expect(await edges("WATCHED")).toBe(1);

            await testHelper.executeCypher(
                `MATCH (p:${Person} {name: "p"}) CREATE (p)-[:WATCHED]->(:${Series} {title: "extra"})`
            );
            const accepted = await testHelper.executeGraphQL(updateP(`watched: [{ disconnect: [${where("w0")}] }]`));
            expect(accepted.errors).toBeUndefined();
            expect(await edges("WATCHED")).toBe(1);
        });

        test("deleting a node that is the only watched item is rejected", async () => {
            await seed({ watched: 1 });
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Movie.operations.delete}(where: { title: { eq: "w0" } }) { nodesDeleted }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have at least one relationship");
            expect(await count(`MATCH (m:${Movie} {title: "w0"}) RETURN count(m) AS c`)).toBe(1);
        });
    });

    describe("union-typed optional to-one", () => {
        const pin = (member: UniqueType, title: string) => `pinned: { ${member.name}: { connect: ${where(title)} } }`;

        test("connecting a movie and then a series is rejected", async () => {
            await seed();
            expect((await testHelper.executeGraphQL(updateP(pin(Movie, "m1")))).errors).toBeUndefined();
            const result = await testHelper.executeGraphQL(updateP(pin(Series, "s1")));
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edges("PINNED")).toBe(1);
        });

        test("connecting a movie and a series in one mutation is rejected and writes nothing", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(
                updateP(
                    `pinned: { ${Movie.name}: { connect: ${where("m1")} }, ${Series.name}: { connect: ${where("s1")} } }`
                )
            );
            expect(result.errors?.[0]?.message).toContain("can only have one relationship");
            expect(await edges("PINNED")).toBe(0);
        });

        test("replacing a pinned movie with a series in one mutation succeeds", async () => {
            await seed();
            await testHelper.executeCypher(
                `MATCH (p:${Person} {name: "p"}), (m:${Movie} {title: "m1"}) CREATE (p)-[:PINNED]->(m)`
            );
            const result = await testHelper.executeGraphQL(
                updateP(
                    `pinned: { ${Movie.name}: { disconnect: ${where("m1")} }, ${Series.name}: { connect: ${where("s1")} } }`
                )
            );
            expect(result.errors).toBeUndefined();
            expect(await edges("PINNED")).toBe(1);
        });
    });

    describe("union-typed required to-one", () => {
        beforeEach(async () => {
            await seed();
            await testHelper.executeCypher(
                `MATCH (p:${Person} {name: "p"}) CREATE (p)-[:FEATURED]->(:${Series} {title: "fs"})`
            );
        });

        test("deleting the only member the field points at is rejected and nothing is deleted", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Series.operations.delete}(where: { title: { eq: "fs" } }) { nodesDeleted }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (s:${Series} {title: "fs"}) RETURN count(s) AS c`)).toBe(1);
        });

        test("deleting a member that another required field does not need is allowed", async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Series.operations.delete}(where: { title: { eq: "s1" } }) { nodesDeleted }
                }
            `);
            expect(result.errors).toBeUndefined();
        });

        test("replacing with disconnect-all and a member of the other type succeeds", async () => {
            const result = await testHelper.executeGraphQL(
                updateP(`featured: { ${Series.name}: { disconnect: {} }, ${Movie.name}: { connect: ${where("m1")} } }`)
            );
            expect(result.errors).toBeUndefined();
            expect(await edges("FEATURED")).toBe(1);
        });
    });

    describe("nested operations through an interface field", () => {
        test("nested delete of the only favourite is rejected and nothing is deleted", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(updateP(`favourite: { delete: ${where("fm")} }`));
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
            expect(await count(`MATCH (m:${Movie} {title: "fm"}) RETURN count(m) AS c`)).toBe(1);
        });

        test("replacing with disconnect-all and connect in one mutation succeeds", async () => {
            await seed();
            const result = await testHelper.executeGraphQL(
                updateP(`favourite: { disconnect: {}, connect: ${where("m2")} }`)
            );
            expect(result.errors).toBeUndefined();
            expect(await edges("FAVOURITE")).toBe(1);
        });
    });

    describe("concurrency", () => {
        test("concurrent connects of movies and series to a union-typed to-one leave exactly one edge", async () => {
            await seed();
            await testHelper.executeCypher(
                `UNWIND range(1, 8) AS i CREATE (:${Movie} {title: "cm" + i}), (:${Series} {title: "cs" + i})`
            );
            const results = await Promise.all(
                Array.from({ length: 16 }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateP(
                            i % 2 === 0
                                ? `pinned: { ${Movie.name}: { connect: ${where(`cm${i / 2 + 1}`)} } }`
                                : `pinned: { ${Series.name}: { connect: ${where(`cs${(i - 1) / 2 + 1}`)} } }`
                        )
                    )
                )
            );
            expect(results.filter((r) => !r.errors)).toHaveLength(1);
            expect(await edges("PINNED")).toBe(1);
        });

        test("concurrent favourite replacements across implementing types all succeed and leave one edge", async () => {
            await seed();
            const results = await Promise.all(
                Array.from({ length: 12 }, (_, i) =>
                    testHelper.executeGraphQL(
                        updateP(`favourite: { disconnect: {}, connect: ${where(i % 2 === 0 ? "m1" : "s1")} }`)
                    )
                )
            );
            expect(results.flatMap((r) => r.errors ?? [])).toEqual([]);
            expect(await edges("FAVOURITE")).toBe(1);
        });

        test("concurrent disconnects of watched items of both types never leave the list empty", async () => {
            await seed({ watched: 4 });
            const titles = ["w0", "w1", "w2", "w3"];
            await Promise.all(
                titles.map((t) => testHelper.executeGraphQL(updateP(`watched: [{ disconnect: [${where(t)}] }]`)))
            );
            expect(await edges("WATCHED")).toBeGreaterThanOrEqual(1);
        });
    });
});
