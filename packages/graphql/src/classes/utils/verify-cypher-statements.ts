/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import Cypher from "@neo4j/cypher-builder";
import type { Driver, SessionConfig } from "neo4j-driver";
import { Neo4jError } from "neo4j-driver";
import type { Neo4jGraphQLSchemaModel } from "../../schema-model/Neo4jGraphQLSchemaModel";
import type { Attribute } from "../../schema-model/attribute/Attribute";
import { InterfaceEntity } from "../../schema-model/entity/InterfaceEntity";
import { withCypherVersion } from "../../utils/with-cypher-version";
import { Neo4jGraphQLSchemaValidationError } from "../Error";

/** What `this` is bound to when the statement runs, as in `CustomCypherSelection`. */
type StatementTarget = "root" | "node" | "relationship";

export type CypherStatementSite = {
    /** `Type.field`, as written in the type definitions */
    location: string;
    statement: string;
    target: StatementTarget;
};

/** Every `@cypher` statement in the schema model, once per `Type.field`. */
export function collectCypherStatements(schemaModel: Neo4jGraphQLSchemaModel): CypherStatementSite[] {
    const sites = new Map<string, CypherStatementSite>();
    const add = (typeName: string, attributes: Map<string, Attribute>, target: StatementTarget): void => {
        for (const attribute of attributes.values()) {
            const cypher = attribute.annotations.cypher;
            if (!cypher) {
                continue;
            }
            const location = `${typeName}.${attribute.name}`;
            sites.set(location, { location, statement: cypher.statement, target });
        }
    };

    for (const operation of [schemaModel.operations.Query, schemaModel.operations.Mutation]) {
        if (operation) {
            add(operation.name, operation.attributes, "root");
        }
    }
    for (const entity of schemaModel.concreteEntities) {
        add(entity.name, entity.attributes, "node");
        for (const relationship of entity.relationships.values()) {
            if (relationship.propertiesTypeName) {
                add(relationship.propertiesTypeName, relationship.attributes, "relationship");
            }
        }
    }
    for (const entity of schemaModel.compositeEntities) {
        if (entity instanceof InterfaceEntity) {
            add(entity.name, entity.attributes, "node");
        }
    }

    return [...sites.values()];
}

/** The statement wrapped as the library runs it, so `this` and the subquery scope match. */
export function buildCypherStatementCheck(site: CypherStatementSite): string {
    const statement = new Cypher.Raw(site.statement);
    const returnAll = new Cypher.Return("*");

    if (site.target === "root") {
        return Cypher.utils.concat(new Cypher.Call(statement), returnAll).build().cypher;
    }

    // Named `this`, as at the top level, so `CALL (this)` also brings `this` into every UNION branch of the statement
    const target = site.target === "node" ? new Cypher.NamedNode("this") : new Cypher.NamedRelationship("this");
    const pattern =
        target instanceof Cypher.Node
            ? new Cypher.Pattern(target)
            : new Cypher.Pattern(new Cypher.Node()).related(target).to(new Cypher.Node());
    const aliasTargetToThis = new Cypher.With([target, new Cypher.NamedVariable("this")]);
    const call = new Cypher.Call(Cypher.utils.concat(aliasTargetToThis, statement), [target]);

    return Cypher.utils.concat(new Cypher.Match(pattern), call, returnAll).build().cypher;
}

/**
 * Compiles every `@cypher` statement with `CYPHER 25 EXPLAIN` (ADR-0001), which plans without running
 * and needs no parameter values. Throws one error that lists each statement Neo4j rejects.
 */
export async function verifyCypherStatements({
    driver,
    sessionConfig,
    sites,
}: {
    driver: Driver;
    sessionConfig?: SessionConfig;
    sites: CypherStatementSite[];
}): Promise<void> {
    if (!sites.length) {
        return;
    }

    const failures: string[] = [];
    const session = driver.session(sessionConfig);
    try {
        for (const site of sites) {
            try {
                await session.run(withCypherVersion(`EXPLAIN ${buildCypherStatementCheck(site)}`));
            } catch (error) {
                if (!(error instanceof Neo4jError)) {
                    throw error;
                }
                failures.push(`${site.location}: ${error.gqlStatus} ${error.message}`);
            }
        }
    } finally {
        await session.close();
    }

    if (failures.length) {
        throw new Neo4jGraphQLSchemaValidationError(
            `These @cypher statements do not compile as Cypher 25:\n${failures.join("\n")}`
        );
    }
}
