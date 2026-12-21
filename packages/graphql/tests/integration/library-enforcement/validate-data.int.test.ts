/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { Neo4jGraphQL } from "../../../src";
import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

describe("validateData (audit of existing data)", () => {
    const testHelper = new TestHelper();
    let Person: UniqueType;
    let Company: UniqueType;
    let Tag: UniqueType;
    let neoSchema: Neo4jGraphQL;

    beforeEach(async () => {
        Person = testHelper.createUniqueType("Person");
        Company = testHelper.createUniqueType("Company");
        Tag = testHelper.createUniqueType("Tag");

        // No libraryEnforcement flags: the audit does not depend on them.
        neoSchema = await testHelper.initNeo4jGraphQL({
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
        });
        await neoSchema.getSchema();
    });

    afterEach(async () => {
        await testHelper.close();
    });

    const audit = (sampleSize?: number) =>
        neoSchema.validateData({ sessionConfig: { database: testHelper.database }, sampleSize });

    test("valid data has no violations", async () => {
        await testHelper.executeCypher(
            `CREATE (a:${Person} {name: "a"})-[:SPOUSE_OF]->(b:${Person} {name: "b"})-[:SPOUSE_OF]->(a)
             CREATE (a)-[:TAGGED]->(t:${Tag} {name: "t"}), (b)-[:TAGGED]->(t)
             CREATE (a)-[:WORKS_AT]->(:${Company} {name: "c"})`
        );

        const result = await audit();
        expect(result.violations).toEqual([]);
        expect(result.skipped).toEqual([]);
    });

    test("reports every rule that data breaks, with counts and sample ids", async () => {
        // p1: two employers (to-one), no tags (required list), no spouse (required to-one)
        // p2: two spouses (required to-one), one tag
        await testHelper.executeCypher(
            `CREATE (p1:${Person} {name: "p1"}), (p2:${Person} {name: "p2"})
             CREATE (p1)-[:WORKS_AT]->(:${Company} {name: "c1"}), (p1)-[:WORKS_AT]->(:${Company} {name: "c2"})
             CREATE (p2)-[:TAGGED]->(:${Tag} {name: "t"})
             CREATE (p2)-[:SPOUSE_OF]->(p1), (p2)-[:SPOUSE_OF]->(:${Person} {name: "p3"})`
        );

        const { violations } = await audit();
        const byField = Object.fromEntries(violations.map((v) => [`${v.relationship}`, v]));

        expect(byField["employer"]).toMatchObject({ rule: "at-most-one", count: 1, entity: Person.name });
        expect(byField["tags"]).toMatchObject({ rule: "at-least-one" });
        // p1, p3 have no tags; p2 has one
        expect(byField["tags"]?.count).toBe(2);
        // p1 and p3 have no spouse, p2 has two
        expect(byField["spouse"]).toMatchObject({ rule: "exactly-one", count: 3 });
        expect(byField["spouse"]?.sample).toHaveLength(3);
        expect(byField["employer"]?.sample[0]).toEqual(expect.any(String));
    });

    test("sampleSize limits the returned ids, not the count", async () => {
        await testHelper.executeCypher(`UNWIND range(1, 5) AS i CREATE (:${Tag} {name: "t" + i})`);
        await testHelper.executeCypher(`UNWIND range(1, 5) AS i CREATE (:${Person} {name: "p" + i})`);

        const { violations } = await audit(2);
        const tags = violations.find((v) => v.relationship === "tags");
        expect(tags?.count).toBe(5);
        expect(tags?.sample).toHaveLength(2);
    });

    test("requires getSchema first", async () => {
        const fresh = new (await import("../../../src")).Neo4jGraphQL({ typeDefs: "type A @node { a: String }" });
        await expect(fresh.validateData()).rejects.toThrow("getSchema");
    });
});
