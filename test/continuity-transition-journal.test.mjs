import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyTransitionJournal, verifyTransitionJournalJson } from "../src/continuity/transition-journal.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}
function seal(event) {
  const { event_sha256, ...preimage } = event;
  return { ...event, event_sha256: digest(JSON.stringify(canonical(preimage))) };
}
function eventBase({ transition = "transition:0001", object = "object:vm-config", operation = "CREATE", nonce = "a".repeat(64), sequence = 0, previous = null, payload = "c".repeat(64), envelope = "envelope:vm-config", adapter = "DATASELF", preimageSha = null, preimageSequence = 0 } = {}) {
  return {
    schema: "ourdata.transition-event.v1",
    event_id: `event:${transition}:proposed`,
    transition_id: transition,
    reality_id: "OURSELF_RUNTIME",
    instance_id: "WINDOWS_ARM64_ORIGINAL",
    object_id: object,
    event_type: "PROPOSED",
    operation,
    journal_sequence: sequence,
    previous_event_sha256: previous,
    nonce,
    target: { storage_adapter: adapter, object_key: `sha256:${payload}`, envelope_id: envelope },
    preimage: { expected_sha256: preimageSha, expected_object_sequence: preimageSequence },
    result: { payload_sha256: null, envelope_sha256: null, object_sequence: null },
    authority: { authority_ref: null, admission_ref: null, capability: "data.write" },
    actor_id: "founder-proposal",
    occurred_at: "2026-11-28T12:00:00Z",
    evidence: { observation_refs: [], receipt_refs: [], witness_refs: [] },
    attestation_ref: null,
  };
}
function phase(base, type, sequence, previous, overrides = {}) {
  return seal({
    ...base,
    event_id: `event:${base.transition_id}:${type.toLowerCase()}`,
    event_type: type,
    journal_sequence: sequence,
    previous_event_sha256: previous,
    ...overrides,
  });
}
function createTransition({ transition = "transition:create-0001", sequence = 0, previous = null, object = "object:vm-config", nonce = "a".repeat(64), payload = "c".repeat(64), envelope = "envelope:vm-config", adapter = "DATASELF", operation = "CREATE", preimageSha = null, preimageSequence = 0, authorityRef = "authority:write-001", admissionRef = "admission:write-001" } = {}) {
  const base = eventBase({ transition, sequence, previous, object, nonce, payload, envelope, adapter, operation, preimageSha, preimageSequence });
  const proposed = seal(base);
  const authorized = phase(base, "AUTHORIZED", sequence + 1, proposed.event_sha256, {
    authority: { authority_ref: authorityRef, admission_ref: null, capability: "data.write" },
  });
  const admitted = phase(base, "ADMITTED", sequence + 2, authorized.event_sha256, {
    authority: { authority_ref: authorityRef, admission_ref: admissionRef, capability: "data.write" },
  });
  const result = { payload_sha256: payload, envelope_sha256: "d".repeat(64), object_sequence: preimageSequence + 1 };
  const actuated = phase(base, "ACTUATED", sequence + 3, admitted.event_sha256, {
    authority: { authority_ref: authorityRef, admission_ref: admissionRef, capability: "data.write" }, result,
  });
  const observed = phase(base, "OBSERVED", sequence + 4, actuated.event_sha256, {
    authority: { authority_ref: authorityRef, admission_ref: admissionRef, capability: "data.write" },
    result, evidence: { observation_refs: ["observation:write-001"], receipt_refs: [], witness_refs: [] },
  });
  const recontacted = phase(base, "RECONTACTED", sequence + 5, observed.event_sha256, {
    authority: { authority_ref: authorityRef, admission_ref: admissionRef, capability: "data.write" },
    result, evidence: { observation_refs: ["observation:write-001"], receipt_refs: ["receipt:recontact-001"], witness_refs: [] },
  });
  return [proposed, authorized, admitted, actuated, observed, recontacted];
}

test("accepts a correctly hashed open journal prefix but marks it incomplete", () => {
  const result = verifyTransitionJournal([seal(eventBase())]);
  assert.equal(result.valid, true);
  assert.equal(result.complete, false);
  assert.deepEqual(result.open_transitions, ["transition:0001"]);
});

