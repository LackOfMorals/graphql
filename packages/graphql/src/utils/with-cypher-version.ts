/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import { CYPHER_VERSION } from "../constants";

/** Prefixes a query with the Cypher version the library runs (ADR-0001). Every query the library sends goes through here. */
export function withCypherVersion(query: string): string {
    return `CYPHER ${CYPHER_VERSION}\n${query}`;
}
