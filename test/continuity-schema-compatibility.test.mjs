import test from "node:test";
import assert from "node:assert/strict";
import {
  validateDataSelfEnvelope,
  validateDataSelfTransitionEvent,
} from "../src/continuity/schema-validation.mjs";

const digest = "a".repeat(64);
function envelope(byteCount) {
  return {
    schema: "ourdata.envelope.v1",
    envelope_id: "envelope:safe-integer:001",
    object_id: "object:safe-integer:001",
    reality_id: "OURSELF_RUNTIME",
    instance_id: "TEST_INSTANCE_001",
    object_class: "EVIDENCE_ARTIFACT",
    payload: {
      media_type: "application/octet-stream",
      encoding: "identity",
      byte_count: byteCount,
      sha256: digest,
      content_key: `sha256:${digest}`,
      locator: "fixture://safe-integer",
    },
    provenance: {
      origin_kind: "FOUNDER_AUTHORED",
      source_ref: "fixture://safe-integer",
      created_at: "2026-12-02T12:00:00Z",
      observed_at: "2026-12-02T12:00:00Z",
    },
    jurisdiction: {
      governing_reality: "OURSELF_RUNTIME",
      data_classification: "INTERNAL",
      allowed_processors: ["OURPROCESSORSELF"],
    },
    custody: {
      storage_adapter: "DATASELF",
      custodian_refs: ["FOUNDER_CUSTODY"],
      replica_refs: [],
      independent_custody: false,
      independence_evidence_refs: [],
    },
    lineage: {
      sequence: 0,
      predecessor_envelope_id: null,
      predecessor_sha256: null,
      journal_ref: "journal:safe-integer:001",
    },
    authority: {
      authority_ref: null,
      admission_ref: null,
      capability: "data.create",
      decision_state: "NOT_REQUESTED",
    },
    verification: {
      integrity: "MATCH",
      observed: true,
      persisted: false,
      recontact: "NOT_TESTED",
      witness: "NONE",
      receipt_refs: [],
      observation_refs: [],
      witness_refs: [],
    },
    lifecycle: "INTEGRITY_VERIFIED",
  };
}
function transition(sequence, expectedSequence) {
  return {
    schema: "ourdata.transition-event.v1",
    event_id: "event:safe-integer:001",
    transition_id: "transition:safe-integer:001",
    reality_id: "OURSELF_RUNTIME",
    instance_id: "TEST_INSTANCE_001",
    object_id: "object:safe-integer:001",
    event_type: "PROPOSED",
    operation: "CREATE",
    journal_sequence: sequence,
    previous_event_sha256: null,
    nonce: "b".repeat(64),
    target: {
      storage_adapter: "DATASELF",
      object_key: `sha256:${digest}`,
      envelope_id: "envelope:safe-integer:001",
    },
    preimage: { expected_sha256: null, expected_object_sequence: expectedSequence },
    result: { payload_sha256: null, envelope_sha256: null, object_sequence: null },
    authority: { authority_ref: null, admission_ref: null, capability: "data.create" },
    actor_id: "test-actor",
    occurred_at: "2026-12-02T12:00:00Z",
    evidence: { observation_refs: [], receipt_refs: [], witness_refs: [] },
    attestation_ref: null,
    event_sha256: digest,
  };
}

test("canonical envelope schema rejects byte counts above JavaScript safe integer", () => {
  assert.equal(validateDataSelfEnvelope(envelope(Number.MAX_SAFE_INTEGER)).valid, true);
  assert.equal(validateDataSelfEnvelope(envelope(Number.MAX_SAFE_INTEGER + 1)).valid, false);
});

test("canonical transition schema rejects unsafe journal and preimage sequences", () => {
  assert.equal(validateDataSelfTransitionEvent(transition(0, 0)).valid, true);
  assert.equal(validateDataSelfTransitionEvent(transition(Number.MAX_SAFE_INTEGER + 1, 0)).valid, false);
  assert.equal(validateDataSelfTransitionEvent(transition(0, Number.MAX_SAFE_INTEGER + 1)).valid, false);
});
