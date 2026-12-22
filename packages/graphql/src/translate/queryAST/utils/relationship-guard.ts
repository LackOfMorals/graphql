/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 */

import Cypher from "@neo4j/cypher-builder";
import { RELATIONSHIP_REQUIREMENT_PREFIX } from "../../../constants";
import { ConcreteEntityAdapter as ConcreteEntityAdapterClass } from "../../../schema-model/entity/model-adapters/ConcreteEntityAdapter";
import type { ConcreteEntityAdapter } from "../../../schema-model/entity/model-adapters/ConcreteEntityAdapter";
import { RelationshipAdapter } from "../../../schema-model/relationship/model-adapters/RelationshipAdapter";
import type { QueryASTContext } from "../ast/QueryASTContext";
import type { Neo4jGraphQLTranslationContext } from "../../../types/neo4j-graphql-translation-context";
import { apocWrapper } from "../../utils/apoc-wrapper";
import { getEntityLabels } from "./create-node-from-entity";
import { isConcreteEntity } from "./is-concrete-entity";

/** The largest depth `coll.flatten` accepts, so it flattens every level of nesting. */
const FLATTEN_ALL_LEVELS = 2147483647;

/** True when the opt-in library-side relationship guard is enabled. */
/** The entry at `index` of a list built in step with another (one entry per relationship). A gap is a bug, not a fallback. */
export function itemAt<T>(items: readonly T[], index: number): T {
    const item = items[index];
    if (item === undefined) {
        throw new Error(`Relationship guard: no entry at index ${index} of ${items.length}`);
    }
    return item;
}

export function isRelationshipGuardEnabled(context: Neo4jGraphQLTranslationContext): boolean {
    return Boolean(context.features?.libraryEnforcement?.relationshipCardinality);
}

export type CardinalityRule = "at-most-one" | "exactly-one" | "at-least-one";

/**
 * Cardinality rule for a relationship field, or undefined if there is none.
 * The schema has no `T!` for non-lists and `[T!]!` allows empty, so "required" comes from `@relationship(required: true)`.
 *
 * - to-one: at most one edge (exactly one when required)
 * - list: no rule (at least one when required)
 */
export function getCardinalityRule(relationship: RelationshipAdapter): CardinalityRule | undefined {
    if (!relationship.isList) {
        return relationship.required ? "exactly-one" : "at-most-one";
    }
    return relationship.required ? "at-least-one" : undefined;
}

/** The predicate that is true when `source` breaks the cardinality rule of `relationship`, and its error message. */
export function createRuleViolation(
    source: Cypher.Node,
    relationship: RelationshipAdapter,
    neo4jGraphQLContext?: Neo4jGraphQLTranslationContext
): { violation: Cypher.Predicate; message: string } {
    const rule = getCardinalityRule(relationship);
    if (!rule) {
        throw new Error("Transpile error: relationship has no cardinality rule");
    }
    const targetLabels = isConcreteEntity(relationship.target)
        ? getEntityLabels(relationship.target, neo4jGraphQLContext)
        : [];
    const countPattern = new Cypher.Pattern(source)
        .related({ type: relationship.type, direction: relationship.cypherDirectionFromRelDirection() })
        .to(new Cypher.Node(), { labels: targetLabels });
    const edgeCount = new Cypher.Count(countPattern);

    let violation: Cypher.Predicate;
    let description: string;
    switch (rule) {
        case "at-most-one":
            violation = Cypher.gt(edgeCount, new Cypher.Literal(1));
            description = "can only have one relationship";
            break;
        case "exactly-one":
            violation = Cypher.neq(edgeCount, new Cypher.Literal(1));
            description = "must have exactly one relationship";
            break;
        case "at-least-one":
            violation = Cypher.lt(edgeCount, new Cypher.Literal(1));
            description = "must have at least one relationship";
            break;
    }

    const message = `${RELATIONSHIP_REQUIREMENT_PREFIX}${relationship.source.name}.${relationship.name} ${description}`;

    return { violation, message };
}

/**
 * Lock-first guard for relationship-creating writes.
 *
 * `lock` must run BEFORE the write and `validate` AFTER it, in the same transaction.
 * Locking serialises writers on the same source node, so the post-write count is stable.
 * Without the lock both check-then-write and write-then-verify violate under read-committed (see design doc, section 3).
 */
