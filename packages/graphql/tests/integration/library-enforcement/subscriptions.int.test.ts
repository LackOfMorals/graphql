/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { UniqueType } from "../../utils/graphql-types";
import { TestHelper } from "../../utils/tests-helper";

type NodeEvent = {
    event: "create" | "update" | "delete";
    typename: string;
    properties: { old?: Record<string, any>; new?: Record<string, any> };
};

/**
 * Subscriptions with the guard on. This version of the library delivers node events only (create, update, delete);
 * relationship changes are not delivered. What the guard must not do is add, lose or reorder node events:
 * - `apoc.lock.nodes` changes nothing, so it must emit nothing;
 * - a write the guard rejects is rolled back, so it must emit nothing, including its property updates;
 * - concurrent writers must emit events that match the committed state.
 *
 * Requires Neo4j Enterprise (CDC) and APOC Core.
 */
describe("library-side enforcement with subscriptions", () => {
    const testHelper = new TestHelper({ cdc: true });
    let cdcEnabled: boolean;
    let Movie: UniqueType;
    let Person: UniqueType;
    let Marker: UniqueType;

    beforeAll(async () => {
        cdcEnabled = await testHelper.assertCDCEnabled();
    });

    beforeEach((context) => {
        context.skip(!cdcEnabled, "CDC is not available on the test database");
    });

    beforeEach(() => {
        Movie = testHelper.createUniqueType("Movie");
        Person = testHelper.createUniqueType("Person");
        Marker = testHelper.createUniqueType("Marker");
    });

    afterEach(async () => {
        await testHelper.close();
    });

    async function init(libraryEnforcement: Record<string, boolean>) {
        const neoSchema = await testHelper.initNeo4jGraphQL({
            typeDefs: /* GraphQL */ `
                type ${Movie} @node @subscription {
                    title: String!
                    producer: ${Person} @relationship(type: "PRODUCED", direction: IN, required: true)
                    tags: [${Person}!]! @relationship(type: "TAGGED", direction: OUT)
                }
                type ${Person} @node @subscription {
                    name: String!
                }
                type ${Marker} @node {
                    v: String
                }
            `,
            features: {
                subscriptions: await testHelper.getSubscriptionEngine(),
                libraryEnforcement: {
                    relationshipCardinality: true,
                    toOneRelationshipMutations: true,
                    ...libraryEnforcement,
                },
            },
        });
        await neoSchema.getSchema();
        await testHelper.executeCypher(`CREATE (:${Marker} {v: "start"})`);
    }

    /**
     * Runs `run`, then writes a marker and waits for its event. CDC delivers events in commit order, so by then every event
     * of `run` has arrived. Returns those events, without the marker's.
     */
    async function eventsOf(run: () => Promise<unknown>): Promise<NodeEvent[]> {
        const engine = await testHelper.getSubscriptionEngine();
        const collected: NodeEvent[] = [];
        const listener = (e: NodeEvent) => collected.push(e);
        const names = ["create", "update", "delete"];
        names.forEach((n) => engine.events.on(n, listener));
        const sync = async () => {
            const token = `m${Math.random().toString(36).slice(2)}`;
            await testHelper.executeCypher(`MATCH (m:${Marker}) SET m.v = $token`, { token });
            const deadline = Date.now() + 20000;
            while (!collected.some((e) => e.typename === Marker.name && e.properties.new?.v === token)) {
                if (Date.now() > deadline) throw new Error("marker event never arrived: CDC not delivering");
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        };
        try {
            // drain the events of the setup that came before this run
            await sync();
            collected.length = 0;
            await run();
            await sync();
        } finally {
            names.forEach((n) => engine.events.off(n, listener));
        }
        return collected.filter((e) => e.typename !== Marker.name);
    }

    const updateMovie = (title: string, inner: string) => /* GraphQL */ `
        mutation {
            ${Movie.operations.update}(where: { title: { eq: "${title}" } }, update: { ${inner} }) {
                ${Movie.plural} { title }
            }
        }
    `;

    async function seed() {
        await testHelper.executeCypher(
            `CREATE (m:${Movie} {title: "m"})<-[:PRODUCED]-(:${Person} {name: "old"})
             CREATE (:${Person} {name: "p1"}), (:${Person} {name: "p2"}), (:${Person} {name: "p3"})`
        );
    }

    const person = (name: string) => `{ where: { node: { name: { eq: "${name}" } } } }`;

    test("a guarded connect emits no node events (the lock changes nothing)", async () => {
        await init({});
        await seed();
        await testHelper.executeCypher(`MATCH (:${Movie} {title: "m"})<-[r:PRODUCED]-() DELETE r`);
        const events = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(updateMovie("m", `producer: { connect: ${person("p1")} }`));
            expect(result.errors).toBeUndefined();
        });
        expect(events).toEqual([]);
    });

    test("a guarded write that also sets a property emits exactly that one update", async () => {
        await init({});
        await seed();
        const events = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(
                updateMovie("m", `title: { set: "renamed" }, producer: { disconnect: {}, connect: ${person("p1")} }`)
            );
            expect(result.errors).toBeUndefined();
        });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            event: "update",
            typename: Movie.name,
            properties: { old: { title: "m" }, new: { title: "renamed" } },
        });
    });

    test("a write the guard rejects emits nothing, including its property update", async () => {
        await init({});
        await seed();
        const events = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(
                updateMovie("m", `title: { set: "renamed" }, producer: { connect: ${person("p1")} }`)
            );
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
        });
        expect(events).toEqual([]);
        const rows = await testHelper.executeCypher(`MATCH (m:${Movie}) RETURN m.title AS t`);
        expect(rows.records[0]?.get("t")).toBe("m");
    });

    test("a nested create emits one create event; a rejected one emits none", async () => {
        await init({});
        await seed();
        await testHelper.executeCypher(`MATCH (:${Movie} {title: "m"})<-[r:PRODUCED]-() DELETE r`);

        const created = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(
                updateMovie("m", `producer: { create: { node: { name: "new" } } }`)
            );
            expect(result.errors).toBeUndefined();
        });
        expect(created).toHaveLength(1);
        expect(created[0]).toMatchObject({
            event: "create",
            typename: Person.name,
            properties: { new: { name: "new" } },
        });

        const rejected = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(
                updateMovie("m", `producer: { create: { node: { name: "second" } } }`)
            );
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
        });
        expect(rejected).toEqual([]);
    });

    test("a delete emits one delete event per node; a delete the guard rejects emits none", async () => {
        await init({});
        await seed();

        const rejected = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Person.operations.delete}(where: { name: { eq: "old" } }) { nodesDeleted }
                }
            `);
            expect(result.errors?.[0]?.message).toContain("must have exactly one relationship");
        });
        expect(rejected).toEqual([]);

        const allowed = await eventsOf(async () => {
            const result = await testHelper.executeGraphQL(/* GraphQL */ `
                mutation {
                    ${Person.operations.delete}(where: { name: { in: ["p1", "p2"] } }) { nodesDeleted }
                }
            `);
            expect(result.errors).toBeUndefined();
        });
        expect(allowed.map((e) => e.event)).toEqual(["delete", "delete"]);
        expect(allowed.map((e) => e.properties.old?.name).sort()).toEqual(["p1", "p2"]);
    });

    test("concurrent writers: the events match the one committed write", async () => {
        await init({});
        await seed();
        await testHelper.executeCypher(`MATCH (:${Movie} {title: "m"})<-[r:PRODUCED]-() DELETE r`);
        await testHelper.executeCypher(`UNWIND range(1, 12) AS i CREATE (:${Person} {name: "c" + i})`);

        const events = await eventsOf(async () => {
            const results = await Promise.all(
                Array.from({ length: 12 }, (_, i) =>
                    testHelper.executeGraphQL(// each writer renames the movie to its own title and connects its own producer
                    /* GraphQL */ `
                            mutation {
                                ${Movie.operations.update}(
                                    where: { title: { in: ["m", ${Array.from({ length: 12 }, (_, k) => `"t${k + 1}"`).join(", ")}] } }
                                    update: { title: { set: "t${i + 1}" }, producer: { connect: ${person(`c${i + 1}`)} } }
                                ) { ${Movie.plural} { title } }
                            }
                        `)
                )
            );
            // the movie's title changes with each success, so a late writer may find no movie: count the successes
            expect(results.filter((r) => !r.errors).length).toBeGreaterThanOrEqual(1);
        });

        const rows = await testHelper.executeCypher(
            `MATCH (m:${Movie})<-[r:PRODUCED]-(p) RETURN m.title AS title, count(r) AS edges, collect(p.name) AS producers`
        );
        expect(rows.records).toHaveLength(1);
        expect(rows.records[0]?.get("edges").toNumber()).toBe(1);
        // the final title and the one producer come from the same writer
        const finalTitle = rows.records[0]?.get("title") as string;
        expect(rows.records[0]?.get("producers")).toEqual([`c${finalTitle.slice(1)}`]);
        // every update event is a committed change, and the last one carries the final title
        const updates = events.filter((e) => e.typename === Movie.name && e.event === "update");
        expect(updates.length).toBeGreaterThanOrEqual(1);
        expect(updates[updates.length - 1]?.properties.new?.title).toBe(finalTitle);
        // a rejected writer leaves no trace: no event names a title that was not committed in order
        const committedTitles = updates.map((e) => e.properties.new?.title);
        expect(new Set(committedTitles).size).toBe(committedTitles.length);
    });
});
