/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import mapNeo4jToGraphQLType from "./map-neo4j-to-graphql-type";

// Property type names as `db.schema.nodeTypeProperties()` reports them on Neo4j 2026.11, by default language.
const cases: Array<[cypher25: string, cypher5: string, graphQL: string]> = [
    ["INTEGER NOT NULL", "Long", "BigInt"],
    ["FLOAT NOT NULL", "Double", "Float"],
    ["STRING NOT NULL", "String", "String"],
    ["BOOLEAN NOT NULL", "Boolean", "Boolean"],
    ["DATE NOT NULL", "Date", "Date"],
    ["ZONED DATETIME NOT NULL", "DateTime", "DateTime"],
    ["LOCAL DATETIME NOT NULL", "LocalDateTime", "LocalDateTime"],
    ["LOCAL TIME NOT NULL", "LocalTime", "LocalTime"],
    ["ZONED TIME NOT NULL", "Time", "Time"],
    ["DURATION NOT NULL", "Duration", "Duration"],
    ["POINT NOT NULL", "Point", "Point"],
    ["LIST<INTEGER NOT NULL> NOT NULL", "LongArray", "[BigInt!]"],
    ["LIST<FLOAT NOT NULL> NOT NULL", "DoubleArray", "[Float!]"],
    ["LIST<STRING NOT NULL> NOT NULL", "StringArray", "[String!]"],
    ["LIST<BOOLEAN NOT NULL> NOT NULL", "BooleanArray", "[Boolean!]"],
    ["LIST<DATE NOT NULL> NOT NULL", "DateArray", "[Date!]"],
    ["LIST<ZONED DATETIME NOT NULL> NOT NULL", "DateTimeArray", "[DateTime!]"],
    ["LIST<POINT NOT NULL> NOT NULL", "PointArray", "[Point!]"],
];

describe("mapNeo4jToGraphQLType", () => {
    test.each(cases)("Cypher 25 %s and Cypher 5 %s map to %s", (cypher25, cypher5, graphQL) => {
        expect(mapNeo4jToGraphQLType([cypher25])).toBe(graphQL);
        expect(mapNeo4jToGraphQLType([cypher5])).toBe(graphQL);
    });

    test("mandatory properties are non-null", () => {
        expect(mapNeo4jToGraphQLType(["INTEGER NOT NULL"], true)).toBe("BigInt!");
        expect(mapNeo4jToGraphQLType(["LIST<STRING NOT NULL> NOT NULL"], true)).toBe("[String!]!");
    });

    test("the other Cypher 5 aliases map too", () => {
        expect(mapNeo4jToGraphQLType(["Integer"])).toBe("BigInt");
        expect(mapNeo4jToGraphQLType(["Float"])).toBe("Float");
        expect(mapNeo4jToGraphQLType(["FloatArray"])).toBe("[Float!]");
    });

    test("a type with no GraphQL equivalent is introspected as String", () => {
        expect(mapNeo4jToGraphQLType(["VECTOR<FLOAT32>(3) NOT NULL"])).toBe("String");
        expect(mapNeo4jToGraphQLType(["LIST<VECTOR<FLOAT32>(3) NOT NULL> NOT NULL"])).toBe("String");
        expect(mapNeo4jToGraphQLType([])).toBe("String");
    });
});
