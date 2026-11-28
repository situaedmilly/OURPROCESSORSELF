import { createHash } from "node:crypto";
import { validateDataSelfTransitionEvent } from "./schema-validation.mjs";

const hash = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const utf8Compare = (left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort(utf8Compare).map((key) => [key, canonical(value[key])]));
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new TypeError("CANONICAL_JSON_REQUIRES_SAFE_INTEGER_NUMBERS");
  }
  return value;
}
export function canonicalTransitionEventString(event) {
  const { event_sha256: omitted, ...preimage } = event;
  return JSON.stringify(canonical(preimage));
}
function eventDigest(event) {
  return hash(canonicalTransitionEventString(event));
}
function strictRfc3339(value) {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, ys, mos, ds, hs, mis, ss, zone, , offsetMinutes] = match;
  const year = Number(ys), month = Number(mos), day = Number(ds);
  const hour = Number(hs), minute = Number(mis), second = Number(ss);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > monthDays[month - 1]) return false;
  if (zone !== "Z" && (Number(match[9]) > 23 || Number(offsetMinutes) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

// JSON.parse discards duplicate object member names. This parser checks object scopes first,
// then delegates scalar decoding to JSON.parse so escaped-equivalent keys are compared correctly.
function parseJsonRejectDuplicateKeys(source) {
  let index = 0;
  const whitespace = () => { while (/\s/.test(source[index] ?? "") && index < source.length) index++; };
  const stringToken = () => {
    const start = index++;
    let escaped = false;
    while (index < source.length) {
      const char = source[index++];
      if (escaped) { escaped = false; continue; }
      if (char === "\\") { escaped = true; continue; }
      if (char === '"') return JSON.parse(source.slice(start, index));
    }
    throw new SyntaxError("UNTERMINATED_JSON_STRING");
  };
  const value = () => {
    whitespace();
    const char = source[index];
    if (char === '"') { stringToken(); return; }
    if (char === "{") {
      index++;
      whitespace();
      const keys = new Set();
      if (source[index] === "}") { index++; return; }
      while (index < source.length) {
        whitespace();
        if (source[index] !== '"') throw new SyntaxError("JSON_OBJECT_KEY_REQUIRED");
        const key = stringToken();
        if (keys.has(key)) throw new SyntaxError("DUPLICATE_JSON_MEMBER_NAME");
        keys.add(key);
        whitespace();
        if (source[index++] !== ":") throw new SyntaxError("JSON_COLON_REQUIRED");
        value();
        whitespace();
        const delimiter = source[index++];
        if (delimiter === "}") return;
        if (delimiter !== ",") throw new SyntaxError("JSON_OBJECT_DELIMITER_REQUIRED");
      }
      throw new SyntaxError("UNTERMINATED_JSON_OBJECT");
    }
    if (char === "[") {
      index++;
      whitespace();
      if (source[index] === "]") { index++; return; }
      while (index < source.length) {
        value();
        whitespace();
        const delimiter = source[index++];
        if (delimiter === "]") return;
        if (delimiter !== ",") throw new SyntaxError("JSON_ARRAY_DELIMITER_REQUIRED");
      }
      throw new SyntaxError("UNTERMINATED_JSON_ARRAY");
    }
    const start = index;
    while (index < source.length && !/[\s,}\]]/.test(source[index])) index++;
    if (start === index) throw new SyntaxError("JSON_VALUE_REQUIRED");
    JSON.parse(source.slice(start, index));
  };
  value();
  whitespace();
  if (index !== source.length) throw new SyntaxError("TRAILING_JSON_CONTENT");
  return JSON.parse(source);
}

const positivePhases = ["PROPOSED", "AUTHORIZED", "ADMITTED", "ACTUATED", "OBSERVED", "RECONTACTED"];
const terminal = new Set(["REJECTED", "QUARANTINED", "RETIRED"]);

export function verifyTransitionJournalJson(source) {
  try {
    return verifyTransitionJournal(parseJsonRejectDuplicateKeys(source));
  } catch (error) {
    const code = error?.message === "DUPLICATE_JSON_MEMBER_NAME" ? "DUPLICATE_JSON_MEMBER_NAME" : "JOURNAL_JSON_PARSE_FAILED";
    return Object.freeze({ valid: false, complete: false, errors: Object.freeze([code]), open_transitions: Object.freeze([]) });
  }
}

