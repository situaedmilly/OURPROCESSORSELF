import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileNonceRegistry,
  canonicalize,
  hashRestoreProposalPreimage,
  resolveRestoreAuthority,
  verifyAndConsumeRestoreAuthority,
} from "../src/continuity/restore-authority.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const issuer = "OSOS-ROOT-TEST-ISSUER";
const keyId = "osos-test-root-001";
const now = Date.parse("2026-11-30T12:00:00.000Z");
const vmUuid = "195dfc9a-5c29-4ad5-87b3-c2241e820dba";
const sourceDigest = "a".repeat(64);
const nonce = "b".repeat(64);
const roots = {
  [keyId]: { issuer, trust_domain: "OSOS", public_key_pem: publicKey.export({ type: "spki", format: "pem" }), revoked: false },
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function signed(record) {
  const payload = { ...record };
  return {
    ...payload,
    signature: {
      algorithm: "Ed25519",
      key_id: keyId,
      value: sign(null, Buffer.from(JSON.stringify(canonical(payload))), privateKey).toString("base64"),
    },
  };
}
function fixture() {
  const proposal = {
    schema: "ourself.reverself.restore-proposal.v1",
    operation: "RESTORE_ORIGINAL_VM",
    source: {
      vm_uuid: vmUuid,
      source_sha256: sourceDigest,
      source_refs: ["evidence:original-vm-manifest", "custody:original-vm-source"],
      source_immutable: true,
    },
    target: { target_ref: "restore-target:original-vm:001", target_reality: "OURSELF_RECOVERY_R6" },
    requested_by: "founder:verified-subject",
    purpose: "Recover the exact original VM without mutating its source",
  };
  const preimage = hashRestoreProposalPreimage(proposal);
  const common = {
    issuer,
    trust_domain: "OSOS",
    principal: proposal.requested_by,
    operation: "RESTORE_ORIGINAL_VM",
    target_ref: proposal.target.target_ref,
    preimage_sha256: preimage,
    nonce,
    audience: "OURSELF_REVERSELF_PROCESSOR",
    policy_ref: "policy:restore-original-vm:v1",
    issued_at: "2026-11-30T11:00:00.000Z",
    expires_at: "2026-11-30T13:00:00.000Z",
    revoked: false,
  };
  const authority = signed({ schema: "ourself.authority-record.v1", authority_ref: "authority:restore:001", ...common });
  const admission = signed({
    schema: "ourself.admission-record.v1",
    admission_ref: "admission:restore:001",
    authority_ref: authority.authority_ref,
    ...common,
  });
  const target = signed({
    schema: "ourself.restore-target-record.v1",
    target_ref: proposal.target.target_ref,
    target_kind: "ORIGINAL_VM",
    vm_uuid: vmUuid,
    target_reality: proposal.target.target_reality,
    source_sha256: sourceDigest,
    source_immutable: true,
    issuer,
    trust_domain: "OSOS",
  });
  const authorityRevocation = signed({ schema: "ourself.revocation-status.v1", record_type: "AUTHORITY", subject_ref: authority.authority_ref, status: "NOT_REVOKED", checked_at: "2026-11-30T11:59:00.000Z", expires_at: "2026-11-30T12:30:00.000Z", issuer, trust_domain: "OSOS" });
  const admissionRevocation = signed({ schema: "ourself.revocation-status.v1", record_type: "ADMISSION", subject_ref: admission.admission_ref, status: "NOT_REVOKED", checked_at: "2026-11-30T11:59:00.000Z", expires_at: "2026-11-30T12:30:00.000Z", issuer, trust_domain: "OSOS" });
  const binding = {
    state: "ADMITTED",
    operation: "RESTORE_ORIGINAL_VM",
    authority_ref: authority.authority_ref,
    admission_ref: admission.admission_ref,
    target_ref: target.target_ref,
    preimage_sha256: preimage,
    nonce,
  };
  const adapter = {
    resolveAuthority: async (ref) => ref === authority.authority_ref ? authority : null,
    resolveAdmission: async (ref) => ref === admission.admission_ref ? admission : null,
    resolveTarget: async (ref) => ref === target.target_ref ? target : null,
    resolveRevocationStatus: async (type, ref) => type === "AUTHORITY" ? (ref === authority.authority_ref ? authorityRevocation : null) : (ref === admission.admission_ref ? admissionRevocation : null),
  };
  return { proposal, binding, adapter };
}

test("independently verifies signed authority, admission, exact preimage and original VM target", async () => {
  const input = fixture();
  const result = await resolveRestoreAuthority({ ...input, expectedOriginalVmUuid: vmUuid, trustRoots: roots, now });
  assert.equal(result.verified, true, JSON.stringify(result.errors));
  assert.equal(result.actuation, undefined);
  assert.equal(result.preimage_sha256, input.binding.preimage_sha256);
});

test("rejects changed proposal preimage and target substitution", async () => {
  const input = fixture();
  const altered = structuredClone(input.proposal);
  altered.target.target_reality = "OTHER_REALITY";
  const result = await resolveRestoreAuthority({ ...input, proposal: altered, expectedOriginalVmUuid: vmUuid, trustRoots: roots, now });
  assert.equal(result.verified, false);
  assert.ok(result.errors.includes("RESTORE_PREIMAGE_DIGEST_MISMATCH"));
});

test("fails closed when OSOS trust roots are absent", async () => {
  const input = fixture();
  const result = await resolveRestoreAuthority({ ...input, expectedOriginalVmUuid: vmUuid, trustRoots: {}, now });
  assert.equal(result.verified, false);
  assert.ok(result.blockers.includes("OSOS_TRUST_ROOTS_NOT_ESTABLISHED"));
});

test("rejects revoked root and expired authority", async () => {
  const input = fixture();
  const revoked = { [keyId]: { ...roots[keyId], revoked: true } };
  const result = await resolveRestoreAuthority({ ...input, expectedOriginalVmUuid: vmUuid, trustRoots: revoked, now });
  assert.equal(result.verified, false);
  assert.ok(result.errors.includes("AUTHORITY_TRUST_ROOT_UNRESOLVED"));
  const expired = await resolveRestoreAuthority({ ...input, expectedOriginalVmUuid: vmUuid, trustRoots: roots, now: Date.parse("2026-11-30T14:00:00Z") });
  assert.equal(expired.verified, false);
  assert.ok(expired.errors.includes("AUTHORITY_NOT_CURRENT"));
});


test("fails closed when independent revocation status cannot be resolved", async () => {
  const input = fixture();
  const result = await resolveRestoreAuthority({
    ...input,
    adapter: { ...input.adapter, resolveRevocationStatus: async () => null },
    expectedOriginalVmUuid: vmUuid,
    trustRoots: roots,
    now,
  });
  assert.equal(result.verified, false);
  assert.ok(result.errors.includes("AUTHORITY_REVOCATION_STATUS_UNRESOLVED"));
  assert.ok(result.errors.includes("ADMISSION_REVOCATION_STATUS_UNRESOLVED"));
});

test("durable nonce registry permits exactly one concurrent consumer and rejects replay", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reverself-nonce-"));
  try {
    const registry = new FileNonceRegistry(directory);
    const claim = { nonce, transitionId: "transition:restore:001", preimageSha256: "c".repeat(64), targetRef: "restore-target:original-vm:001" };
    const results = await Promise.all([registry.consume(claim), registry.consume(claim)]);
    assert.equal(results.filter((result) => result.consumed).length, 1);
    assert.equal(results.filter((result) => !result.consumed && result.reason === "NONCE_REPLAY_OR_ALREADY_RESERVED").length, 1);
    const replay = await registry.consume(claim);
    assert.equal(replay.consumed, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("rejects a nonce registry directory with permissive filesystem mode", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reverself-nonce-open-"));
  try {
    await chmod(directory, 0o755);
    const registry = new FileNonceRegistry(directory);
    const result = await registry.consume({
      nonce,
      transitionId: "transition:restore:insecure",
      preimageSha256: "d".repeat(64),
      targetRef: "restore-target:original-vm:001",
    });
    assert.equal(result.consumed, false);
    assert.equal(result.reason, "NONCE_REGISTRY_DIRECTORY_NOT_PRIVATE");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("verification and durable nonce reservation are separate from actuation", async () => {
  const input = fixture();
  const directory = await mkdtemp(join(tmpdir(), "reverself-nonce-flow-"));
  try {
    const registry = new FileNonceRegistry(directory);
    const result = await verifyAndConsumeRestoreAuthority(
      { ...input, expectedOriginalVmUuid: vmUuid, trustRoots: roots, now },
      registry,
      "transition:restore:002",
    );
    assert.equal(result.accepted, true);
    assert.equal(result.nonce.consumed, true);
    assert.equal(result.actuation, "DISABLED");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("authority canonicalization sorts UTF-8 bytes and rejects unsafe integers", () => {
  const astral = "\u{10000}";
  const bmp = "\uE000";
  const ordered = Object.keys(canonicalize({ [astral]: 1, [bmp]: 2 }));
  assert.deepEqual(ordered, [bmp, astral]);
  assert.throws(() => canonicalize({ sequence: Number.MAX_SAFE_INTEGER + 1 }), /UNSAFE_CANONICAL_JSON_NUMBER/);
});
