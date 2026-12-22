/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { withCypherVersion } from "./with-cypher-version";

describe("withCypherVersion", () => {
    test("prefixes the query with CYPHER 25", () => {
        expect(withCypherVersion("RETURN 1")).toBe("CYPHER 25\nRETURN 1");
    });
});
