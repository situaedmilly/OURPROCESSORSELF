import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../fixtures/REVERSELF-WINARM64-GENESIS-002.manifest.json" with { type: "json" };
import { validateVmPayloadManifest } from "../src/continuity/schema-validation.mjs";

function hasCycle(components) {
  const byId = new Map(components.map((component) => [component.component_id, component]));
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of byId.get(id)?.depends_on ?? []) {
      if (!byId.has(dependency) || visit(dependency)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return [...byId.keys()].some(visit);
}

test("GENESIS-002 manifest conforms to DATASELF VM payload manifest v2", () => {
  const result = validateVmPayloadManifest(manifest);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
});

test("new-build lineage does not depend on or import the historical VM", () => {
  assert.equal(manifest.lineage.lineage_type, "NEW_BUILD");
  assert.equal(manifest.lineage.imports_historical_payload, false);
  assert.equal(manifest.lineage.depends_on_historical_vm_recovery, false);
  assert.equal(manifest.execution_policy.historical_source_immutable, true);
  assert.equal(manifest.execution_policy.original_vm_modification, false);
});

test("GENESIS-002 declares components but claims no payload bytes or storage admission", () => {
  assert.equal(manifest.state, "DECLARED_NOT_MATERIALIZED");
  assert.equal(manifest.target.vm_uuid, null);
  assert.equal(manifest.boot_gate.ready, false);
  for (const component of manifest.components) {
    assert.equal(component.byte_count, null, component.component_id);
    assert.equal(component.sha256, null, component.component_id);
    assert.equal(component.envelope_ref, null, component.component_id);
    assert.equal(component.storage_ref, null, component.component_id);
  }
});

test("GENESIS-002 dependency graph is complete and acyclic", () => {
  const ids = new Set(manifest.components.map((component) => component.component_id));
  for (const component of manifest.components) {
    for (const dependency of component.depends_on) assert.ok(ids.has(dependency), dependency);
  }
  assert.equal(hasCycle(manifest.components), false);
});
