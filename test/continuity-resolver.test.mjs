import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolveContinuityEvidence } from "../src/continuity/resolver.mjs";

const bytes = Buffer.from("immutable-original-vm-artifact");
const digest = createHash("sha256").update(bytes).digest("hex");
const canonical = (value) => Array.isArray(value)
  ? value.map(canonical)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    : value;
function seal(event) {
  const { event_sha256: omitted, ...preimage } = event;
  return {
    ...event,
    event_sha256: createHash("sha256").update(JSON.stringify(canonical(preimage))).digest("hex"),
  };
}
const envelope = {
  schema: "ourdata.envelope.v1",
  envelope_id: "envelope:guest-disk-001",
  object_id: "object:guest-disk-001",
  reality_id: "OURSELF_RUNTIME",
  instance_id: "WINDOWS_ARM64_ORIGINAL",
  object_class: "EVIDENCE_ARTIFACT",
  payload: {
    media_type: "application/octet-stream",
    encoding: "identity",
    byte_count: bytes.length,
    sha256: digest,
    content_key: `sha256:${digest}`,
    locator: "fixture://guest-disk-001",
  },
  provenance: {
    origin_kind: "FOUNDER_AUTHORED",
    source_ref: "fixture://source",
    created_at: "2026-11-28T12:00:00Z",
    observed_at: "2026-11-28T12:00:00Z",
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
    journal_ref: "journal:guest-disk-001",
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
    observation_refs: ["observation:fixture"],
    witness_refs: [],
  },
  lifecycle: "INTEGRITY_VERIFIED",
};
const event = seal({
  schema: "ourdata.transition-event.v1",
  event_id: "event:guest-disk-001:create",
  transition_id: "transition:guest-disk-001:create",
  reality_id: envelope.reality_id,
  instance_id: envelope.instance_id,
  object_id: envelope.object_id,
  event_type: "PROPOSED",
  operation: "CREATE",
  journal_sequence: 0,
  previous_event_sha256: null,
  nonce: "a".repeat(64),
  target: {
    storage_adapter: "DATASELF",
    object_key: `sha256:${digest}`,
    envelope_id: envelope.envelope_id,
  },
  preimage: { expected_sha256: null, expected_object_sequence: 0 },
  result: { payload_sha256: null, envelope_sha256: null, object_sequence: null },
  authority: { authority_ref: null, admission_ref: null, capability: "data.create" },
  actor_id: "founder-proposal",
  occurred_at: "2026-11-28T12:00:00Z",
  evidence: { observation_refs: [], receipt_refs: [], witness_refs: [] },
  attestation_ref: null,
});
const profile = {
  components: [{
    component_id: "guest-disk-001",
    envelope_ref: envelope.envelope_id,
    payload_state: "INTEGRITY_VERIFIED",
    envelope_binding: {
      envelope_id: envelope.envelope_id,
      object_id: envelope.object_id,
      reality_id: envelope.reality_id,
      instance_id: envelope.instance_id,
      payload_sha256: digest,
      byte_count: bytes.length,
      content_key: `sha256:${digest}`,
      lifecycle: "INTEGRITY_VERIFIED",
      transition_event_refs: [event.event_id],
    },
  }],
};
const adapter = {
  resolveEnvelope: async (id) => id === envelope.envelope_id ? envelope : null,
  readPayload: async () => bytes,
  resolveTransitionEvent: async (id) => id === event.event_id ? event : null,
};

test("resolves schema-valid canonical envelope, exact bytes and transition references", async () => {
  const result = await resolveContinuityEvidence(profile, adapter);
  assert.equal(result.resolved, true, JSON.stringify(result.errors));
  assert.deepEqual(result.components, ["guest-disk-001"]);
  assert.ok(result.limitations.includes("TRANSITION_JOURNAL_COMPLETENESS_AND_HASH_CHAIN_NOT_VERIFIED"));
});

test("missing DATASELF envelope does not resolve", async () => {
  const result = await resolveContinuityEvidence(profile, { ...adapter, resolveEnvelope: async () => null });
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes("ENVELOPE_NOT_FOUND:guest-disk-001"));
});

test("payload bytes are hashed rather than trusting envelope declarations", async () => {
  const result = await resolveContinuityEvidence(profile, { ...adapter, readPayload: async () => Buffer.from("different bytes") });
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes("PAYLOAD_INTEGRITY_MISMATCH:guest-disk-001"));
});

test("unresolved transition reference blocks resolution", async () => {
  const result = await resolveContinuityEvidence(profile, { ...adapter, resolveTransitionEvent: async () => null });
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes(`TRANSITION_EVENT_NOT_FOUND:${event.event_id}`));
});

test("schema-invalid transition event cannot be resolved", async () => {
  const invalid = { ...event };
  delete invalid.actor_id;
  const result = await resolveContinuityEvidence(profile, { ...adapter, resolveTransitionEvent: async () => invalid });
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes(`TRANSITION_SCHEMA_INVALID:${event.event_id}`));
});

