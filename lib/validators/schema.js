"use strict";

const util = require("../util");
const Ajv = require("ajv/dist/2020");
const { openapi } = require("@apidevtools/openapi-schemas");

module.exports = validateSchema;

/**
 * Validates the given Swagger API against the Swagger 2.0 or OpenAPI 3.0 and 3.1 schemas.
 *
 * @param {SwaggerObject} api
 * @param {number} [maxRepeatedProperties] - Maximum extra property visits through shared objects
 */
function validateSchema(api, maxRepeatedProperties = 1_000_000) {
  checkRepeatedProperties(api, maxRepeatedProperties);
  let ajv;

  // Choose the appropriate schema (Swagger or OpenAPI)
  let schema;

  if (api.swagger) {
    schema = openapi.v2;
    ajv = initializeAjv();
  } else {
    if (api.openapi.startsWith("3.1")) {
      schema = openapi.v31;

      // There's a bug with Ajv in how it handles `$dynamicRef` in the way that it's used within the 3.1 schema so we
      // need to do some adhoc workarounds.
      // https://github.com/OAI/OpenAPI-Specification/issues/2689
      // https://github.com/ajv-validator/ajv/issues/1573
      const schemaDynamicRef = schema.$defs.schema;
      delete schemaDynamicRef.$dynamicAnchor;

      schema.$defs.components.properties.schemas.additionalProperties = schemaDynamicRef;
      schema.$defs.header.dependentSchemas.schema.properties.schema = schemaDynamicRef;
      schema.$defs["media-type"].properties.schema = schemaDynamicRef;
      schema.$defs.parameter.properties.schema = schemaDynamicRef;

      // The bundled 3.1 schema misspells `description` as `descriptions` in the Server Variable Object.
      // https://github.com/APIDevTools/openapi-schemas/issues/4
      const serverVariable = schema.$defs["server-variable"].properties;
      serverVariable.description = { type: "string" };
      delete serverVariable.descriptions;

      ajv = initializeAjv(false);
    } else {
      schema = openapi.v3;
      ajv = initializeAjv();
    }
  }

  // Validate against the schema
  let isValid = ajv.validate(schema, api);
  if (!isValid) {
    let err = ajv.errors;
    let message = "Swagger schema validation failed.\n" + formatAjvError(err);
    const error = new SyntaxError(message);
    error.details = err;
    throw error;
  }
}

/**
 * Ajv validates each occurrence of a shared object. Compute the size of each
 * subtree once and charge that size for each later occurrence. This follows
 * the actual resolved graph, including references into external documents.
 *
 * @param {object} api
 * @param {number} limit
 */
function checkRepeatedProperties(api, limit) {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError("validate.maxRepeatedProperties must be a non-negative safe integer.");
  }
  const sizes = new WeakMap();
  let repeated = 0;

  function visit(value) {
    if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) {
      return 0;
    }

    const size = sizes.get(value);
    if (size !== undefined) {
      // Circular $refs are still pointers here. A back edge means that the
      // caller supplied an actual JavaScript cycle, which Ajv cannot expand.
      if (size === -1) {
        throw new ReferenceError("Cannot validate a circular object. Use a $ref for recursive schemas.");
      }
      repeated += size;
      if (repeated > limit) {
        throw new RangeError(`Exceeded validate.maxRepeatedProperties (${limit}) while validating shared API objects.`);
      }
      return size;
    }

    sizes.set(value, -1);
    const keys = Object.keys(value);
    let total = keys.length;
    for (const key of keys) {
      // Do not invoke accessors in this additional pass.
      total += visit(Object.getOwnPropertyDescriptor(value, key)?.value);
    }
    sizes.set(value, total);
    return total;
  }

  visit(api);
}

/**
 * Determines which version of Ajv to load and prepares it for use.
 *
 * @param {bool} draft04
 * @returns {Ajv}
 */
function initializeAjv(draft04 = true) {
  const opts = {
    allErrors: true,
    strict: false,
    validateFormats: false,
  };

  if (draft04) {
    const AjvDraft4 = require("ajv-draft-04");
    return new AjvDraft4(opts);
  }

  return new Ajv(opts);
}

/**
 * Run through a set of Ajv errors and compile them into an error message string.
 *
 * @param {object[]}  errors     - The Ajv errors
 * @param {string}    [indent]   - The whitespace used to indent the error message
 * @returns {string}
 */
function formatAjvError(errors, indent) {
  indent = indent || "  ";
  let message = "";
  for (let error of errors) {
    message += util.format(`${indent}#${error.instancePath.length ? error.instancePath : "/"} ${error.message}\n`);
  }
  return message;
}
