/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import type { Driver } from "neo4j-driver";
import type { CypherQueryOptions } from "../types";
import { Neo4jGraphQLError } from "./Error";
import { Executor } from "./Executor";

describe("Executor", () => {
    test("rejects the removed addVersionPrefix option", () => {
        // JavaScript callers can still pass the option that 8.0.0 removed from the type
        const cypherQueryOptions = { addVersionPrefix: false } as unknown as CypherQueryOptions;

        expect(() => new Executor({ executionContext: {} as Driver, cypherQueryOptions })).toThrow(
            new Neo4jGraphQLError(
                "cypherQueryOptions.addVersionPrefix was removed in @neo4j/graphql 8.0.0: every query runs as CYPHER 25. Remove the option."
            )
        );
    });
});
