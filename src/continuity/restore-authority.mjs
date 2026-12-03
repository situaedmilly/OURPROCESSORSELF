import { createHash, verify as verifySignature } from "node:crypto";
import { lstat, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";

const SHA256 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{64}$/;
const EXPECTED_OPERATION = "RESTORE_ORIGINAL_VM";
const AUDIENCE = "OURSELF_REVERSELF_PROCESSOR";

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort((left, right) =>
      Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
    return Object.fromEntries(keys.map((key) => [key, canonicalize(value[key])]));
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new TypeError("UNSAFE_CANONICAL_JSON_NUMBER");
  }
  return value;
}

export function canonicalSha256(value) {
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

function signedPayload(record) {
  const { signature: _signature, ...payload } = record;
  return Buffer.from(JSON.stringify(canonicalize(payload)));
}

function verifySignedRecord(record, trustRoots, expectedSchema, errors, label) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    errors.push(`${label}_RECORD_INVALID`);
    return false;
  }
  if (record.schema !== expectedSchema) errors.push(`${label}_SCHEMA_INVALID`);
  const signature = record.signature;
  const root = signature?.key_id ? trustRoots?.[signature.key_id] : null;
  if (!root || root.revoked === true || typeof root.public_key_pem !== "string") {
    errors.push(`${label}_TRUST_ROOT_UNRESOLVED`);
    return false;
  }
  if (root.issuer !== record.issuer) errors.push(`${label}_ISSUER_MISMATCH`);
  if (record.trust_domain !== "OSOS" || root.trust_domain !== "OSOS") errors.push(`${label}_TRUST_DOMAIN_MISMATCH`);
  if (signature.algorithm !== "Ed25519" || typeof signature.value !== "string") {
    errors.push(`${label}_SIGNATURE_FORMAT_INVALID`);
    return false;
  }
  let valid = false;
  try {
    valid = verifySignature(null, signedPayload(record), root.public_key_pem, Buffer.from(signature.value, "base64"));
  } catch {
    valid = false;
  }
  if (!valid) errors.push(`${label}_SIGNATURE_INVALID`);
  return valid && root.issuer === record.issuer;
}

function validTimeWindow(record, now, label, errors) {
  const issued = Date.parse(record.issued_at);
  const expires = Date.parse(record.expires_at);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued) {
    errors.push(`${label}_TIME_WINDOW_INVALID`);
    return false;
  }
  if (issued > now || expires <= now) errors.push(`${label}_NOT_CURRENT`);
  return issued <= now && expires > now;
}

/** Hashes the complete restore proposal. The digest field itself is not part of the preimage. */
export function hashRestoreProposalPreimage(proposal) {
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
    throw new TypeError("RESTORE_PROPOSAL_OBJECT_REQUIRED");
  }
  return canonicalSha256(proposal);
}

/**
 * Independently resolves and verifies authority + admission records.
 * Trust roots are caller-supplied verified pins; this module never bootstraps or invents them.
 * Adapter: resolveAuthority(ref), resolveAdmission(ref), resolveTarget(ref).
 */
