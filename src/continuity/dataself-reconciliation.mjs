import { createHash } from "node:crypto";
import { verifyTransitionJournal } from "./transition-journal.mjs";
import { canonicalSha256 } from "./restore-authority.mjs";

/**
 * Reconciles profile references against canonical DATASELF envelopes and complete journals.
 * Adapter is read-only: resolveEnvelope(id), readPayload(envelope), resolveJournal(journalRef).
 */
export async function reconcileCanonicalDataSelfReferences(profile, adapter) {
  const errors = [];
  const reconciled = [];
  if (!adapter || typeof adapter.resolveEnvelope !== "function" ||
      typeof adapter.readPayload !== "function" || typeof adapter.resolveJournal !== "function") {
    return Object.freeze({
      reconciled: false,
      errors: Object.freeze(["READ_ONLY_CANONICAL_DATASELF_ADAPTER_REQUIRED"]),
      components: Object.freeze([]),
    });
  }
  const components = profile?.components;
  if (!Array.isArray(components) || components.length === 0) {
    return Object.freeze({ reconciled: false, errors: Object.freeze(["CONTINUITY_COMPONENTS_REQUIRED"]), components: Object.freeze([]) });
  }

  for (const component of components) {
    const id = component?.component_id ?? "UNKNOWN";
    const binding = component?.envelope_binding;
    if (!binding?.envelope_id || !binding?.journal_ref) {
      errors.push(`CANONICAL_ENVELOPE_AND_JOURNAL_REFS_REQUIRED:${id}`);
      continue;
    }
    let envelope;
    try { envelope = await adapter.resolveEnvelope(binding.envelope_id); }
    catch { errors.push(`CANONICAL_ENVELOPE_LOOKUP_FAILED:${id}`); continue; }
    if (!envelope) {
      errors.push(`CANONICAL_ENVELOPE_NOT_FOUND:${id}`);
      continue;
    }
    if (envelope.schema !== "ourdata.envelope.v1" ||
        envelope.envelope_id !== binding.envelope_id ||
        envelope.object_id !== binding.object_id ||
        envelope.reality_id !== binding.reality_id ||
        envelope.instance_id !== binding.instance_id) {
      errors.push(`CANONICAL_ENVELOPE_IDENTITY_MISMATCH:${id}`);
    }
    if (envelope.lineage?.journal_ref !== binding.journal_ref) errors.push(`ENVELOPE_JOURNAL_REFERENCE_MISMATCH:${id}`);
    if (envelope.lifecycle !== "INTEGRITY_VERIFIED" || envelope.verification?.integrity !== "MATCH") errors.push(`CANONICAL_ENVELOPE_NOT_INTEGRITY_VERIFIED:${id}`);
    if (envelope.payload?.sha256 !== binding.payload_sha256 ||
        envelope.payload?.byte_count !== binding.byte_count ||
        envelope.payload?.content_key !== binding.content_key) {
      errors.push(`CANONICAL_ENVELOPE_PAYLOAD_DECLARATION_MISMATCH:${id}`);
    }
    let payload;
    try { payload = await adapter.readPayload(envelope); }
    catch { errors.push(`CANONICAL_PAYLOAD_READ_FAILED:${id}`); continue; }
    const payloadDigest = payload instanceof Uint8Array ? createHash("sha256").update(payload).digest("hex") : null;
    if (!(payload instanceof Uint8Array) || payload.byteLength !== binding.byte_count ||
        payloadDigest !== binding.payload_sha256) errors.push(`CANONICAL_PAYLOAD_INTEGRITY_MISMATCH:${id}`);

    let journal;
    try { journal = await adapter.resolveJournal(binding.journal_ref); }
    catch { errors.push(`CANONICAL_JOURNAL_LOOKUP_FAILED:${id}`); continue; }
    const journalEvents = Array.isArray(journal) ? journal : journal?.events;
    const journalCheck = verifyTransitionJournal(journalEvents);
    if (!journalCheck.valid) {
      errors.push(`CANONICAL_JOURNAL_INVALID:${id}`);
      for (const error of journalCheck.errors) errors.push(`JOURNAL:${error}`);
      continue;
    }
    const refs = binding.transition_event_refs;
    if (!Array.isArray(refs) || refs.length === 0) {
      errors.push(`CANONICAL_TRANSITION_EVENT_REFS_REQUIRED:${id}`);
      continue;
    }
    if (refs.some((ref) => typeof ref !== "string" || !ref.trim()) || new Set(refs).size !== refs.length) {
      errors.push(`CANONICAL_TRANSITION_EVENT_REFS_INVALID:${id}`);
      continue;
    }
    for (const event of journalEvents) {
      if (event.object_id !== binding.object_id || event.reality_id !== binding.reality_id ||
          event.instance_id !== binding.instance_id) errors.push(`CANONICAL_JOURNAL_OBJECT_SCOPE_MISMATCH:${id}`);
    }
    const byId = new Map(journalEvents.map((event) => [event.event_id, event]));
    const referenced = [];
    for (const eventId of refs) {
      const event = byId.get(eventId);
      if (!event) {
        errors.push(`TRANSITION_REFERENCE_ABSENT_FROM_CANONICAL_JOURNAL:${eventId}`);
        continue;
      }
      if (event.object_id !== binding.object_id || event.reality_id !== binding.reality_id ||
          event.instance_id !== binding.instance_id || event.target?.envelope_id !== binding.envelope_id) {
        errors.push(`TRANSITION_REFERENCE_IDENTITY_MISMATCH:${eventId}`);
      }
      referenced.push(event);
    }
    if (referenced.some((event, index) => index > 0 && event.journal_sequence <= referenced[index - 1].journal_sequence)) {
      errors.push(`TRANSITION_REFERENCES_NOT_IN_JOURNAL_ORDER:${id}`);
    }
    const latest = referenced.at(-1);
    if (latest?.result?.object_sequence !== null && latest?.result?.object_sequence !== undefined &&
        envelope.lineage?.sequence !== latest.result.object_sequence) {
      errors.push(`ENVELOPE_SEQUENCE_JOURNAL_MISMATCH:${id}`);
    }
    if (latest?.result?.envelope_sha256) {
      const envelopeDigest = canonicalSha256(envelope);
      if (latest.result.envelope_sha256 !== envelopeDigest) errors.push(`ENVELOPE_DIGEST_JOURNAL_MISMATCH:${id}`);
    }
    reconciled.push(id);
  }

  return Object.freeze({
    reconciled: errors.length === 0 && reconciled.length === components.length,
    errors: Object.freeze([...new Set(errors)]),
    components: Object.freeze(reconciled),
    limitations: Object.freeze([
      "JOURNAL_VERIFICATION_IS_LOCAL_READ_ONLY_EVIDENCE",
      "PERSISTENT_CUSTODY_AND_REPLICA_INDEPENDENCE_NOT_ESTABLISHED",
      "AUTHORITY_AND_ADMISSION_VERIFICATION_REMAINS_SEPARATE",
      "RECONCILIATION_DOES_NOT_GRANT_ACTUATION",
    ]),
  });
}
