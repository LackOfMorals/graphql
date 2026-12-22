/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { MIN_NEO4J_VERSION } from "../../constants";
import { Neo4jDatabaseInfo } from "../Neo4jDatabaseInfo";
import { verifyVersion } from "./verify-version";

describe("verifyVersion", () => {
    test("the floor is Neo4j 2026.11 (ADR-0001)", () => {
        expect(MIN_NEO4J_VERSION).toBe("2026.11");
    });

    test.each(["2026.11.0", "2026.11.3", "2026.12.0", "2027.01.0"])("accepts %s", (version) => {
        expect(() => verifyVersion(new Neo4jDatabaseInfo(version, "enterprise"))).not.toThrow();
    });

    test.each(["5.26.0", "2025.06.0", "2026.08.0", "2026.10.1"])("rejects %s", (version) => {
        expect(() => verifyVersion(new Neo4jDatabaseInfo(version, "enterprise"))).toThrow(
            `Expected minimum Neo4j version: '2026.11', received: '${version.replace(/\.0([0-9]+)/, ".$1")}'`
        );
    });
});