export function createRelationshipGuard({
    source,
    relationship,
    neo4jGraphQLContext,
    effect,
}: {
    source: Cypher.Node;
    relationship: RelationshipAdapter;
    /** Whether the write can add edges or remove them. Only the rule the write could break is guarded. */
    effect: "adds-edges" | "removes-edges";
    neo4jGraphQLContext: Neo4jGraphQLTranslationContext;
}): { lock: Cypher.Clause; validate: Cypher.Clause; key: string } | undefined {
    if (!isRelationshipGuardEnabled(neo4jGraphQLContext)) {
        return undefined;
    }
    const rule = getCardinalityRule(relationship);
    // Adding edges can only break an upper bound; removing edges can only break a lower bound.
    const upperBound = rule === "at-most-one" || rule === "exactly-one";
    // Removals take the lock even for an upper-bound rule: removals run before connects, so the lock must be held before
    // the old edge is read, or a writer that waited for it would act on an edge that is already gone.
    if (!rule || (effect === "adds-edges" && !upperBound)) {
        return undefined;
    }

    const { violation, message } = createRuleViolation(source, relationship, neo4jGraphQLContext);

    return {
        key: `${relationship.source.name}.${relationship.name}`,
        lock: apocWrapper.lockNodes(nonNullNodes(source)),
        // A null source (see `nonNullNodes`) has no edges to count; without this the lower-bound rules would report a violation
        validate: apocWrapper.validate(
            Cypher.and(Cypher.isNotNull(source), violation),
            message,
            new Cypher.List([new Cypher.Literal(0)])
        ),
    };
}

/**
 * The node to lock, as a list without nulls. A nested disconnect or delete reaches its source through an OPTIONAL MATCH of
 * the enclosing operation; when that matched nothing the source is null, and `apoc.lock.nodes([null])` fails with a
 * NullPointerException where the same mutation is a no-op without the guard.
 */
function nonNullNodes(source: Cypher.Node): Cypher.Expr {
    const node = new Cypher.Variable();
    return new Cypher.ListComprehension(node).in(new Cypher.List([source])).where(Cypher.isNotNull(node));
}

/**
 * Returns the clauses that validate a guarded write inline, or registers the validation to run at the end of the
 * enclosing update mutation (see `QueryASTEnv.deferredGuards`) and returns none.
 *
 * Validating at the end lets a mutation pass through an intermediate state that violates the rule, such as
 * replacing a required to-one edge (disconnect then connect). The lock is still taken before each write and held
 * until the transaction ends, so the final count is stable.
 */
export function validateOrDefer(
    guard: { validate: Cypher.Clause; key: string },
    context: QueryASTContext
): Cypher.Clause[] {
    const deferred = context.env.deferredGuards;
    if (deferred && context.target && deferred.source === context.target) {
        deferred.validations.set(guard.key, guard.validate);
        return [];
    }
    return [new Cypher.With("*"), guard.validate];
}

/**
 * Validations for a node that was just created: every required relationship field must already have its edge(s).
 *
 * No lock is needed. A node created in this transaction is invisible to other transactions until commit, so nothing
 * can add or remove its edges concurrently. Run these after the node's nested writes (connect, nested create).
 */
export function createRequiredRelationshipValidations({
    target,
    entity,
    neo4jGraphQLContext,
}: {
    target: Cypher.Node;
    entity: ConcreteEntityAdapter;
    neo4jGraphQLContext: Neo4jGraphQLTranslationContext;
}): Cypher.Clause[] {
    const validations: Cypher.Clause[] = [];
    for (const relationship of entity.relationships.values()) {
        if (!relationship.required) {
            continue;
        }
        const guard = createRelationshipGuard({
            source: target,
            relationship,
            neo4jGraphQLContext,
            effect: "removes-edges", // the lower-bound rule: at least one / exactly one
        });
        if (guard) {
            validations.push(new Cypher.With("*"), guard.validate);
        }
    }
    return validations;
}

/** Whether `relationship` can point at nodes of `entity`: it targets the entity itself, or an interface or union that includes it */
function targetsEntity(relationship: { target: { name: string } }, entity: ConcreteEntityAdapter): boolean {
    const target = relationship.target as { name: string; concreteEntities?: Array<{ name: string }> };
    return (
        target.name === entity.name ||
        (target.concreteEntities?.some((concrete) => concrete.name === entity.name) ?? false)
    );
}

