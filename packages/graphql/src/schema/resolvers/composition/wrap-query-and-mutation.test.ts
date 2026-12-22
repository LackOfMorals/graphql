/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { GraphQLSchema } from "graphql";
import type { Driver, Session } from "neo4j-driver";

describe("wrapper test", () => {
    let fakeSession: Session;
    let fakeDriver: Driver;
    const executeRead = vi.fn();
    let wrapResolverArgs: Parameters<typeof wrapResolver>[0];
    let wrapResolver;

    beforeEach(async () => {
        const module = await import("./wrap-query-and-mutation");
        wrapResolver = module.wrapQueryAndMutation;
        vi.resetModules();
        executeRead.mockReset();
        // @ts-ignore
        fakeSession = {
            executeRead: executeRead as any,
            // @ts-ignore
            run: () => ({
                // @ts-ignore
                records: [],
            }),
            lastBookmarks: () => [],
            // @ts-ignore
            close: () => undefined,
        };
        // @ts-ignore
        fakeDriver = {
            // @ts-ignore
            session: () => {
                return fakeSession;
            },
            // @ts-ignore
            verifyConnectivity: () => undefined,
        };
        wrapResolverArgs = {
            driver: fakeDriver,
            config: {},
            nodes: [],
            relationships: [],
            schema: {} as GraphQLSchema,
            plugins: {},
            features: {},
        };
    });

    test("should return a function", () => {
        const resolverDecorator = wrapResolver(wrapResolverArgs);
        expect(resolverDecorator).toBeInstanceOf(Function);
    });

    test("runs the resolver without querying the database first", async () => {
        const resolverDecorator = wrapResolver(wrapResolverArgs);
        const resolver = vi.fn(() => "Resolved value");

        const res = await resolverDecorator(resolver)({}, {}, {}, {});

        expect(res).toBe("Resolved value");
        expect(resolver).toHaveBeenCalledTimes(1);
        expect(executeRead).not.toHaveBeenCalled();
    });
});
