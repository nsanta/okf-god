/**
 * The predicate vocabulary okf-god reads edges against.
 *
 * OKF v0.3 defers typed relationships (§12.2): until the community agrees on
 * one form, predicates arrive through several carriers with several
 * spellings. This module gives okf-god one place that
 *
 * - normalizes a predicate's spelling (case, `-`/`_`, camelCase) and maps
 *   alias spellings onto a canonical name, so `dependsOn`, `depends-on` and
 *   `depends_on` are one predicate;
 * - declares a small, closed starter vocabulary with a description written
 *   for agents, a direction (one canonical direction per predicate; inverses
 *   are declared, never authored as separate aliases), an optional IRI for
 *   grounding, and the source it comes from: `okf-v0.3` for the predicates a
 *   spec-defined path field carries, `okf-god` for the starter relations,
 *   `declared` for a bundle's own schema concepts (Phase 2);
 * - knows which predicates are "known", the gate for reading a `token:`
 *   markdown link title or an HTML `rel` token as a predicate at all, so an
 *   ordinary title such as "Figure: the schema" never becomes an edge type.
 *
 * Unknown predicates are never rejected: they keep their normalized spelling
 * and are simply not "known".
 */

export type PredicateSource = "okf-v0.3" | "okf-god" | "declared";

export interface PredicateDef {
  /** Canonical name. */
  name: string;
  /** What the predicate means, written for people and agents. */
  description: string;
  /** True when A → B implies B → A (the edge is its own inverse). */
  symmetric?: boolean;
  /** Canonical predicate this one is the inverse of, when it is one. */
  inverseOf?: string;
  /** IRI the predicate grounds to, when it has one. */
  uri?: string;
  source: PredicateSource;
}

export interface Vocabulary {
  predicates: Map<string, PredicateDef>;
  /** CURIE prefix → IRI namespace (for grounding and export). */
  prefixes: Map<string, string>;
}

/** Predicates carried by OKF v0.3 path fields (§5.4, §6.2, §6.4). */
const SPEC_PREDICATES: readonly PredicateDef[] = [
  {
    name: "superseded_by",
    description:
      "The target replaces this concept; meaningful with status: deprecated (OKF v0.3 §5.4).",
    uri: "http://purl.org/dc/terms/isReplacedBy",
    source: "okf-v0.3",
  },
  {
    name: "source",
    description:
      "The target is a source this concept derives from (an in-bundle sources[].resource, §5.1).",
    uri: "http://purl.org/dc/terms/source",
    source: "okf-v0.3",
  },
  {
    name: "resource",
    description: "The target is the underlying asset this concept describes (resource, §4.1).",
    source: "okf-v0.3",
  },
  {
    name: "computation",
    description:
      "The target holds the sanctioned computation of an Attested Computation (§10).",
    source: "okf-v0.3",
  },
  {
    name: "executor",
    description:
      "The target runs the computation and returns a receipt (executor.resource, §10.2).",
    source: "okf-v0.3",
  },
  {
    name: "attester",
    description:
      "The target inspects a receipt and returns a verdict (attester.resource, §10.2).",
    source: "okf-v0.3",
  },
];