/**
 * Guard for deleting nodes: a deleted node takes its edges with it, which can leave other nodes without a relationship
 * they require. Covers relationships that point at `entity` and are required (at least one / exactly one).
 *
 * - `capture` runs BEFORE the delete: finds the affected source nodes and locks them (lock-first).
 * - The caller aggregates `affectedVars` over all rows after the delete, which forces every delete to finish.
 * - `validate` then checks each affected node that survived. Nodes deleted by the same statement are skipped, and so
 *   are `alsoDeleted` (ancestors that a delete mutation removes after its nested deletes).
 *
 * A relationship counts when its target is the deleted entity, or an interface or union that the entity belongs to.
 */
export function createDeleteGuard({
    deleted,
    entity,
    neo4jGraphQLContext,
}: {
    deleted: Cypher.Node;
    entity: ConcreteEntityAdapter;
    neo4jGraphQLContext: Neo4jGraphQLTranslationContext;
}):
    | {
          capture: Cypher.Clause[];
          /** Per-row lists of affected nodes, one per guarded relationship. Aggregate these after the delete. */
          affectedVars: Cypher.Variable[];
          validate: (args: {
              /** `affectedVars` after aggregation, in the same order. Nesting depth does not matter. */
              affectedLists: Cypher.Variable[];
              /** The nodes deleted by the statement, as a list (nesting depth does not matter). */
              deletedList: Cypher.Variable;
              alsoDeleted: Cypher.Node[];
          }) => Cypher.Clause[];
      }
    | undefined {
    if (!isRelationshipGuardEnabled(neo4jGraphQLContext)) {
        return undefined;
    }

    const incoming: RelationshipAdapter[] = [];
    for (const sourceEntity of neo4jGraphQLContext.schemaModel.concreteEntities) {
        for (const relationship of sourceEntity.relationships.values()) {
            if (!relationship.required || !targetsEntity(relationship, entity)) {
                continue;
            }
            incoming.push(new RelationshipAdapter(relationship, new ConcreteEntityAdapterClass(sourceEntity)));
        }
    }
    if (incoming.length === 0) {
        return undefined;
    }

    const affectedVars = incoming.map(() => new Cypher.Variable());
    const capture: Cypher.Clause[] = incoming.map((relationship, i) => {
        const source = new Cypher.Node();
        const pattern = new Cypher.Pattern(source, {
            labels: isConcreteEntity(relationship.source)
                ? getEntityLabels(relationship.source, neo4jGraphQLContext)
                : [],
        })
            .related({ type: relationship.type, direction: relationship.cypherDirectionFromRelDirection() })
            .to(deleted);
        return new Cypher.Call(
            Cypher.utils.concat(
                new Cypher.OptionalMatch(pattern),
                new Cypher.Return([Cypher.collect(source).distinct(), itemAt(affectedVars, i)])
            ),
            [deleted]
        );
    });
    const allAffected = affectedVars.reduce<Cypher.Expr>(
        (acc, variable) => Cypher.plus(acc, variable),
        new Cypher.List([])
    );
    capture.push(apocWrapper.lockNodes(allAffected));

    const flatten = (list: Cypher.Variable) =>
        new Cypher.Function("coll.flatten", [list, new Cypher.Literal(FLATTEN_ALL_LEVELS)]);

    const validate = ({
        affectedLists,
        deletedList,
        alsoDeleted,
    }: {
        affectedLists: Cypher.Variable[];
        deletedList: Cypher.Variable;
        alsoDeleted: Cypher.Node[];
    }): Cypher.Clause[] =>
        incoming.map((relationship, i) => {
            const affected = new Cypher.Node();
            const { violation, message } = createRuleViolation(affected, relationship, neo4jGraphQLContext);
            const deletedNodes: Cypher.Expr = alsoDeleted.length
                ? Cypher.plus(flatten(deletedList), new Cypher.List(alsoDeleted))
                : flatten(deletedList);
            const brokenSurvivor = Cypher.any(
                affected,
                flatten(itemAt(affectedLists, i)),
                Cypher.and(Cypher.not(Cypher.in(affected, deletedNodes)), violation)
            );
            return apocWrapper.validate(brokenSurvivor, message, new Cypher.List([new Cypher.Literal(0)]));
        });

    return { capture, affectedVars, validate };
}
