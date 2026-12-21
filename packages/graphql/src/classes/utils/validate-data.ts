/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import Cypher from "@neo4j/cypher-builder";
import Debug from "debug";
import { type Driver, int } from "neo4j-driver";
import { DEBUG_EXECUTE } from "../../constants";
import type { Neo4jGraphQLSchemaModel } from "../../schema-model/Neo4jGraphQLSchemaModel";
import { ConcreteEntityAdapter } from "../../schema-model/entity/model-adapters/ConcreteEntityAdapter";
import type { RelationshipAdapter } from "../../schema-model/relationship/model-adapters/RelationshipAdapter";
import { getEntityLabels } from "../../translate/queryAST/utils/create-node-from-entity";
import {
    type CardinalityRule,
    createRuleViolation,
    getCardinalityRule,
} from "../../translate/queryAST/utils/relationship-guard";
import { SUPPORTED_CYPHER_VERSION, type Neo4jGraphQLSessionConfig } from "../Executor";

const debug = Debug(DEBUG_EXECUTE);

const DEFAULT_SAMPLE_SIZE = 10;

/** Nodes that break the cardinality rule of one relationship field. */
export type RelationshipDataViolation = {
    /** Source type name */
    entity: string;
    /** Relationship field name */
    relationship: string;
    rule: CardinalityRule;
    message: string;
    /** Number of nodes that break the rule */
    count: number;
    /** `elementId` of up to `sampleSize` of those nodes */
    sample: string[];
};

export type ValidateDataResult = {
    violations: RelationshipDataViolation[];
    /** Relationship fields that could not be checked, with the reason (for example labels that depend on the request context) */
    skipped: { entity: string; relationship: string; reason: string }[];
};

function hasContextLabels(labels: string[]): boolean {
    return labels.some((label) => label.includes("$"));
}

/**
 * Read-only audit of existing data against the relationship rules in the schema: to-one fields have at most one edge,
 * required relationships (`@relationship(required: true)`) have at least one (exactly one for to-one).
 *
 * Independent of the `libraryEnforcement` flags, so it can be run before enabling them.
 */
export async function validateData({
    driver,
    sessionConfig,
    schemaModel,
    sampleSize = DEFAULT_SAMPLE_SIZE,
}: {
    driver: Driver;
    sessionConfig?: Neo4jGraphQLSessionConfig;
    schemaModel: Neo4jGraphQLSchemaModel;
    sampleSize?: number;
}): Promise<ValidateDataResult> {
    await driver.verifyConnectivity();

    const result: ValidateDataResult = { violations: [], skipped: [] };
    const session = driver.session({ ...sessionConfig, defaultAccessMode: "READ" });

    try {
        for (const entity of schemaModel.concreteEntities) {
            const entityAdapter = new ConcreteEntityAdapter(entity);
            for (const relationship of entityAdapter.relationships.values()) {
                const rule = getCardinalityRule(relationship);
                if (!rule) {
                    continue;
                }
                const sourceLabels = getEntityLabels(entityAdapter);
                if (hasContextLabels(sourceLabels)) {
                    result.skipped.push({
                        entity: entity.name,
                        relationship: relationship.name,
                        reason: "Labels depend on the request context",
                    });
                    continue;
                }
                const violation = await checkRelationship({ session, relationship, sourceLabels, rule, sampleSize });
                if (violation) {
                    result.violations.push(violation);
                }
            }
        }
    } finally {
        await session.close();
    }

    return result;
}

async function checkRelationship({
    session,
    relationship,
    sourceLabels,
    rule,
    sampleSize,
}: {
    session: ReturnType<Driver["session"]>;
    relationship: RelationshipAdapter;
    sourceLabels: string[];
    rule: CardinalityRule;
    sampleSize: number;
}): Promise<RelationshipDataViolation | undefined> {
    const source = new Cypher.Node();
    const { violation, message } = createRuleViolation(source, relationship);
    const match = new Cypher.Match(new Cypher.Pattern(source, { labels: sourceLabels })).where(violation);

    const countQuery = match.return([Cypher.count(source), new Cypher.NamedVariable("total")]).build();
    debug(`About to execute Cypher: ${countQuery.cypher}`);
    const countResult = await session.run(
        `CYPHER ${SUPPORTED_CYPHER_VERSION}\n${countQuery.cypher}`,
        countQuery.params
    );
    const total = toNumber(countResult.records[0]?.get("total"));
    if (total === 0) {
        return undefined;
    }

    const sampleMatch = new Cypher.Match(new Cypher.Pattern(source, { labels: sourceLabels })).where(violation);
    const sampleQuery = sampleMatch
        .return([new Cypher.Function("elementId", [source]), new Cypher.NamedVariable("id")])
        .limit(new Cypher.Param(int(sampleSize)))
        .build();
    debug(`About to execute Cypher: ${sampleQuery.cypher}`);
    const sampleResult = await session.run(
        `CYPHER ${SUPPORTED_CYPHER_VERSION}\n${sampleQuery.cypher}`,
        sampleQuery.params
    );

    return {
        entity: relationship.source.name,
        relationship: relationship.name,
        rule,
        message: message.replace(/^.*?RELATIONSHIP-REQUIRED/, ""),
        count: total,
        sample: sampleResult.records.map((record) => record.get("id") as string),
    };
}

function toNumber(value: unknown): number {
    if (typeof value === "number") {
        return value;
    }
    if (value && typeof (value as { toNumber?: unknown }).toNumber === "function") {
        return (value as { toNumber: () => number }).toNumber();
    }
    return Number(value);
}
