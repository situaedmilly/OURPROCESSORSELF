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
export const validateVmPayloadManifest = (value) => result(validators.vmPayloadManifest, value);
