/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

/**
 * GraphQL type for each Neo4j property type, keyed by its Cypher 25 name, as `db.schema.nodeTypeProperties()` and
 * `db.schema.relTypeProperties()` report it when Cypher 25 is the database's default language (Neo4j 2026.11+).
 */
const CYPHER_25_TO_GRAPHQL: Record<string, string> = {
    INTEGER: "BigInt",
    FLOAT: "Float",
    STRING: "String",
    BOOLEAN: "Boolean",
    DATE: "Date",
    "ZONED DATETIME": "DateTime",
    "LOCAL DATETIME": "LocalDateTime",
    "LOCAL TIME": "LocalTime",
    "ZONED TIME": "Time",
    DURATION: "Duration",
    POINT: "Point",
};

/**
 * The Cypher 5 names of the same types (`Long`, `StringArray`, ...), reported when the database's default language is
 * Cypher 5. Kept while the 7.x line supports Neo4j 5; removed with ADR-0001's Cypher 25-only release.
 */
const CYPHER_5_TO_CYPHER_25: Record<string, string> = {
    Long: "INTEGER",
    Integer: "INTEGER",
    Float: "FLOAT",
    Double: "FLOAT",
    String: "STRING",
    Boolean: "BOOLEAN",
    Date: "DATE",
    DateTime: "ZONED DATETIME",
    LocalDateTime: "LOCAL DATETIME",
    LocalTime: "LOCAL TIME",
    Time: "ZONED TIME",
    Duration: "DURATION",
    Point: "POINT",
};

const NOT_NULL_SUFFIX = / NOT NULL$/;
const CYPHER_25_LIST = /^LIST<(.+)>$/;
const CYPHER_5_ARRAY_SUFFIX = "Array";

/** Scalar GraphQL type, without nullability, for one Cypher 25 or Cypher 5 scalar type name. */
function toGraphQLScalar(typeName: string): string | undefined {
    const name = typeName.replace(NOT_NULL_SUFFIX, "");
    return CYPHER_25_TO_GRAPHQL[name] ?? CYPHER_25_TO_GRAPHQL[CYPHER_5_TO_CYPHER_25[name] ?? ""];
}

/** GraphQL type, without outer nullability, for one property type name, or undefined when the type is unknown. */
function toGraphQLType(typeName: string): string | undefined {
    const name = typeName.replace(NOT_NULL_SUFFIX, "");

    const cypher25List = CYPHER_25_LIST.exec(name);
    if (cypher25List?.[1]) {
        const element = toGraphQLScalar(cypher25List[1]);
        return element ? `[${element}!]` : undefined;
    }

    if (name.endsWith(CYPHER_5_ARRAY_SUFFIX)) {
        const element = toGraphQLScalar(name.slice(0, -CYPHER_5_ARRAY_SUFFIX.length));
        return element ? `[${element}!]` : undefined;
    }

    return toGraphQLScalar(name);
}

/**
 * GraphQL type for a property, from the first of its reported Neo4j types. A type with no GraphQL equivalent (for
 * example a vector) is introspected as `String`, as before.
 */
export default function mapNeo4jToGraphQLType(neo4jType: string[], mandatory?: boolean): string {
    const mandatoryStr: string = mandatory ? "!" : "";
    const firstType = neo4jType[0];
    const graphQLType = (firstType && toGraphQLType(firstType)) ?? "String";
    return graphQLType + mandatoryStr;
}
