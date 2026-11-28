import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREDICATES,
  defaultVocabulary,
  inversePredicates,
  isKnownPredicate,
  lookupPredicate,
  normalizePredicate,
} from "../src/vocabulary.ts";

describe("normalizePredicate", () => {
  it("canonicalizes spelling: case, separators, camelCase", () => {
    expect(normalizePredicate("Depends_On")).toBe("depends_on");
    expect(normalizePredicate("dependsOn")).toBe("depends_on");
    expect(normalizePredicate("depends-on")).toBe("depends_on");
    expect(normalizePredicate("  joins-with ")).toBe("joins_with");
  });

  it("maps alias spellings onto the canonical predicate", () => {
    expect(normalizePredicate("isPartOf")).toBe("part_of");
    expect(normalizePredicate("derivedFrom")).toBe("derived_from");
    expect(normalizePredicate("relatedTo")).toBe("related_to");
    expect(normalizePredicate("contradicts")).toBe("contradicted_by");
    expect(normalizePredicate("contested_by")).toBe("contradicted_by");
    expect(normalizePredicate("replaces")).toBe("supersedes");
    expect(normalizePredicate("supersededBy")).toBe("superseded_by");
  });

  it("keeps a name that names its own direction (supersedes is not an alias of superseded_by)", () => {
    expect(normalizePredicate("supersedes")).toBe("supersedes");
  });

  it("keeps unknown predicates as written, only normalized in spelling", () => {
    expect(normalizePredicate("feeds_into")).toBe("feeds_into");
    expect(normalizePredicate("MadeUp")).toBe("made_up");
  });

  it("never throws on odd input", () => {
    expect(normalizePredicate("")).toBe("");
    expect(normalizePredicate("::")).toBe("::");
    expect(normalizePredicate("àé-ïö")).toBe("àé_ïö");
  });
});

describe("default vocabulary", () => {
  it("declares the starter predicates with a description and a direction", () => {
    const vocab = defaultVocabulary();
    for (const name of [
      "references",
      "depends_on",
      "derived_from",
      "part_of",
      "supported_by",
      "contradicted_by",
      "qualified_by",
      "related_to",
      "superseded_by",
      "source",
    ]) {
      expect(lookupPredicate(vocab, name)?.description.length, name).toBeGreaterThan(10);
    }
    expect(lookupPredicate(vocab, "related_to")?.symmetric).toBe(true);
    expect(lookupPredicate(vocab, "contradicted_by")?.symmetric).toBe(true);
    expect(lookupPredicate(vocab, "depends_on")?.symmetric).toBeUndefined();
    expect(lookupPredicate(vocab, "supersedes")?.inverseOf).toBe("superseded_by");
    expect(lookupPredicate(vocab, "has_part")?.inverseOf).toBe("part_of");
    expect(lookupPredicate(vocab, "depends_on")?.uri).toBe("http://purl.org/dc/terms/requires");
    expect(lookupPredicate(vocab, "superseded_by")?.source).toBe("okf-v0.3");
  });

  it("answers known-predicate questions after normalization", () => {
    expect(isKnownPredicate(defaultVocabulary(), "dependsOn")).toBe(true);
    expect(isKnownPredicate(defaultVocabulary(), "feeds_into")).toBe(false);
    expect(isKnownPredicate(defaultVocabulary(), "")).toBe(false);
  });

  it("lists the predicates declared as the inverse of another", () => {
    expect(inversePredicates(defaultVocabulary(), "superseded_by")).toEqual(["supersedes"]);
    expect(inversePredicates(defaultVocabulary(), "part_of")).toEqual(["has_part"]);
    expect(inversePredicates(defaultVocabulary(), "references")).toEqual([]);
  });

  it("has unique names and non-empty descriptions", () => {
    const names = DEFAULT_PREDICATES.map((predicate) => predicate.name);
    expect(new Set(names).size).toBe(names.length);
    for (const predicate of DEFAULT_PREDICATES) {
      expect(predicate.description.trim().length).toBeGreaterThan(10);
    }
  });

  it("ships the standard CURIE prefixes for grounding", () => {
    const vocab = defaultVocabulary();
    expect(vocab.prefixes.get("dcterms")).toBe("http://purl.org/dc/terms/");
    expect(vocab.prefixes.get("schema")).toBe("https://schema.org/");
    expect(vocab.prefixes.get("prov")).toBe("http://www.w3.org/ns/prov#");
  });
});