export async function resolveRestoreAuthority({ binding, proposal, expectedOriginalVmUuid, adapter, trustRoots, now = Date.now() }) {
  const errors = [];
  const blockers = [];
  if (!binding || binding.state !== "ADMITTED" || binding.operation !== EXPECTED_OPERATION) {
    errors.push("RESTORE_AUTHORITY_BINDING_NOT_ADMITTED");
  }
  if (!proposal || proposal.operation !== EXPECTED_OPERATION) errors.push("RESTORE_PROPOSAL_OPERATION_INVALID");
  if (proposal?.source?.source_immutable !== true) errors.push("ORIGINAL_SOURCE_NOT_DECLARED_IMMUTABLE");
  if (proposal?.source?.vm_uuid !== expectedOriginalVmUuid) errors.push("ORIGINAL_VM_UUID_MISMATCH");
  if (!SHA256.test(proposal?.source?.source_sha256 ?? "")) errors.push("ORIGINAL_SOURCE_DIGEST_INVALID");
  if (!Array.isArray(proposal?.source?.source_refs) || proposal.source.source_refs.length === 0 ||
      proposal.source.source_refs.some((ref) => typeof ref !== "string" || !ref.trim())) {
    errors.push("ORIGINAL_SOURCE_REFERENCES_REQUIRED");
  }
  if (!proposal?.target?.target_ref || !proposal?.target?.target_reality || !proposal?.requested_by) {
    errors.push("EXACT_RESTORE_TARGET_AND_PRINCIPAL_REQUIRED");
  }
  const preimageSha256 = hashRestoreProposalPreimage(proposal ?? {});
  if (binding?.preimage_sha256 !== preimageSha256) errors.push("RESTORE_PREIMAGE_DIGEST_MISMATCH");
  if (!NONCE.test(binding?.nonce ?? "")) errors.push("RESTORE_NONCE_INVALID");
  if (binding?.target_ref !== proposal?.target?.target_ref) errors.push("RESTORE_TARGET_REFERENCE_MISMATCH");

  const requiredAdapter = ["resolveAuthority", "resolveAdmission", "resolveTarget", "resolveRevocationStatus"];
  if (!adapter || requiredAdapter.some((method) => typeof adapter[method] !== "function")) {
    errors.push("INDEPENDENT_AUTHORITY_ADAPTER_REQUIRED");
  }
  if (!trustRoots || typeof trustRoots !== "object" || Object.keys(trustRoots).length === 0) {
    blockers.push("OSOS_TRUST_ROOTS_NOT_ESTABLISHED");
  }

  let authority = null;
  let admission = null;
  let target = null;
  let authorityRevocation = null;
  let admissionRevocation = null;
  if (adapter && requiredAdapter.every((method) => typeof adapter[method] === "function")) {
    try { authority = await adapter.resolveAuthority(binding?.authority_ref); } catch { errors.push("AUTHORITY_REFERENCE_LOOKUP_FAILED"); }
    try { admission = await adapter.resolveAdmission(binding?.admission_ref); } catch { errors.push("ADMISSION_REFERENCE_LOOKUP_FAILED"); }
    try { target = await adapter.resolveTarget(binding?.target_ref); } catch { errors.push("RESTORE_TARGET_LOOKUP_FAILED"); }
    try { authorityRevocation = await adapter.resolveRevocationStatus("AUTHORITY", binding?.authority_ref); } catch { errors.push("AUTHORITY_REVOCATION_LOOKUP_FAILED"); }
    try { admissionRevocation = await adapter.resolveRevocationStatus("ADMISSION", binding?.admission_ref); } catch { errors.push("ADMISSION_REVOCATION_LOOKUP_FAILED"); }
  }
  if (!authority) errors.push("AUTHORITY_REFERENCE_UNRESOLVED");
  if (!admission) errors.push("ADMISSION_REFERENCE_UNRESOLVED");
  if (!target) errors.push("RESTORE_TARGET_UNRESOLVED");

  const rootsAvailable = trustRoots && Object.keys(trustRoots).length > 0;
  if (authority && rootsAvailable) verifySignedRecord(authority, trustRoots, "ourself.authority-record.v1", errors, "AUTHORITY");
  if (admission && rootsAvailable) verifySignedRecord(admission, trustRoots, "ourself.admission-record.v1", errors, "ADMISSION");

  const claims = (record, label) => {
    if (!record) return;
    const expected = {
      operation: EXPECTED_OPERATION,
      target_ref: binding?.target_ref,
      preimage_sha256: preimageSha256,
      nonce: binding?.nonce,
      audience: AUDIENCE,
      principal: proposal?.requested_by,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (record[key] !== value) errors.push(`${label}_CLAIM_MISMATCH:${key}`);
    }
    if (record.revoked === true) errors.push(`${label}_REVOKED`);
    if (record.policy_ref !== authority?.policy_ref) errors.push(`${label}_POLICY_MISMATCH`);
    validTimeWindow(record, now, label, errors);
  };
  claims(authority, "AUTHORITY");
  claims(admission, "ADMISSION");
  if (admission && admission.authority_ref !== binding?.authority_ref) errors.push("ADMISSION_AUTHORITY_REFERENCE_MISMATCH");
  if (authority && authority.authority_ref !== binding?.authority_ref) errors.push("AUTHORITY_REFERENCE_ID_MISMATCH");
  if (admission && admission.admission_ref !== binding?.admission_ref) errors.push("ADMISSION_REFERENCE_ID_MISMATCH");
  if (authority && admission && authority.issuer !== admission.issuer) errors.push("AUTHORITY_ADMISSION_ISSUER_MISMATCH");

  if (authorityRevocation && rootsAvailable) verifySignedRecord(authorityRevocation, trustRoots, "ourself.revocation-status.v1", errors, "AUTHORITY_REVOCATION");
  if (admissionRevocation && rootsAvailable) verifySignedRecord(admissionRevocation, trustRoots, "ourself.revocation-status.v1", errors, "ADMISSION_REVOCATION");
  for (const [status, recordType, ref, label] of [
    [authorityRevocation, "AUTHORITY", binding?.authority_ref, "AUTHORITY"],
    [admissionRevocation, "ADMISSION", binding?.admission_ref, "ADMISSION"],
  ]) {
    if (!status) errors.push(`${label}_REVOCATION_STATUS_UNRESOLVED`);
    else {
      if (status.record_type !== recordType || status.subject_ref !== ref || status.status !== "NOT_REVOKED") errors.push(`${label}_REVOCATION_STATUS_INVALID`);
      const checked = Date.parse(status.checked_at);
      const expires = Date.parse(status.expires_at);
      if (!Number.isFinite(checked) || !Number.isFinite(expires) || checked > now || expires <= now || expires <= checked) errors.push(`${label}_REVOCATION_STATUS_STALE`);
    }
  }
  if (target && rootsAvailable) verifySignedRecord(target, trustRoots, "ourself.restore-target-record.v1", errors, "TARGET");
  if (target) {
    if (target.target_ref !== binding?.target_ref) errors.push("TARGET_REFERENCE_ID_MISMATCH");
    if (target.target_kind !== "ORIGINAL_VM") errors.push("TARGET_NOT_ORIGINAL_VM");
    if (target.vm_uuid !== expectedOriginalVmUuid) errors.push("TARGET_VM_UUID_MISMATCH");
    if (target.target_reality !== proposal?.target?.target_reality) errors.push("TARGET_REALITY_MISMATCH");
    if (target.source_sha256 !== proposal?.source?.source_sha256) errors.push("TARGET_SOURCE_DIGEST_MISMATCH");
    if (target.source_immutable !== true) errors.push("TARGET_SOURCE_NOT_IMMUTABLE");
  }

  if (blockers.length) errors.push("TRUST_ROOTS_OR_VERIFIER_UNAVAILABLE");
  const verified = errors.length === 0 && blockers.length === 0;
  return Object.freeze({
    verified,
    authority_ref: binding?.authority_ref ?? null,
    admission_ref: binding?.admission_ref ?? null,
    target_ref: binding?.target_ref ?? null,
    preimage_sha256: preimageSha256,
    nonce: binding?.nonce ?? null,
    errors: Object.freeze([...new Set(errors)]),
    blockers: Object.freeze(blockers),
    limitations: Object.freeze([
      "VERIFICATION_DOES_NOT_GRANT_ACTUATION",
      "OSOS_INTEGRATION_NOT_ESTABLISHED_BY_THIS_MODULE",
      "SOURCE_BYTES_REMAIN_IMMUTABLE_AND_ARE_NOT_OPENED_OR_MODIFIED",
    ]),
  });
}

