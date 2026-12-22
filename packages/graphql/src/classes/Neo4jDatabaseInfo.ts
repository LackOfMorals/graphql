/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import * as semver from "semver";
import { DBMS_COMPONENTS_QUERY } from "../constants";
import type { Driver, SessionConfig } from "neo4j-driver";
import type { Executor } from "./Executor";

export type Neo4jEdition = "enterprise" | "community";

export class Neo4jDatabaseInfo {
    private rawVersion: string;
    public version: semver.SemVer;
    public edition: Neo4jEdition | undefined;

    constructor(version: string, edition?: Neo4jEdition) {
        // Quick hack to support CalVer
        version = version.replace(/\.0([0-9]+)/, ".$1");
        this.version = this.toSemVer(version);
        this.rawVersion = version;
        this.edition = edition;
    }

    private toSemVer(version: string): semver.SemVer {
        const coerced = semver.coerce(version) as semver.SemVer;
        if (!semver.valid(coerced)) {
            throw new Error(`Could not coerce provided version ${version}`);
        }
        return coerced;
    }

    toString(): string {
        return this.rawVersion;
    }

    eq(version: string) {
        return semver.eq(this.version, this.toSemVer(version));
    }

    gt(version: string) {
        return semver.gt(this.version, this.toSemVer(version));
    }

    gte(version: string) {
        return semver.gte(this.version, this.toSemVer(version));
    }

    lt(version: string) {
        return semver.lt(this.version, this.toSemVer(version));
    }

    lte(version: string) {
        return semver.lte(this.version, this.toSemVer(version));
    }

    isAura(): boolean {
        return this.rawVersion.includes("aura");
    }
}

export async function getNeo4jDatabaseInfo(executor: Executor): Promise<Neo4jDatabaseInfo> {
    const { records } = await executor.execute(DBMS_COMPONENTS_QUERY, {}, "READ");
    const rawRow = records[0] as any;
    const [rawVersion, edition] = rawRow as [string, Neo4jEdition];
    return new Neo4jDatabaseInfo(rawVersion, edition);
}

/**
 * Reads the server version without the `CYPHER 25` prefix. This is the only query the library sends
 * unprefixed: it must run on any Neo4j version, so the version check can report an unsupported one.
 */
export async function probeNeo4jDatabaseInfo(
    driver: Driver,
    sessionConfig?: SessionConfig
): Promise<Neo4jDatabaseInfo> {
    const session = driver.session({ ...sessionConfig, defaultAccessMode: "READ" });
    try {
        const { records } = await session.run<{ version: string; edition: Neo4jEdition }>(DBMS_COMPONENTS_QUERY);
        const record = records[0];
        if (!record) {
            throw new Error("dbms.components() returned no rows");
        }
        return new Neo4jDatabaseInfo(record.get("version"), record.get("edition"));
    } finally {
        await session.close();
    }
}
