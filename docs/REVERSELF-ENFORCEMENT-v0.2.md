# REVERSELF enforcement v0.2

## Contract selection

- Preserve DATASELF continuity-profile v1 unchanged.
- Validate the explicit v2 profile identity: `urn:ourself:reverself-continuity-profile:v2`.
- Use the DATASELF main-branch envelope v1 and transition-event v1 schema blobs recorded in `schemas/dataself/SOURCE.json`.
- The unmerged governance-branch transition schema is not interchangeable with the current main v1 schema. A different schema under the same v1 identifier is not accepted as a second authority.

## Profile enforcement

The v2 profile binds restoration authority to an operation, target reality, target instance, exact preimage, nonce, authority reference, admission reference, and capability. Identifiers follow the canonical envelope/event identifier constraints. Dependency references must resolve and form a DAG. Uppercase UUIDs are valid. The JavaScript implementation deliberately bounds byte counts to safe integers.

## Journal enforcement

The verifier enforces:
- complete sequence-zero journal anchoring and previous-event SHA-256 continuity;
- canonical UTF-8 event hashing, integer-only numbers, and shared golden vectors;
- raw JSON duplicate-member rejection before object parsing;
- strict RFC3339 calendar/time validation;
- unique event IDs and nonce reuse only within one transition;
- PROPOSED → AUTHORIZED → ADMITTED → ACTUATED → OBSERVED → RECONTACTED;
- phase-scoped authority/admission references (admission remains null through AUTHORIZED);
- stable result binding from ACTUATED onward;
- first object transition CREATE or ADOPT_EXISTING;
- predecessor recontact and exact digest/sequence preimage binding before the next same-object transition;
- fixed v1 storage-adapter and envelope identity across object transitions;
- separate RETIRE with fresh authority/admission and disposition evidence.

An open journal prefix may be structurally valid but is reported incomplete and cannot satisfy launch admission.

## Historical and new-build separation

The original Windows ARM64 VM remains a separate forensic-preservation track. Its unresolved payload is not a prerequisite for the independent REVERSELF-WINARM64-GENESIS-002 new-build declaration. The new build has its own component graph, validated by DATASELF VM payload manifest v2, and must materialize and verify its own QEMU runtime, firmware, guest disk, configuration, dependencies, envelopes, storage admission, custody, boot observations, and witness evidence. No historical disk or bundle is imported.

## Non-claims

This implementation does not prove persistent journal custody, external authority truth, payload existence, independent replication, independent custody, runtime compatibility, actual VM boot, broker authorization, or witnessed recovery. The software launch gate remains fail-closed until independent evidence is supplied.