/** Verifies a complete journal from sequence zero; open prefixes remain non-launchable. */
export function verifyTransitionJournal(events) {
  const errors = [];
  if (!Array.isArray(events) || events.length === 0) {
    return Object.freeze({ valid: false, complete: false, errors: Object.freeze(["JOURNAL_EVENTS_REQUIRED"]), open_transitions: Object.freeze([]) });
  }
  const ids = new Set();
  const nonceOwners = new Map();
  const byTransition = new Map();
  const activeByObject = new Map();
  const previousByObject = new Map();
  const priorAtTransition = new Map();
  const closedTransitions = new Set();
  let previousDigest = null;

  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      errors.push(`EVENT_NOT_OBJECT:${index}`);
      continue;
    }
    const schema = validateDataSelfTransitionEvent(event);
    if (!schema.valid) {
      errors.push(`EVENT_SCHEMA_INVALID:${index}`);
      for (const issue of schema.errors) errors.push(`EVENT_SCHEMA:${index}:${issue.instancePath || "/"}:${issue.keyword}`);
    }
    if (!strictRfc3339(event.occurred_at)) errors.push(`INVALID_RFC3339_TIMESTAMP:${event.event_id ?? index}`);
    if (ids.has(event.event_id)) errors.push(`DUPLICATE_EVENT_ID:${event.event_id}`);
    ids.add(event.event_id);
    if (event.journal_sequence !== index) errors.push(`JOURNAL_SEQUENCE_GAP:${event.event_id}`);
    if (event.previous_event_sha256 !== previousDigest) errors.push(`PREVIOUS_EVENT_DIGEST_MISMATCH:${event.event_id}`);
    if (!/^[a-f0-9]{64}$/.test(event.nonce ?? "")) errors.push(`INVALID_NONCE:${event.event_id}`);
    const nonceOwner = nonceOwners.get(event.nonce);
    if (nonceOwner && nonceOwner !== event.transition_id) errors.push(`NONCE_REPLAY:${event.event_id}`);
    nonceOwners.set(event.nonce, event.transition_id);

    let calculated;
    try { calculated = eventDigest(event); }
    catch { errors.push(`EVENT_CANONICALIZATION_FAILED:${event.event_id}`); }
    if (calculated && calculated !== event.event_sha256) errors.push(`EVENT_DIGEST_MISMATCH:${event.event_id}`);
    previousDigest = event.event_sha256;

    const list = byTransition.get(event.transition_id) ?? [];
    list.push({ event, index });
    byTransition.set(event.transition_id, list);

    const objectId = event.object_id;
    if (event.event_type === "PROPOSED") {
      if (closedTransitions.has(event.transition_id)) errors.push(`TRANSITION_REOPENED:${event.transition_id}`);
      if (activeByObject.has(objectId)) errors.push(`PREDECESSOR_RECONTACT_REQUIRED:${event.transition_id}`);
      const prior = previousByObject.get(objectId);
      priorAtTransition.set(event.transition_id, prior ?? null);
      if (!prior) {
        if (!["CREATE", "ADOPT_EXISTING"].includes(event.operation)) errors.push(`FIRST_TRANSITION_MUST_CREATE_OR_ADOPT:${event.transition_id}`);
      } else {
        if (!prior.recontacted) errors.push(`PREDECESSOR_RECONTACT_REQUIRED:${event.transition_id}`);
        if (event.preimage?.expected_sha256 !== prior.payload_sha256) errors.push(`PREDECESSOR_PAYLOAD_BINDING_MISMATCH:${event.transition_id}`);
        if (event.preimage?.expected_object_sequence !== prior.object_sequence) errors.push(`PREDECESSOR_SEQUENCE_BINDING_MISMATCH:${event.transition_id}`);
        if (event.target?.storage_adapter !== prior.storage_adapter) errors.push(`STORAGE_ADAPTER_CHANGED_WITHOUT_RELOCATION_CONTRACT:${event.transition_id}`);
        if (event.target?.envelope_id !== prior.envelope_id) errors.push(`ENVELOPE_ID_CHANGED_IN_V1:${event.transition_id}`);
        if (prior.retired) errors.push(`OBJECT_ALREADY_RETIRED:${event.transition_id}`);
      }
      activeByObject.set(objectId, event.transition_id);
    } else if (activeByObject.get(objectId) !== event.transition_id) {
      errors.push(`EVENT_OUTSIDE_ACTIVE_OBJECT_TRANSITION:${event.event_id}`);
    }
    if (terminal.has(event.event_type) || event.event_type === "RECONTACTED") {
      if (activeByObject.get(objectId) === event.transition_id) activeByObject.delete(objectId);
      closedTransitions.add(event.transition_id);
      const first = byTransition.get(event.transition_id)?.[0]?.event;
      const admitted = (byTransition.get(event.transition_id) ?? []).find((entry) => entry.event.event_type === "ADMITTED")?.event;
      const previous = previousByObject.get(objectId);
      previousByObject.set(objectId, {
        recontacted: event.event_type === "RECONTACTED",
        retired: event.event_type === "RETIRED",
        payload_sha256: event.event_type === "RECONTACTED" ? event.result?.payload_sha256 : null,
        object_sequence: event.event_type === "RECONTACTED" ? event.result?.object_sequence : null,
        storage_adapter: first?.target?.storage_adapter,
        envelope_id: first?.target?.envelope_id,
        authority_ref: admitted?.authority?.authority_ref ?? event.authority?.authority_ref ?? null,
        admission_ref: admitted?.authority?.admission_ref ?? event.authority?.admission_ref ?? null,
        prior_authority_ref: previous?.authority_ref ?? null,
        prior_admission_ref: previous?.admission_ref ?? null,
      });
    }
  }

  for (const [transitionId, entries] of byTransition) {
    const list = entries.map((entry) => entry.event);
    const first = list[0];
    const invariant = ["reality_id", "instance_id", "object_id", "operation", "nonce"];
    for (const event of list) {
      for (const key of invariant) if (event[key] !== first[key]) errors.push(`TRANSITION_BINDING_CHANGED:${transitionId}:${key}`);
      if (JSON.stringify(canonical(event.target)) !== JSON.stringify(canonical(first.target))) errors.push(`TRANSITION_TARGET_CHANGED:${transitionId}`);
      if (JSON.stringify(canonical(event.preimage)) !== JSON.stringify(canonical(first.preimage))) errors.push(`TRANSITION_PREIMAGE_CHANGED:${transitionId}`);
    }
    const eventTypes = list.map((event) => event.event_type);
    let cursor = 0;
    for (const event of list) {
      if (terminal.has(event.event_type)) {
        if (event !== list[list.length - 1]) errors.push(`TERMINAL_EVENT_NOT_LAST:${transitionId}:${event.event_id}`);
        if (event.event_type === "RETIRED") {
          if (first.operation !== "RETIRE") errors.push(`RETIRE_OPERATION_REQUIRED:${transitionId}`);
          if (cursor !== 3) errors.push(`RETIRE_REQUIRES_AUTHORIZED_ADMITTED_PREFIX:${transitionId}`);
          if (!event.authority?.authority_ref || !event.authority?.admission_ref) errors.push(`RETIRE_AUTHORITY_ADMISSION_REQUIRED:${event.event_id}`);
          if (!(event.evidence?.observation_refs?.length) || !(event.evidence?.receipt_refs?.length)) errors.push(`RETIRE_DISPOSITION_EVIDENCE_REQUIRED:${event.event_id}`);
          const prior = priorAtTransition.get(transitionId);
          if (prior && (event.authority?.authority_ref === prior.authority_ref || event.authority?.admission_ref === prior.admission_ref)) {
            errors.push(`RETIRE_AUTHORITY_ADMISSION_NOT_FRESH:${event.event_id}`);
          }
        }
        continue;
      }
      const expected = positivePhases[cursor];
      if (event.event_type !== expected) errors.push(`TRANSITION_PHASE_GAP_OR_REORDER:${transitionId}:${event.event_id}:EXPECTED_${expected}`);
      else cursor++;
      if (["PROPOSED", "AUTHORIZED", "ADMITTED"].includes(event.event_type)) {
        const result = event.result;
        if (result?.payload_sha256 !== null || result?.envelope_sha256 !== null || result?.object_sequence !== null) {
          errors.push(`RESULT_MUST_REMAIN_NULL_UNTIL_ACTUATED:${event.event_id}`);
        }
      }
      if (event.event_type === "AUTHORIZED") {
        if (!event.authority?.authority_ref) errors.push(`AUTHORITY_REFERENCE_REQUIRED:${event.event_id}`);
        if (event.authority?.admission_ref !== null) errors.push(`ADMISSION_MUST_REMAIN_NULL_UNTIL_ADMITTED:${event.event_id}`);
      }
      if (event.event_type === "ADMITTED" && (!event.authority?.authority_ref || !event.authority?.admission_ref)) {
        errors.push(`AUTHORITY_ADMISSION_REQUIRED:${event.event_id}`);
      }
      if (["ACTUATED", "OBSERVED", "RECONTACTED"].includes(event.event_type)) {
        const result = event.result;
        if (!result?.payload_sha256 || !result?.envelope_sha256 || !Number.isInteger(result?.object_sequence)) errors.push(`RESULT_BINDING_REQUIRED:${event.event_id}`);
        if (result?.object_sequence !== first.preimage?.expected_object_sequence + 1) errors.push(`RESULT_SEQUENCE_MISMATCH:${event.event_id}`);
        if (event.target?.object_key !== `sha256:${result?.payload_sha256}`) errors.push(`TARGET_CONTENT_KEY_MISMATCH:${event.event_id}`);
      }
      if (event.event_type === "OBSERVED" && !(event.evidence?.observation_refs?.length)) errors.push(`OBSERVATION_EVIDENCE_REQUIRED:${event.event_id}`);
      if (event.event_type === "RECONTACTED" && !(event.evidence?.receipt_refs?.length)) errors.push(`RECONTACT_RECEIPT_REQUIRED:${event.event_id}`);
    }

    const authorized = list.find((event) => event.event_type === "AUTHORIZED");
    const admitted = list.find((event) => event.event_type === "ADMITTED");
    const actuation = list.find((event) => event.event_type === "ACTUATED");
    for (const event of list) {
      if (authorized && ["ADMITTED", "ACTUATED", "OBSERVED", "RECONTACTED", "RETIRED"].includes(event.event_type) &&
          event.authority?.authority_ref !== authorized.authority?.authority_ref) errors.push(`AUTHORITY_REFERENCE_CHANGED:${event.event_id}`);
      if (admitted && ["ACTUATED", "OBSERVED", "RECONTACTED", "RETIRED"].includes(event.event_type) &&
          event.authority?.admission_ref !== admitted.authority?.admission_ref) errors.push(`ADMISSION_REFERENCE_CHANGED:${event.event_id}`);
      if (admitted && ["ACTUATED", "OBSERVED", "RECONTACTED"].includes(event.event_type) &&
          event.authority?.authority_ref !== admitted.authority?.authority_ref) errors.push(`ADMITTED_AUTHORITY_BINDING_CHANGED:${event.event_id}`);
      if (actuation && ["OBSERVED", "RECONTACTED"].includes(event.event_type) &&
          JSON.stringify(canonical(event.result)) !== JSON.stringify(canonical(actuation.result))) errors.push(`RESULT_BINDING_CHANGED:${event.event_id}`);
    }
    if (first.operation === "CREATE" && (first.preimage?.expected_sha256 !== null || first.preimage?.expected_object_sequence !== 0)) {
      errors.push(`CREATE_PREIMAGE_INVALID:${transitionId}`);
    }
    if (first.operation !== "CREATE" && (!first.preimage?.expected_sha256 || !Number.isInteger(first.preimage?.expected_object_sequence))) {
      errors.push(`NON_CREATE_PREIMAGE_REQUIRED:${transitionId}`);
    }
    if (first.operation === "RETIRE" && list.some((event) => ["ACTUATED", "OBSERVED", "RECONTACTED"].includes(event.event_type))) {
      errors.push(`RETIRE_CANNOT_USE_MUTATION_PHASES:${transitionId}`);
    }
    if (first.operation !== "RETIRE" && list.some((event) => event.event_type === "RETIRED")) {
      errors.push(`RETIRE_OPERATION_REQUIRED:${transitionId}`);
    }
    if (first.operation === "RETIRE" && list.some((event) => event.event_type === "RETIRED") && !admitted) {
      errors.push(`RETIRE_ADMISSION_REQUIRED:${transitionId}`);
    }
  }

  const openTransitions = [...activeByObject.values()];
  return Object.freeze({
    valid: errors.length === 0,
    complete: errors.length === 0 && openTransitions.length === 0,
    errors: Object.freeze([...new Set(errors)]),
    open_transitions: Object.freeze(openTransitions),
    limitations: Object.freeze([
      "COMPLETE_PERSISTENT_JOURNAL_CUSTODY_NOT_ESTABLISHED",
      "AUTHORITY_REFERENCES_NOT_RESOLVED_TO_INDEPENDENT_AUTHORITY_OBJECTS",
      "INDEPENDENT_CUSTODY_NOT_VERIFIED",
      "INDEPENDENT_WITNESS_NOT_VERIFIED",
    ]),
  });
}
