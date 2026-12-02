import { createHash } from "node:crypto";
import { validateDataSelfEnvelope, validateDataSelfTransitionEvent } from "./schema-validation.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Resolve continuity references against an admitted, read-only DATASELF adapter.
 * Full Draft 2020-12 validation is applied to every canonical envelope and transition event
 * before any declared identity or payload bytes are trusted.
 */
export async function resolveContinuityEvidence(profile, adapter) {
  const errors = [];
  const resolved = [];
  if (!adapter || typeof adapter.resolveEnvelope !== "function" ||
      typeof adapter.readPayload !== "function" ||
      typeof adapter.resolveTransitionEvent !== "function") {
    return Object.freeze({ resolved: false, errors: Object.freeze(["READ_ONLY_DATASELF_ADAPTER_REQUIRED"]), components: Object.freeze([]) });
  }

  for (const component of profile?.components ?? []) {
    const binding = component?.envelope_binding;
    if (!binding) {
      errors.push(`ENVELOPE_BINDING_ABSENT:${component?.component_id ?? "UNKNOWN"}`);
      continue;
    }
    let envelope;
    try { envelope = await adapter.resolveEnvelope(binding.envelope_id); }
    catch { errors.push(`ENVELOPE_LOOKUP_FAILED:${component.component_id}`); continue; }
    if (!envelope) {
      errors.push(`ENVELOPE_NOT_FOUND:${component.component_id}`);
      continue;
    }
    const envelopeSchema = validateDataSelfEnvelope(envelope);
    if (!envelopeSchema.valid) {
      errors.push(`ENVELOPE_SCHEMA_INVALID:${component.component_id}`);
      for (const issue of envelopeSchema.errors) errors.push(`ENVELOPE_SCHEMA:${component.component_id}:${issue.instancePath || "/"}:${issue.keyword}`);
      continue;
    }
    for (const field of ["envelope_id", "object_id", "reality_id", "instance_id"]) {
      if (envelope[field] !== binding[field]) errors.push(`ENVELOPE_${field.toUpperCase()}_MISMATCH:${component.component_id}`);
    }
    const payload = envelope.payload;
    if (!payload || payload.sha256 !== binding.payload_sha256 ||
        payload.byte_count !== binding.byte_count ||
        payload.content_key !== binding.content_key) {
      errors.push(`ENVELOPE_PAYLOAD_DECLARATION_MISMATCH:${component.component_id}`);
    }
    if (envelope.lifecycle !== binding.lifecycle) errors.push(`ENVELOPE_LIFECYCLE_MISMATCH:${component.component_id}`);
    if (envelope.lifecycle !== "INTEGRITY_VERIFIED" || envelope.verification?.integrity !== "MATCH") {
      errors.push(`ENVELOPE_NOT_INTEGRITY_VERIFIED:${component.component_id}`);
    }

    let bytes;
    try { bytes = await adapter.readPayload(envelope); }
    catch { errors.push(`PAYLOAD_READ_FAILED:${component.component_id}`); continue; }
    if (!(bytes instanceof Uint8Array)) {
      errors.push(`PAYLOAD_BYTES_UNAVAILABLE:${component.component_id}`);
      continue;
    }
    const digest = sha256(bytes);
    if (bytes.byteLength !== binding.byte_count || digest !== binding.payload_sha256) {
      errors.push(`PAYLOAD_INTEGRITY_MISMATCH:${component.component_id}`);
    }

    for (const eventId of binding.transition_event_refs ?? []) {
      let event;
      try { event = await adapter.resolveTransitionEvent(eventId); }
      catch { errors.push(`TRANSITION_LOOKUP_FAILED:${eventId}`); continue; }
      if (!event) {
        errors.push(`TRANSITION_EVENT_NOT_FOUND:${eventId}`);
        continue;
      }
      const eventSchema = validateDataSelfTransitionEvent(event);
      if (!eventSchema.valid) {
        errors.push(`TRANSITION_SCHEMA_INVALID:${eventId}`);
        for (const issue of eventSchema.errors) errors.push(`TRANSITION_SCHEMA:${eventId}:${issue.instancePath || "/"}:${issue.keyword}`);
        continue;
      }
      if (event.event_id !== eventId || event.object_id !== binding.object_id ||
          event.reality_id !== binding.reality_id || event.instance_id !== binding.instance_id ||
          event.target?.envelope_id !== binding.envelope_id) {
        errors.push(`TRANSITION_EVENT_BINDING_MISMATCH:${eventId}`);
      }
      const authority = profile?.recovery?.restore_authority;
      if (authority?.status === "ADMITTED") {
        if (event.operation !== authority.operation) errors.push(`TRANSITION_OPERATION_AUTHORITY_MISMATCH:${eventId}`);
        if (event.nonce !== authority.nonce) errors.push(`TRANSITION_NONCE_AUTHORITY_MISMATCH:${eventId}`);
        if (event.preimage?.expected_sha256 !== authority.preimage_sha256) errors.push(`TRANSITION_PREIMAGE_AUTHORITY_MISMATCH:${eventId}`);
        if (event.preimage?.expected_object_sequence !== authority.expected_object_sequence) errors.push(`TRANSITION_SEQUENCE_AUTHORITY_MISMATCH:${eventId}`);
        if (event.reality_id !== authority.target_reality) errors.push(`TRANSITION_TARGET_REALITY_AUTHORITY_MISMATCH:${eventId}`);
        if (event.instance_id !== authority.target_instance_id) errors.push(`TRANSITION_TARGET_INSTANCE_AUTHORITY_MISMATCH:${eventId}`);
        // Journal phases intentionally acquire authority/admission at different points.
        // PROPOSED carries neither; AUTHORIZED carries authority only; ADMITTED and
        // subsequent positive phases carry both. Compare only when the event binds a ref.
        if (event.authority?.authority_ref != null &&
            event.authority.authority_ref !== authority.authority_ref) {
          errors.push(`TRANSITION_AUTHORITY_REFERENCE_MISMATCH:${eventId}`);
        }
        if (event.authority?.admission_ref != null &&
            event.authority.admission_ref !== authority.admission_ref) {
          errors.push(`TRANSITION_ADMISSION_REFERENCE_MISMATCH:${eventId}`);
        }
        if (event.authority?.capability !== authority.capability) errors.push(`TRANSITION_CAPABILITY_AUTHORITY_MISMATCH:${eventId}`);
      }
    }
    resolved.push(component.component_id);
  }

  return Object.freeze({
    resolved: errors.length === 0 && resolved.length === (profile?.components?.length ?? -1),
    errors: Object.freeze([...new Set(errors)]),
    components: Object.freeze(resolved),
    limitations: Object.freeze([
      "TRANSITION_JOURNAL_COMPLETENESS_AND_HASH_CHAIN_NOT_VERIFIED",
      "AUTHORITY_AND_ADMISSION_REFERENCES_NOT_RESOLVED",
      "INDEPENDENT_CUSTODY_NOT_VERIFIED",
      "WITNESS_INDEPENDENCE_NOT_VERIFIED",
    ]),
  });
}
