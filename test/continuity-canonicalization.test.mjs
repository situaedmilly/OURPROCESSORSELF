import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vectors from "../contracts/canonicalization-vectors.v1.json" with { type: "json" };
import { canonicalTransitionEventString } from "../src/continuity/transition-journal.mjs";

test("shared DATASELF canonicalization vectors remain exact", () => {
  for (const vector of vectors.vectors) {
    const canonical = canonicalTransitionEventString(vector.input);
    const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
    assert.equal(canonical, vector.canonical_utf8, vector.id);
    assert.equal(digest, vector.sha256, vector.id);
  }
});
