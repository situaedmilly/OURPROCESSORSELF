import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { reconcileCanonicalDataSelfReferences } from "../src/continuity/dataself-reconciliation.mjs";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function seal(event) {
  const { event_sha256: _digest, ...payload } = event;
  return { ...event, event_sha256: createHash("sha256").update(JSON.stringify(canonical(payload))).digest("hex") };
}
function fixture() {
  const bytes = Buffer.from("canonical-dataself-payload");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const envelope = {
    schema: "ourdata.envelope.v1",
    envelope_id: "envelope:restore-component:001",
    object_id: "object:restore-component:001",
    reality_id: "OURSELF_RECOVERY_R6",
    instance_id: "ORIGINAL_VM_RECOVERY",
    payload: { sha256: digest, byte_count: bytes.length, content_key: `sha256:${digest}` },
    lifecycle: "INTEGRITY_VERIFIED",
    verification: { integrity: "MATCH" },
    lineage: { sequence: 0, journal_ref: "journal:restore-component:001" },
  };
  const event = seal({
    schema: "ourdata.transition-event.v1",
    event_id: "event:restore-component:proposed",
    transition_id: "transition:restore-component:001",
    reality_id: envelope.reality_id,
    instance_id: envelope.instance_id,
    object_id: envelope.object_id,
    event_type: "PROPOSED",
    operation: "CREATE",
    journal_sequence: 0,
    previous_event_sha256: null,
    nonce: "a".repeat(64),
    target: { storage_adapter: "DATASELF", object_key: `sha256:${digest}`, envelope_id: envelope.envelope_id },
    preimage: { expected_sha256: null, expected_object_sequence: 0 },
    result: { payload_sha256: null, envelope_sha256: null, object_sequence: null },
    authority: { authority_ref: null, admission_ref: null, capability: "recovery.propose" },
    actor_id: "founder-proposal",
    occurred_at: "2026-11-30T12:00:00.000Z",
    evidence: { observation_refs: [], receipt_refs: [], witness_refs: [] },
    attestation_ref: null,
  });
  const profile = { components: [{
    component_id: "restore-component-001",
    envelope_binding: {
      envelope_id: envelope.envelope_id,
      object_id: envelope.object_id,
      reality_id: envelope.reality_id,
      instance_id: envelope.instance_id,
      payload_sha256: digest,
      byte_count: bytes.length,
      content_key: `sha256:${digest}`,
      journal_ref: envelope.lineage.journal_ref,
      transition_event_refs: [event.event_id],
    },
  }] };
  const adapter = {
    resolveEnvelope: async () => envelope,
    readPayload: async () => bytes,
    resolveJournal: async () => [event],
  };
  return { profile, envelope, event, adapter };
}

test("reconciles canonical envelope, raw payload bytes and complete DATASELF journal", async () => {
  const input = fixture();
  const result = await reconcileCanonicalDataSelfReferences(input.profile, input.adapter);
  assert.equal(result.reconciled, true, JSON.stringify(result.errors));
  assert.deepEqual(result.components, ["restore-component-001"]);
});

test("rejects journal reference absent from canonical event chain", async () => {
  const input = fixture();
  const profile = structuredClone(input.profile);
  profile.components[0].envelope_binding.transition_event_refs = ["event:missing"];
  const result = await reconcileCanonicalDataSelfReferences(profile, input.adapter);
  assert.equal(result.reconciled, false);
  assert.ok(result.errors.includes("TRANSITION_REFERENCE_ABSENT_FROM_CANONICAL_JOURNAL:event:missing"));
});

test("rejects envelope-to-journal reference divergence", async () => {
  const input = fixture();
  const profile = structuredClone(input.profile);
  profile.components[0].envelope_binding.journal_ref = "journal:substituted";
  const result = await reconcileCanonicalDataSelfReferences(profile, input.adapter);
  assert.equal(result.reconciled, false);
  assert.ok(result.errors.includes("ENVELOPE_JOURNAL_REFERENCE_MISMATCH:restore-component-001"));
});

test("rejects payload byte mismatch rather than trusting declarations", async () => {
  const input = fixture();
  const result = await reconcileCanonicalDataSelfReferences(input.profile, {
    ...input.adapter,
    readPayload: async () => Buffer.from("tampered payload"),
  });
  assert.equal(result.reconciled, false);
  assert.ok(result.errors.includes("CANONICAL_PAYLOAD_INTEGRITY_MISMATCH:restore-component-001"));
});


test("rejects duplicate transition references even when they resolve", async () => {
  const input = fixture();
  const profile = structuredClone(input.profile);
  profile.components[0].envelope_binding.transition_event_refs.push(input.event.event_id);
  const result = await reconcileCanonicalDataSelfReferences(profile, input.adapter);
  assert.equal(result.reconciled, false);
  assert.ok(result.errors.includes("CANONICAL_TRANSITION_EVENT_REFS_INVALID:restore-component-001"));
});

test("requires a read-only canonical DATASELF adapter", async () => {
  const result = await reconcileCanonicalDataSelfReferences(fixture().profile, {});
  assert.equal(result.reconciled, false);
  assert.ok(result.errors.includes("READ_ONLY_CANONICAL_DATASELF_ADAPTER_REQUIRED"));
});
