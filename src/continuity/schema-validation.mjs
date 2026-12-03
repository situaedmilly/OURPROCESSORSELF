import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import envelopeSchema from "../../schemas/dataself/ourdata-envelope.v1.schema.json" with { type: "json" };
import transitionSchema from "../../schemas/dataself/ourdata-transition.v1.schema.json" with { type: "json" };
import profileSchema from "../../schemas/dataself/reverself-continuity-profile.v2.schema.json" with { type: "json" };
import vmPayloadManifestSchema from "../../schemas/dataself/vm-payload-manifest.v2.schema.json" with { type: "json" };

const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
addFormats(ajv);
const validators = Object.freeze({
  envelope: ajv.compile(envelopeSchema),
  transition: ajv.compile(transitionSchema),
  profile: ajv.compile(profileSchema),
  vmPayloadManifest: ajv.compile(vmPayloadManifestSchema),
});

function result(validator, value) {
  const valid = validator(value);
  return Object.freeze({
    valid: Boolean(valid),
    errors: Object.freeze((validator.errors ?? []).map((error) => Object.freeze({
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
      message: error.message ?? "schema validation failed",
      params: error.params,
    }))),
  });
}

export const validateDataSelfEnvelope = (value) => result(validators.envelope, value);
export const validateDataSelfTransitionEvent = (value) => result(validators.transition, value);
export const validateContinuityProfileSchema = (value) => result(validators.profile, value);
export function validateVmPayloadManifest(value) {
  const structural = result(validators.vmPayloadManifest, value);
  const errors = [...structural.errors];
  if (structural.valid && Array.isArray(value?.components)) {
    const byId = new Map();
    for (const component of value.components) {
      if (byId.has(component.component_id)) errors.push(`MANIFEST_DUPLICATE_COMPONENT_ID:${component.component_id}`);
      byId.set(component.component_id, component);
    }
    const visiting = new Set();
    const visited = new Set();
    const visit = (id) => {
      if (visiting.has(id)) { errors.push(`MANIFEST_DEPENDENCY_CYCLE:${id}`); return; }
      if (visited.has(id)) return;
      visiting.add(id);
      const component = byId.get(id);
      for (const dependency of component?.depends_on ?? []) {
        if (!byId.has(dependency)) errors.push(`MANIFEST_DEPENDENCY_UNRESOLVED:${id}:${dependency}`);
        else visit(dependency);
      }
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of byId.keys()) visit(id);
  }
  return Object.freeze({ valid: errors.length === 0, errors: Object.freeze(errors) });
}