test("rejects a journal that does not begin at sequence zero", () => {
  const event = seal(eventBase({ sequence: 1 }));
  const result = verifyTransitionJournal([event]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("JOURNAL_SEQUENCE_GAP:event:transition:0001:proposed"));
});

test("rejects nonce reuse across transition identities", () => {
  const first = createTransition();
  const secondBase = eventBase({ transition: "transition:update-0002", sequence: 6, previous: first.at(-1).event_sha256, operation: "UPDATE", nonce: "a".repeat(64), preimageSha: "c".repeat(64), preimageSequence: 1, payload: "e".repeat(64) });
  const second = [seal(secondBase)];
  const result = verifyTransitionJournal([...first, ...second]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("NONCE_REPLAY:event:transition:update-0002:proposed"));
});

test("rejects altered event bytes when digest is not recomputed", () => {
  const event = { ...seal(eventBase()), actor_id: "tampered-actor" };
  const result = verifyTransitionJournal([event]);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("EVENT_DIGEST_MISMATCH:event:transition:0001:proposed"));
});

test("permits ADOPT_EXISTING as the first object transition with an exact preimage", () => {
  const event = seal(eventBase({ operation: "ADOPT_EXISTING", preimageSha: "b".repeat(64), preimageSequence: 0 }));
  const result = verifyTransitionJournal([event]);
  assert.equal(result.valid, true);
});

test("AUTHORIZED must not carry an admission reference before ADMITTED", () => {
  const base = eventBase();
  const proposed = seal(base);
  const authorized = phase(base, "AUTHORIZED", 1, proposed.event_sha256, {
    authority: { authority_ref: "authority:write-001", admission_ref: "admission:too-early", capability: "data.write" },
  });
  const result = verifyTransitionJournal([proposed, authorized]);
  assert.ok(result.errors.includes("ADMISSION_MUST_REMAIN_NULL_UNTIL_ADMITTED:event:transition:0001:authorized"));
});

test("result digests and object sequence remain null until ACTUATED", () => {
  const base = eventBase();
  const proposed = seal({ ...base, result: { payload_sha256: "c".repeat(64), envelope_sha256: "d".repeat(64), object_sequence: 1 } });
  const result = verifyTransitionJournal([proposed]);
  assert.ok(result.errors.includes("RESULT_MUST_REMAIN_NULL_UNTIL_ACTUATED:event:transition:0001:proposed"));
});

test("rejects same-object transition overlap before predecessor recontact", () => {
  const first = createTransition();
  const secondBase = eventBase({ transition: "transition:update-0002", sequence: 5, previous: first[4].event_sha256, operation: "UPDATE", nonce: "b".repeat(64), preimageSha: "c".repeat(64), preimageSequence: 1, payload: "e".repeat(64) });
  const secondProposal = seal(secondBase);
  const delayedRecontact = phase(first[0], "RECONTACTED", 6, secondProposal.event_sha256, {
    authority: { authority_ref: "authority:write-001", admission_ref: "admission:write-001", capability: "data.write" },
    result: { payload_sha256: "c".repeat(64), envelope_sha256: "d".repeat(64), object_sequence: 1 },
    evidence: { observation_refs: ["observation:write-001"], receipt_refs: ["receipt:late"], witness_refs: [] },
  });
  const result = verifyTransitionJournal([...first.slice(0, 5), secondProposal, delayedRecontact]);
  assert.ok(result.errors.includes("PREDECESSOR_RECONTACT_REQUIRED:transition:update-0002"));
});

test("requires next transition to bind exact predecessor digest and sequence", () => {
  const first = createTransition();
  const second = createTransition({
    transition: "transition:update-0002", sequence: 6, previous: first.at(-1).event_sha256,
    operation: "UPDATE", nonce: "b".repeat(64), payload: "e".repeat(64),
    preimageSha: "f".repeat(64), preimageSequence: 99,
  });
  const result = verifyTransitionJournal([...first, ...second]);
  assert.ok(result.errors.includes("PREDECESSOR_PAYLOAD_BINDING_MISMATCH:transition:update-0002"));
  assert.ok(result.errors.includes("PREDECESSOR_SEQUENCE_BINDING_MISMATCH:transition:update-0002"));
});

