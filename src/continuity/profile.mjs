import { validateContinuityProfileSchema } from "./schema-validation.mjs";

const REQUIRED_RESTORE_ROLES = [
  "VM_CONFIGURATION", "GUEST_DISK", "QEMU_RUNTIME", "FIRMWARE_CODE",
  "FIRMWARE_VARIABLES", "DEPENDENCY_LOCK", "PRESERVATION_COPY",
];
const SHA256 = /^[a-f0-9]{64}$/;

/** Strict DATASELF-schema validation plus non-schema cross-reference checks. */
export function validateContinuityProfile(profile) {
  const blockers = [];
  const errors = [];
  if (!isRecord(profile)) {
    return Object.freeze({
      valid: false,
      errors: Object.freeze(["PROFILE_NOT_OBJECT"]),
      restore_gate: Object.freeze({ ready: false, blockers: Object.freeze(["PROFILE_NOT_OBJECT"]) }),
    });
  }

  const schema = validateContinuityProfileSchema(profile);
  for (const issue of schema.errors) {
    errors.push(`PROFILE_SCHEMA_INVALID:${issue.instancePath || "/"}:${issue.keyword}:${issue.message}`);
    if (issue.keyword === "required" && issue.params?.missingProperty === "envelope_binding") errors.push("ENVELOPE_BINDING_REQUIRED");
    if (issue.instancePath?.endsWith("/transition_event_refs") && issue.keyword === "minItems") errors.push("INVALID_TRANSITION_EVENT_REFS");
  }
  if (profile.recovery?.source_immutable !== true) errors.push("SOURCE_MUST_REMAIN_IMMUTABLE");
  if (!["DISCOVERY","ACQUISITION","PRESERVATION","ADMISSION","RESTORE_READY","RESTORING","OBSERVING","RECONTACT","WITNESSING","RECOVERY_BLOCKED","RECOVERED","QUARANTINED"].includes(profile.recovery?.status)) errors.push("INVALID_RECOVERY_STATUS");

  const components = Array.isArray(profile.components) ? profile.components : [];
  const componentIds = new Set();
  const componentsByRole = new Map();
  for (const component of components) {
    if (!isRecord(component)) continue;
    const id = component.component_id ?? "UNKNOWN";
    if (typeof component.component_id === "string") {
      if (componentIds.has(component.component_id)) errors.push("DUPLICATE_COMPONENT_ID");
      componentIds.add(component.component_id);
    }
    if (typeof component.role === "string") {
      const list = componentsByRole.get(component.role) ?? [];
      list.push(component);
      componentsByRole.set(component.role, list);
    }
    if (component.payload_state === "QUARANTINED" || component.payload_state === "MISSING") {
      blockers.push(`COMPONENT_${component.payload_state}:${id}`);
    }
    if (component.payload_state === "ADMITTED") blockers.push(`ADMISSION_IS_NOT_INTEGRITY:${id}`);
    if (component.payload_state !== "INTEGRITY_VERIFIED") blockers.push(`COMPONENT_BYTES_NOT_VERIFIED:${id}`);

    const binding = component.envelope_binding;
    if (isRecord(binding)) {
      if (component.envelope_ref !== binding.envelope_id) errors.push("ENVELOPE_REFERENCE_MISMATCH");
      if (binding.content_key !== `sha256:${binding.payload_sha256}`) errors.push("CONTENT_KEY_DIGEST_MISMATCH");
      if (binding.lifecycle !== "INTEGRITY_VERIFIED") blockers.push(`ENVELOPE_NOT_INTEGRITY_VERIFIED:${id}`);
      if (Array.isArray(binding.transition_event_refs) && binding.transition_event_refs.length > 0) {
        blockers.push(`TRANSITION_EVENTS_NOT_RESOLVED:${id}`);
      }
    }
    if (Array.isArray(component.depends_on)) {
      for (const dependency of component.depends_on) {
        if (dependency === component.component_id) errors.push("SELF_COMPONENT_DEPENDENCY");
        if (!components.some((candidate) => candidate?.component_id === dependency)) {
          errors.push("UNRESOLVED_COMPONENT_DEPENDENCY");
        }
      }
    }
  }

  // Dependency graph must be a DAG: a valid reference set can still encode an impossible boot order.
  const byId = new Map(components.filter(isRecord).map((item) => [item.component_id, item]));
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) { errors.push("COMPONENT_DEPENDENCY_CYCLE"); return; }
    if (visited.has(id)) return;
    visiting.add(id);
    const node = byId.get(id);
    for (const dependency of Array.isArray(node?.depends_on) ? node.depends_on : []) {
      if (byId.has(dependency)) visit(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of byId.keys()) visit(id);

  for (const role of REQUIRED_RESTORE_ROLES) {
    const matches = componentsByRole.get(role) ?? [];
    if (matches.length === 0) blockers.push(`REQUIRED_COMPONENT_ABSENT:${role}`);
    for (const component of matches) {
      if (component.payload_state !== "INTEGRITY_VERIFIED") {
        blockers.push(`REQUIRED_COMPONENT_NOT_INTEGRITY_VERIFIED:${role}:${component.component_id ?? "UNKNOWN"}`);
      }
    }
  }

  const recovery = profile.recovery;
  if (isRecord(recovery)) {
    const authority = recovery.restore_authority;
    if (isRecord(authority)) {
      if (authority.target_reality !== recovery.target_reality) errors.push("RESTORE_AUTHORITY_TARGET_REALITY_MISMATCH");
      if (authority.status !== "ADMITTED") blockers.push("RESTORE_AUTHORITY_NOT_ADMITTED");
      if (authority.status === "ADMITTED") {
        if (authority.operation === "CREATE") {
          if (authority.preimage_sha256 !== null || authority.expected_object_sequence !== 0) {
            errors.push("RESTORE_CREATE_PREIMAGE_BINDING_INVALID");
          }
        } else if (!SHA256.test(authority.preimage_sha256 ?? "") ||
                   !Number.isSafeInteger(authority.expected_object_sequence) ||
                   authority.expected_object_sequence < 0) {
          errors.push("RESTORE_AUTHORITY_PREIMAGE_SEQUENCE_NOT_BOUND");
        }
        if (!/^[a-f0-9]{64}$/.test(authority.nonce ?? "")) errors.push("RESTORE_AUTHORITY_NONCE_NOT_BOUND");
        if (typeof authority.authority_ref !== "string" || !authority.authority_ref.trim()) errors.push("RESTORE_AUTHORITY_REFERENCE_MISSING");
        if (typeof authority.admission_ref !== "string" || !authority.admission_ref.trim()) errors.push("RESTORE_ADMISSION_REFERENCE_MISSING");
      }
    }
    if (["RESTORE_READY", "RESTORING", "OBSERVING", "RECONTACT", "WITNESSING", "RECOVERED"].includes(recovery.status)) {
      blockers.push("UNVERIFIED_RECOVERY_STATUS_CLAIM");
    }
  }

  // This evaluator has no external resolver, byte reader, journal authority resolver,
  // independent custodian, runtime compatibility verifier, or witness.
  blockers.push("EXTERNAL_ENVELOPE_RESOLUTION_NOT_PERFORMED");
  blockers.push("PAYLOAD_BYTE_VERIFICATION_NOT_PERFORMED");
  blockers.push("TRANSITION_LINEAGE_VERIFICATION_NOT_PERFORMED");
  blockers.push("AUTHORITY_AND_CUSTODY_NOT_INDEPENDENTLY_VERIFIED");

  const uniqueErrors = [...new Set(errors)];
  const uniqueBlockers = [...new Set(blockers)];
  return Object.freeze({
    valid: schema.valid && uniqueErrors.length === 0,
    errors: Object.freeze(uniqueErrors),
    restore_gate: Object.freeze({ ready: false, blockers: Object.freeze(uniqueBlockers) }),
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
