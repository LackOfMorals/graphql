/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

/**
 * Requires Neo4j 2026.11+ with APOC Core. Mirrors spike tests T3 and T9: concurrent writers against one source node.
 */
describe("library-side relationship guard (concurrency)", () => {
    const testHelper = new TestHelper();
    let Person: UniqueType;
    let Company: UniqueType;
    let Tag: UniqueType;

    const WRITERS = 20;

    beforeEach(async () => {
        Person = testHelper.createUniqueType("Person");
        Company = testHelper.createUniqueType("Company");
        Tag = testHelper.createUniqueType("Tag");

        await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Person} @node {
                    name: String!
                    employer: ${Company} @relationship(type: "WORKS_AT", direction: OUT)
                    tags: [${Tag}!]! @relationship(type: "TAGGED", direction: OUT, required: true)
                    spouse: ${Person} @relationship(type: "SPOUSE_OF", direction: OUT, required: true)
                }
                type ${Company} @node {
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

    test("concurrent connects to an optional to-one field leave exactly one edge", async () => {
        await testHelper.executeCypher(
            `CREATE (:${Person} {name: "p"}) WITH 1 AS x UNWIND range(1, $n) AS i CREATE (:${Company} {name: "c" + i})`,
            { n: WRITERS }
        );

        const results = await Promise.all(
            Array.from({ length: WRITERS }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation {
                        ${Person.operations.update}(
                            where: { name: { eq: "p" } }
                            update: { employer: { connect: { where: { node: { name: { eq: "c${i + 1}" } } } } } }
                        ) {
                            ${Person.plural} { name }
                        }
                    }
                `)
            )
        );

        const succeeded = results.filter((r) => !r.errors);
        expect(succeeded).toHaveLength(1);

        const count = await testHelper.executeCypher(`MATCH (:${Person})-[r:WORKS_AT]->() RETURN count(r) AS c`);
        expect(count.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("concurrent disconnects never leave a required list empty", async () => {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"}) WITH p UNWIND range(1, $n) AS i CREATE (p)-[:TAGGED]->(:${Tag} {name: "t" + i})`,
            { n: WRITERS }
        );

        await Promise.all(
            Array.from({ length: WRITERS }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation {
                        ${Person.operations.update}(
                            where: { name: { eq: "p" } }
                            update: { tags: [{ disconnect: [{ where: { node: { name: { eq: "t${i + 1}" } } } }] }] }
                        ) {
                            ${Person.plural} { name }
                        }
                    }
                `)
            )
        );

        const count = await testHelper.executeCypher(`MATCH (:${Person})-[r:TAGGED]->() RETURN count(r) AS c`);
        expect(count.records[0]?.get("c").toNumber()).toBeGreaterThanOrEqual(1);
    });

    test("replacing a required to-one edge (disconnect then connect) succeeds and leaves one edge", async () => {
        await testHelper.executeCypher(
            `CREATE (:${Person} {name: "p"})-[:SPOUSE_OF]->(:${Person} {name: "old"}) CREATE (:${Person} {name: "new"})`
        );

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.update}(
                    where: { name: { eq: "p" } }
                    update: {
                        spouse: {
                            disconnect: { where: { node: { name: { eq: "old" } } } }
                            connect: { where: { node: { name: { eq: "new" } } } }
                        }
                    }
                ) {
                    ${Person.plural} { name }
                }
            }
        `);
        expect(result.errors).toBeUndefined();

        const rows = await testHelper.executeCypher(
            `MATCH (:${Person} {name: "p"})-[:SPOUSE_OF]->(s) RETURN s.name AS name`
        );
        expect(rows.records.map((r) => r.get("name"))).toEqual(["new"]);
    });

    test.each([
        [
            "an existing employer",
            `CREATE (:${"PERSON"} {name: "p"})-[:WORKS_AT]->(:${"COMPANY"} {name: "old"}) CREATE (:${"COMPANY"} {name: "new"})`,
        ],
        ["no employer yet", `CREATE (:${"PERSON"} {name: "p"}) CREATE (:${"COMPANY"} {name: "new"})`],
    ])("an unfiltered disconnect with a connect replaces the edge and keeps the new one (%s)", async (_label, seed) => {
        // The new edge must survive: removals run before the connect, or the unfiltered disconnect would delete it too
        await testHelper.executeCypher(seed.replaceAll("PERSON", Person.name).replaceAll("COMPANY", Company.name));
        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.update}(
                    where: { name: { eq: "p" } }
                    update: { employer: { disconnect: {}, connect: { where: { node: { name: { eq: "new" } } } } } }
                ) {
                    ${Person.plural} { name }
                }
            }
        `);
        expect(result.errors).toBeUndefined();
        const rows = await testHelper.executeCypher(
            `MATCH (:${Person} {name: "p"})-[:WORKS_AT]->(c) RETURN c.name AS name`
        );
        expect(rows.records.map((r) => r.get("name"))).toEqual(["new"]);
    });

    test("concurrent replacements of an optional to-one edge all succeed and leave one edge", async () => {
        await testHelper.executeCypher(
            `CREATE (:${Person} {name: "p"})-[:WORKS_AT]->(:${Company} {name: "old"}) WITH 1 AS x UNWIND range(1, 12) AS i CREATE (:${Company} {name: "c" + i})`
        );
        const results = await Promise.all(
            Array.from({ length: 12 }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation {
                        ${Person.operations.update}(
                            where: { name: { eq: "p" } }
                            update: { employer: { disconnect: {}, connect: { where: { node: { name: { eq: "c${i + 1}" } } } } } }
                        ) {
                            ${Person.plural} { name }
                        }
                    }
                `)
            )
        );
        // Each writer waits for the lock and then replaces whatever edge is there; none is told the rule was broken
        expect(results.flatMap((r) => r.errors ?? [])).toEqual([]);
        const rows = await testHelper.executeCypher(
            `MATCH (:${Person} {name: "p"})-[r:WORKS_AT]->() RETURN count(r) AS c`
        );
        expect(rows.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("disconnect without a replacement on a required to-one edge is rejected", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})-[:SPOUSE_OF]->(:${Person} {name: "old"})`);

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.update}(
                    where: { name: { eq: "p" } }
                    update: { spouse: { disconnect: { where: { node: { name: { eq: "old" } } } } } }
                ) {
                    ${Person.plural} { name }
                }
            }
        `);
        expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");

        const rows = await testHelper.executeCypher(
            `MATCH (:${Person} {name: "p"})-[r:SPOUSE_OF]->() RETURN count(r) AS c`
        );
        expect(rows.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("create without its required relationships is rejected and nothing is written", async () => {
        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.create}(input: [{ name: "lonely" }]) {
                    ${Person.plural} { name }
                }
            }
        `);
        expect(result.errors?.[0]?.message).toContain("must have");

        const rows = await testHelper.executeCypher(`MATCH (p:${Person} {name: "lonely"}) RETURN count(p) AS c`);
        expect(rows.records[0]?.get("c").toNumber()).toBe(0);
    });

    test("create with all required relationships connected succeeds", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "partner"}) CREATE (:${Tag} {name: "t"})`);

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.create}(
                    input: [{
                        name: "new"
                        spouse: { connect: { where: { node: { name: { eq: "partner" } } } } }
                        tags: { connect: [{ where: { node: { name: { eq: "t" } } } }] }
                    }]
                ) {
                    ${Person.plural} { name }
                }
            }
        `);
        expect(result.errors).toBeUndefined();

        const rows = await testHelper.executeCypher(
            `MATCH (:${Person} {name: "new"})-[r]->() RETURN type(r) AS t ORDER BY t`
        );
        expect(rows.records.map((r) => r.get("t"))).toEqual(["SPOUSE_OF", "TAGGED"]);
    });

    test("concurrent nested creates on an optional to-one field leave exactly one edge", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})`);

        const results = await Promise.all(
            Array.from({ length: WRITERS }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation {
                        ${Person.operations.update}(
                            where: { name: { eq: "p" } }
                            update: { employer: { create: { node: { name: "c${i}" } } } }
                        ) {
                            ${Person.plural} { name }
                        }
                    }
                `)
            )
        );
        expect(results.filter((r) => !r.errors)).toHaveLength(1);

        const count = await testHelper.executeCypher(`MATCH (:${Person})-[r:WORKS_AT]->() RETURN count(r) AS c`);
        expect(count.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("deleting the only node a required relationship points at is rejected and nothing is deleted", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})-[:TAGGED]->(:${Tag} {name: "only"})`);

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation { ${Tag.operations.delete}(where: { name: { eq: "only" } }) { nodesDeleted } }
        `);
        expect(result.errors?.[0]?.message).toContain("must have at least one relationship");

        const rows = await testHelper.executeCypher(`MATCH (t:${Tag} {name: "only"}) RETURN count(t) AS c`);
        expect(rows.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("deleting one of several nodes a required relationship points at succeeds", async () => {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"}) CREATE (p)-[:TAGGED]->(:${Tag} {name: "a"}) CREATE (p)-[:TAGGED]->(:${Tag} {name: "b"})`
        );

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation { ${Tag.operations.delete}(where: { name: { eq: "a" } }) { nodesDeleted } }
        `);
        expect(result.errors).toBeUndefined();
    });

    test("deleting every node a required relationship points at, together with its source, succeeds", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})-[:TAGGED]->(:${Tag} {name: "a"})`);

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.delete}(where: { name: { eq: "p" } }) { nodesDeleted }
            }
        `);
        expect(result.errors).toBeUndefined();
    });

    test("concurrent deletes never leave a required list empty", async () => {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"}) WITH p UNWIND range(1, $n) AS i CREATE (p)-[:TAGGED]->(:${Tag} {name: "t" + i})`,
            { n: WRITERS }
        );

        await Promise.all(
            Array.from({ length: WRITERS }, (_, i) =>
                testHelper.executeGraphQL(/* GraphQL */ `
                    mutation { ${Tag.operations.delete}(where: { name: { eq: "t${i + 1}" } }) { nodesDeleted } }
                `)
            )
        );

        const count = await testHelper.executeCypher(`MATCH (:${Person})-[r:TAGGED]->() RETURN count(r) AS c`);
        expect(count.records[0]?.get("c").toNumber()).toBeGreaterThanOrEqual(1);
    });

    const updateDeletingTag = (tag: string) => /* GraphQL */ `
        mutation {
            ${Person.operations.update}(
                where: { name: { eq: "p" } }
                update: { tags: [{ delete: [{ where: { node: { name: { eq: "${tag}" } } } }] }] }
            ) {
                ${Person.plural} { name }
            }
        }
    `;

    test("nested delete of the last required target is rejected and nothing is deleted", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})-[:TAGGED]->(:${Tag} {name: "only"})`);

        const result = await testHelper.executeGraphQL(updateDeletingTag("only"));
        expect(result.errors?.[0]?.message).toContain("must have at least one relationship");

        const rows = await testHelper.executeCypher(`MATCH (t:${Tag} {name: "only"}) RETURN count(t) AS c`);
        expect(rows.records[0]?.get("c").toNumber()).toBe(1);
    });

    test("nested delete of one of several required targets succeeds", async () => {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"}) CREATE (p)-[:TAGGED]->(:${Tag} {name: "a"}) CREATE (p)-[:TAGGED]->(:${Tag} {name: "b"})`
        );

        const result = await testHelper.executeGraphQL(updateDeletingTag("a"));
        expect(result.errors).toBeUndefined();
    });

    test("delete mutation that also deletes the required targets succeeds", async () => {
        await testHelper.executeCypher(`CREATE (:${Person} {name: "p"})-[:TAGGED]->(:${Tag} {name: "a"})`);

        const result = await testHelper.executeGraphQL(/* GraphQL */ `
            mutation {
                ${Person.operations.delete}(
                    where: { name: { eq: "p" } }
                    delete: { tags: [{ where: { node: { name: { eq: "a" } } } }] }
                ) {
                    nodesDeleted
                }
            }
        `);
        expect(result.errors).toBeUndefined();

        const rows = await testHelper.executeCypher(`MATCH (n) WHERE n:${Person} OR n:${Tag} RETURN count(n) AS c`);
        expect(rows.records[0]?.get("c").toNumber()).toBe(0);
    });

    test("concurrent nested deletes never leave a required list empty", async () => {
        await testHelper.executeCypher(
            `CREATE (p:${Person} {name: "p"}) WITH p UNWIND range(1, $n) AS i CREATE (p)-[:TAGGED]->(:${Tag} {name: "t" + i})`,
            { n: WRITERS }
        );

        await Promise.all(
            Array.from({ length: WRITERS }, (_, i) => testHelper.executeGraphQL(updateDeletingTag(`t${i + 1}`)))
        );

        const count = await testHelper.executeCypher(`MATCH (:${Person})-[r:TAGGED]->() RETURN count(r) AS c`);
        expect(count.records[0]?.get("c").toNumber()).toBeGreaterThanOrEqual(1);
    });
});
