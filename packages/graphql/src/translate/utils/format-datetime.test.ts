/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import Cypher from "@neo4j/cypher-builder";
import { formatDateTimeWithOffset } from "./format-datetime";

describe("formatDateTimeWithOffset", () => {
    test("formats a property at its own offset and keeps null", () => {
        const node = new Cypher.NamedNode("this");
        const { cypher } = new Cypher.Return([formatDateTimeWithOffset(node.property("createdAt")), "x"]).build();

        expect(cypher).toMatchInlineSnapshot(
            `"RETURN head([var0 IN [datetime(toString(this.createdAt))] WHERE var0 IS NOT NULL | toString(datetime({datetime: var0, timezone: var0.offset}))]) AS x"`
        );
    });

    test("evaluates an aggregation once", () => {
        const node = new Cypher.NamedNode("this");
        const { cypher } = new Cypher.Return([
            formatDateTimeWithOffset(Cypher.min(node.property("createdAt"))),
            "x",
        ]).build();

        expect(cypher.match(/min\(/g)).toHaveLength(1);
    });
});