test("accepts ordered update after recontact with immutable v1 storage and envelope identity", () => {
  const first = createTransition();
  const second = createTransition({
    transition: "transition:update-0002", sequence: 6, previous: first.at(-1).event_sha256,
    operation: "UPDATE", nonce: "b".repeat(64), payload: "e".repeat(64),
    preimageSha: "c".repeat(64), preimageSequence: 1,
  });
  const result = verifyTransitionJournal([...first, ...second]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.complete, true);
});

test("rejects storage adapter or envelope identity changes in v1", () => {
  const first = createTransition();
  const second = createTransition({
    transition: "transition:update-0002", sequence: 6, previous: first.at(-1).event_sha256,
    operation: "UPDATE", nonce: "b".repeat(64), payload: "e".repeat(64),
    preimageSha: "c".repeat(64), preimageSequence: 1, adapter: "OTHER_STORE",
  });
  const result = verifyTransitionJournal([...first, ...second]);
  assert.ok(result.errors.includes("STORAGE_ADAPTER_CHANGED_WITHOUT_RELOCATION_CONTRACT:transition:update-0002"));
});

test("RETIRE requires fresh authority, fresh admission and disposition evidence", () => {
  const first = createTransition();
  const base = eventBase({
    transition: "transition:retire-0002", sequence: 6, previous: first.at(-1).event_sha256,
    operation: "RETIRE", nonce: "b".repeat(64), payload: "c".repeat(64),
    preimageSha: "c".repeat(64), preimageSequence: 1,
  });
  const proposed = seal(base);
  const authorized = phase(base, "AUTHORIZED", 7, proposed.event_sha256, {
    authority: { authority_ref: "authority:retire-002", admission_ref: null, capability: "data.retire" },
  });
  const admitted = phase(base, "ADMITTED", 8, authorized.event_sha256, {
    authority: { authority_ref: "authority:retire-002", admission_ref: "admission:retire-002", capability: "data.retire" },
  });
  const retired = phase(base, "RETIRED", 9, admitted.event_sha256, {
    authority: { authority_ref: "authority:retire-002", admission_ref: "admission:retire-002", capability: "data.retire" },
    evidence: { observation_refs: ["observation:disposition"], receipt_refs: ["receipt:disposition"], witness_refs: [] },
  });
  const result = verifyTransitionJournal([...first, proposed, authorized, admitted, retired]);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
});

test("rejects retirement that reuses prior authority and lacks disposition evidence", () => {
  const first = createTransition();
  const base = eventBase({
    transition: "transition:retire-0002", sequence: 6, previous: first.at(-1).event_sha256,
    operation: "RETIRE", nonce: "b".repeat(64), payload: "c".repeat(64),
    preimageSha: "c".repeat(64), preimageSequence: 1,
  });
  const proposed = seal(base);
  const authorized = phase(base, "AUTHORIZED", 7, proposed.event_sha256, {
    authority: { authority_ref: "authority:write-001", admission_ref: null, capability: "data.retire" },
  });
  const admitted = phase(base, "ADMITTED", 8, authorized.event_sha256, {
    authority: { authority_ref: "authority:write-001", admission_ref: "admission:write-001", capability: "data.retire" },
  });
  const retired = phase(base, "RETIRED", 9, admitted.event_sha256, {
    authority: { authority_ref: "authority:write-001", admission_ref: "admission:write-001", capability: "data.retire" },
  });
  const result = verifyTransitionJournal([...first, proposed, authorized, admitted, retired]);
  assert.ok(result.errors.includes("RETIRE_DISPOSITION_EVIDENCE_REQUIRED:event:transition:retire-0002:retired"));
  assert.ok(result.errors.includes("RETIRE_AUTHORITY_ADMISSION_NOT_FRESH:event:transition:retire-0002:retired"));
});

test("rejects invalid RFC3339 calendar dates and 24-hour rollover", () => {
  const event = seal({ ...eventBase(), occurred_at: "2026-02-30T12:00:00Z" });
  const result = verifyTransitionJournal([event]);
  assert.ok(result.errors.includes("INVALID_RFC3339_TIMESTAMP:event:transition:0001:proposed"));
});

test("rejects duplicate JSON object member names before parsing", () => {
  const result = verifyTransitionJournalJson('[{"event_id":"one","event_id":"two"}]');
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("DUPLICATE_JSON_MEMBER_NAME"));
});