/** Starter relations (okf-god), aligned with LOKF names and OKF issue #11. */
const STARTER_PREDICATES: readonly PredicateDef[] = [
  {
    name: "supersedes",
    description: "This concept replaces the target: the inverse of superseded_by.",
    inverseOf: "superseded_by",
    source: "okf-god",
  },
  {
    name: "references",
    description: "This concept refers to the target for background or a definition.",
    uri: "http://purl.org/dc/terms/references",
    source: "okf-god",
  },
  {
    name: "depends_on",
    description: "This concept needs the target to hold or to work.",
    uri: "http://purl.org/dc/terms/requires",
    source: "okf-god",
  },
  {
    name: "derived_from",
    description: "This concept is derived from the target.",
    uri: "http://www.w3.org/ns/prov#wasDerivedFrom",
    source: "okf-god",
  },
  {
    name: "part_of",
    description: "This concept is part of the target.",
    uri: "http://purl.org/dc/terms/isPartOf",
    source: "okf-god",
  },
  {
    name: "has_part",
    description: "The target is part of this concept: the inverse of part_of.",
    inverseOf: "part_of",
    uri: "https://schema.org/hasPart",
    source: "okf-god",
  },
  {
    name: "supported_by",
    description: "The target provides evidence for this concept.",
    source: "okf-god",
  },
  {
    name: "contradicted_by",
    description:
      "The target disputes this concept. Both stay visible; nobody is picked as the winner.",
    symmetric: true,
    source: "okf-god",
  },
  {
    name: "qualified_by",
    description:
      "The target narrows this concept: a condition, scope or exception under which it holds.",
    source: "okf-god",
  },
  {
    name: "joins_with",
    description: "This concept joins the target on a shared key.",
    source: "okf-god",
  },
  {
    name: "related_to",
    description: "A generic association: the one symmetric escape hatch.",
    symmetric: true,
    uri: "http://purl.org/dc/terms/relation",
    source: "okf-god",
  },
];

export const DEFAULT_PREDICATES: readonly PredicateDef[] = [
  ...SPEC_PREDICATES,
  ...STARTER_PREDICATES,
];

/** Alias spellings (already normalized) → canonical name. */
export const PREDICATE_ALIASES: Readonly<Record<string, string>> = {
  is_part_of: "part_of",
  haspart: "has_part",
  derivedfrom: "derived_from",
  relatedto: "related_to",
  contradictedby: "contradicted_by",
  contested_by: "contradicted_by",
  contradicts: "contradicted_by",
  supportedby: "supported_by",
  qualifiedby: "qualified_by",
  joinswith: "joins_with",
  replaces: "supersedes",
  supersededby: "superseded_by",
};

const DEFAULT_PREFIXES: Readonly<Record<string, string>> = {
  dcterms: "http://purl.org/dc/terms/",
  schema: "https://schema.org/",
  prov: "http://www.w3.org/ns/prov#",
  skos: "http://www.w3.org/2004/02/skos/core#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  okf: "https://open-knowledge-format.github.io/okf/",
};

/**
 * Canonical spelling of a predicate name: lowercased, camelCase and `-`/
 * whitespace folded to `_`, then mapped through the alias table. Unknown
 * names keep their normalized spelling.
 */
export function normalizePredicate(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
  return PREDICATE_ALIASES[normalized] ?? normalized;
}

/** The default vocabulary: starter predicates plus standard CURIE prefixes. */
export function defaultVocabulary(): Vocabulary {
  return {
    predicates: new Map(DEFAULT_PREDICATES.map((predicate) => [predicate.name, predicate])),
    prefixes: new Map(Object.entries(DEFAULT_PREFIXES)),
  };
}

/** Look a predicate up after normalizing its spelling. */
export function lookupPredicate(vocabulary: Vocabulary, name: string): PredicateDef | undefined {
  return vocabulary.predicates.get(normalizePredicate(name));
}

/** True when the normalized name is declared in the vocabulary. */
export function isKnownPredicate(vocabulary: Vocabulary, name: string): boolean {
  const normalized = normalizePredicate(name);
  return normalized.length > 0 && vocabulary.predicates.has(normalized);
}

/** Predicates declared as the inverse of `name`, in declaration order. */
export function inversePredicates(vocabulary: Vocabulary, name: string): string[] {
  const canonical = normalizePredicate(name);
  return [...vocabulary.predicates.values()]
    .filter((predicate) => predicate.inverseOf === canonical)
    .map((predicate) => predicate.name);
}

/** Expand a CURIE (`dcterms:requires`) through the vocabulary's prefixes; undefined when unknown. */
export function expandCurie(vocabulary: Vocabulary, value: string): string | undefined {
  const match = /^([A-Za-z][\w-]*):([^\s]*)$/.exec(value.trim());
  if (!match) return undefined;
  const prefix = vocabulary.prefixes.get(match[1]!);
  if (!prefix) return undefined;
  return `${prefix}${match[2]}`;
}