test("admitted authority is bound to the canonical transition operation, nonce, preimage, sequence and refs", async () => {
  const authority = {
    status: "ADMITTED",
    operation: "CREATE",
    target_reality: envelope.reality_id,
    target_instance_id: envelope.instance_id,
    preimage_sha256: null,
    expected_object_sequence: 0,
    nonce: event.nonce,
    authority_ref: "authority:create:guest-disk-001",
    admission_ref: "admission:create:guest-disk-001",
    capability: "data.create",
  };
  const admittedEvent = seal({
    ...event,
    event_type: "ADMITTED",
    authority: {
      authority_ref: authority.authority_ref,
      admission_ref: authority.admission_ref,
      capability: authority.capability,
    },
  });
  const authorizedProfile = {
    ...profile,
    recovery: { restore_authority: authority },
  };
  const result = await resolveContinuityEvidence(authorizedProfile, {
    ...adapter,
    resolveTransitionEvent: async (id) => id === admittedEvent.event_id ? admittedEvent : null,
  });
  assert.equal(result.resolved, true, JSON.stringify(result.errors));
});

test("authority reference binding respects PROPOSED, AUTHORIZED and ADMITTED journal phases", async () => {
  const authority = {
    status: "ADMITTED",
    operation: "CREATE",
    target_reality: envelope.reality_id,
    target_instance_id: envelope.instance_id,
    preimage_sha256: null,
    expected_object_sequence: 0,
    nonce: event.nonce,
    authority_ref: "authority:create:guest-disk-001",
    admission_ref: "admission:create:guest-disk-001",
    capability: "data.create",
  };
  const authorized = seal({
    ...event,
    event_id: "event:guest-disk-001:authorized",
    event_type: "AUTHORIZED",
    journal_sequence: 1,
    previous_event_sha256: event.event_sha256,
    authority: { authority_ref: authority.authority_ref, admission_ref: null, capability: authority.capability },
  });
  const admitted = seal({
    ...event,
    event_id: "event:guest-disk-001:admitted",
    event_type: "ADMITTED",
    journal_sequence: 2,
    previous_event_sha256: authorized.event_sha256,
    authority: { authority_ref: authority.authority_ref, admission_ref: authority.admission_ref, capability: authority.capability },
  });
  const authorizedProfile = {
    ...profile,
    recovery: { restore_authority: authority },
    components: [{
      ...profile.components[0],
      envelope_binding: {
        ...profile.components[0].envelope_binding,
        transition_event_refs: [event.event_id, authorized.event_id, admitted.event_id],
      },
    }],
  };
  const events = new Map([[event.event_id, event], [authorized.event_id, authorized], [admitted.event_id, admitted]]);
  const result = await resolveContinuityEvidence(authorizedProfile, {
    ...adapter,
    resolveTransitionEvent: async (id) => events.get(id) ?? null,
  });
  assert.equal(result.resolved, true, JSON.stringify(result.errors));
});

test("resolver rejects schema-valid transition authority substitution", async () => {
  const authority = {
    status: "ADMITTED",
    operation: "CREATE",
    target_reality: envelope.reality_id,
    target_instance_id: envelope.instance_id,
    preimage_sha256: null,
    expected_object_sequence: 0,
    nonce: "b".repeat(64),
    authority_ref: "authority:create:guest-disk-001",
    admission_ref: "admission:create:guest-disk-001",
    capability: "data.create",
  };
  const substituted = seal({
    ...event,
    event_type: "ADMITTED",
    operation: "UPDATE",
    nonce: "c".repeat(64),
    authority: {
      authority_ref: "authority:substituted",
      admission_ref: "admission:substituted",
      capability: "data.write",
    },
  });
  const result = await resolveContinuityEvidence({
    ...profile,
    recovery: { restore_authority: authority },
  }, {
    ...adapter,
    resolveTransitionEvent: async (id) => id === substituted.event_id ? substituted : null,
  });
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes("TRANSITION_OPERATION_AUTHORITY_MISMATCH:" + event.event_id));
  assert.ok(result.errors.includes("TRANSITION_NONCE_AUTHORITY_MISMATCH:" + event.event_id));
  assert.ok(result.errors.includes("TRANSITION_AUTHORITY_REFERENCE_MISMATCH:" + event.event_id));
  assert.ok(result.errors.includes("TRANSITION_ADMISSION_REFERENCE_MISMATCH:" + event.event_id));
  assert.ok(result.errors.includes("TRANSITION_CAPABILITY_AUTHORITY_MISMATCH:" + event.event_id));
});

test("missing read-only adapter fails closed", async () => {
  const result = await resolveContinuityEvidence(profile, {});
  assert.equal(result.resolved, false);
  assert.ok(result.errors.includes("READ_ONLY_DATASELF_ADAPTER_REQUIRED"));
});
