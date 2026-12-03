# OURPROCESSORSELF BOOT

Status: bounded processor substrate with REVERSELF v2 structural and journal enforcement.

ECOSYSTEM FETCH → NORMALIZE → ADMIT → SUPERBIN/IR → ISA → MACHINE WORDS → PROCESSOR → STATE → RECEIPT

- ISA: OURSELF-ISA/0.1
- Word: 4 bytes
- Registers: 8 × 32-bit
- Memory: 256 bytes
- Execution: deterministic and bounded
- Runtime: Node.js 22+
- Schema validation: Ajv 8 / Draft 2020-12
- GitHub Actions: not required
- Host/device authority: none

## Continuity gates

1. Validate the DATASELF VM payload manifest v2 for a new-build declaration.
2. Validate the versioned DATASELF continuity profile.
3. Resolve canonical DATASELF envelopes and transition events.
4. Verify exact payload bytes against SHA-256 and byte count.
5. Verify the complete anchored transition journal.
6. Resolve scoped authority/admission, storage custody, runtime compatibility, and witness evidence independently.

The historical VM payload is forensic-only and is not a dependency of the new-build manifest REVERSELF-WINARM64-GENESIS-002. The new build still requires its own runtime, firmware, disk, configuration, exact payload bytes, storage admission, custody, isolated boot, and witness evidence.

The structural validator never returns restore readiness. Missing payloads, incomplete journals, unadmitted storage, and absent witnesses remain blockers; no VM is booted by this package.

Machine validity ≠ OURSELF authority.
