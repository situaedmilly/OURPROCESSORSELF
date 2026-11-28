# OURPROCESSORSELF

Bounded processor substrate for the OURSELF execution architecture.

ECOSYSTEM → FETCH → NORMALIZE → ADMIT → ISA → MACHINE WORDS → PROCESSOR → STATE → RECEIPT

## Runtime

- Node.js 22+
- Ajv 8 + ajv-formats for JSON Schema Draft 2020-12
- No GitHub Actions dependency
- No implicit host/device authority

## Verification

```bash
npm test
npm run test:continuity
npm run test:storage
```

## REVERSELF continuity enforcement

- DATASELF profile v1 is preserved as an immutable historical contract.
- Processor validation uses the explicitly versioned DATASELF profile v2 schema.
- Envelope v1 and transition-event v1 schemas are vendored from the DATASELF authority branch and pinned in `schemas/dataself/SOURCE.json`.
- The resolver validates complete canonical envelopes and transition events before checking identity bindings and hashing exact payload bytes.
- The journal verifier enforces sequence-zero anchoring, event digests, nonce uniqueness, lifecycle ordering, authority/admission phase boundaries, predecessor recontact, immutable v1 storage/envelope identity, retirement evidence, strict RFC3339 calendar dates, and duplicate-key rejection through the raw-JSON entry point.
- Shared canonicalization vectors are in `contracts/canonicalization-vectors.v1.json`.
- The independent GENESIS-002 new-build manifest is validated against DATASELF VM payload manifest v2; its dependency graph is checked as a DAG and its declared-only state is tested.

The historical Windows ARM64 VM remains a separate forensic-preservation track; its unresolved payload does not block the independent REVERSELF-WINARM64-GENESIS-002 new-build declaration. The new build is not boot-ready until its own runtime, firmware, disk, configuration, dependencies, payload hashes, storage admission, custody, observation, and witness gates are satisfied.

A structurally valid profile is not restore-ready. The software gate remains closed until external envelope resolution, exact payload-byte verification, complete journal lineage, scoped authority/admission, independent custody, runtime compatibility, and independent witness evidence are separately established.

Machine validity ≠ OURSELF authority. Evidence ≠ Authority. Admission ≠ Actuation.
