/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import Cypher from "@neo4j/cypher-builder";

/**
 * Formats a DateTime as an ISO 8601 string with a UTC offset and no zone name, such as
 * `2020-06-01T10:20:30+01:00` for `2020-06-01T10:20:30[Europe/London]`. Null stays null.
 *
 * The value is parsed from its string form first, so a DateTime property stored as an ISO 8601 string is
 * formatted too. It is bound to a variable in a list comprehension so that it is evaluated once, even when it
 * is an aggregation such as `min(this.createdAt)`.
 */
export function formatDateTimeWithOffset(value: Cypher.Expr): Cypher.Expr {
    const dateTime = new Cypher.Variable();
    const atOwnOffset = Cypher.datetime(new Cypher.Map({ datetime: dateTime, timezone: dateTime.property("offset") }));

    return Cypher.head(
        new Cypher.ListComprehension(dateTime)
            .in(new Cypher.List([Cypher.datetime(Cypher.toString(value))]))
            .where(Cypher.isNotNull(dateTime))
            .map(Cypher.toString(atOwnOffset))
    );
}