/**
 * Atomic, durable, one-use nonce registry.
 * Exclusive file creation is the replay race arbiter. A crash after reservation fails closed.
 * This is local filesystem durability, not a claim of distributed consensus.
 */
export class FileNonceRegistry {
  constructor(directory) {
    if (typeof directory !== "string" || !directory.trim()) throw new TypeError("NONCE_REGISTRY_DIRECTORY_REQUIRED");
    this.directory = directory;
  }

  async consume({ nonce, transitionId, preimageSha256, targetRef, consumedAt = new Date().toISOString() }) {
    if (!NONCE.test(nonce ?? "") || !SHA256.test(preimageSha256 ?? "") ||
        typeof transitionId !== "string" || !transitionId.trim() ||
        typeof targetRef !== "string" || !targetRef.trim()) {
      return Object.freeze({ consumed: false, reason: "NONCE_CONSUMPTION_BINDING_INVALID" });
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const directoryInfo = await lstat(this.directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || (directoryInfo.mode & 0o077) !== 0) {
      return Object.freeze({ consumed: false, reason: "NONCE_REGISTRY_DIRECTORY_NOT_PRIVATE" });
    }
    const path = join(this.directory, `${nonce}.json`);
    let handle;
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error?.code === "EEXIST") return Object.freeze({ consumed: false, reason: "NONCE_REPLAY_OR_ALREADY_RESERVED" });
      throw error;
    }
    const record = {
      schema: "ourself.reverself.nonce-consumption.v1",
      nonce,
      transition_id: transitionId,
      preimage_sha256: preimageSha256,
      target_ref: targetRef,
      consumed_at: consumedAt,
      state: "CONSUMED",
    };
    try {
      await handle.writeFile(JSON.stringify(record) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    const directoryHandle = await open(dirname(path), "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
    return Object.freeze({ consumed: true, record: Object.freeze(record), path });
  }
}

export async function verifyAndConsumeRestoreAuthority(input, nonceRegistry, transitionId) {
  const verification = await resolveRestoreAuthority(input);
  if (!verification.verified) {
    return Object.freeze({ accepted: false, verification, nonce: Object.freeze({ consumed: false, reason: "AUTHORITY_VERIFICATION_FAILED" }) });
  }
  if (!nonceRegistry || typeof nonceRegistry.consume !== "function") {
    return Object.freeze({ accepted: false, verification, nonce: Object.freeze({ consumed: false, reason: "DURABLE_NONCE_REGISTRY_REQUIRED" }) });
  }
  const nonce = await nonceRegistry.consume({
    nonce: verification.nonce,
    transitionId,
    preimageSha256: verification.preimage_sha256,
    targetRef: verification.target_ref,
  });
  return Object.freeze({
    accepted: nonce.consumed,
    verification,
    nonce,
    actuation: "DISABLED",
  });
}
