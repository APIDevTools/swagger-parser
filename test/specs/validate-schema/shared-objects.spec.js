"use strict";

const assert = require("node:assert/strict");
const SwaggerParser = require("../../..");

function sharedApi() {
  const leaf = () => ({ $ref: "#/components/schemas/Leaf" });
  const pair = () => ({ $ref: "#/components/schemas/Pair" });
  return {
    openapi: "3.0.0",
    info: { title: "Shared definitions", version: "1.0" },
    paths: {},
    components: {
      schemas: {
        Leaf: { type: "string" },
        Pair: { type: "object", properties: { left: leaf(), right: leaf() } },
        First: pair(),
        Second: pair(),
      },
    },
  };
}

describe("Validation of shared objects", () => {
  it("counts repeated subtrees, resets per call and preserves reference identity", async () => {
    const parser = new SwaggerParser();
    const api = sharedApi();
    const run = (maxRepeatedProperties) =>
      parser.validate(api, { mutateInputSchema: false, validate: { maxRepeatedProperties } });
    // The pair contains two repeated one-property leaves, and each use of the pair adds six properties.
    await assert.rejects(run(13), { name: "RangeError", message: /maxRepeatedProperties \(13\)/ });
    const result = await run(14);
    const { Leaf, Pair, First, Second } = result.components.schemas;
    assert.equal(First, Pair);
    assert.equal(Second, Pair);
    assert.equal(First.properties.right, Leaf);
    assert.equal(Second.properties.left, Leaf);
    assert.deepEqual(api, sharedApi());
  });

  it("includes shared array elements in the Swagger 2.0 validation limit", async () => {
    const item = { type: "string" };
    const types = [item];
    const api = {
      swagger: "2.0",
      info: { title: "Repeated arrays", version: "1.0" },
      paths: {},
      definitions: { First: { allOf: types }, Second: { allOf: types } },
    };
    await assert.rejects(SwaggerParser.validate(api, { validate: { maxRepeatedProperties: 1 } }), RangeError);
    const result = await SwaggerParser.validate(api, { validate: { maxRepeatedProperties: 2 } });
    assert.equal(result.definitions.First.allOf, result.definitions.Second.allOf);
  });

  it("distinguishes a JavaScript object cycle from recursive schema references", async () => {
    const api = sharedApi();
    const model = { type: "object" };
    model.properties = { self: model };
    api.components.schemas = { Model: model };
    await assert.rejects(SwaggerParser.validate(api), {
      name: "ReferenceError",
      message: /Cannot validate a circular object/,
    });
  });

  it("reports the same limit to callback callers", async () => {
    const error = await new Promise((resolve) => {
      SwaggerParser.validate(sharedApi(), { validate: { maxRepeatedProperties: 1 } }, (err) => resolve(err));
    });
    assert.ok(error instanceof RangeError);
    assert.match(error.message, /maxRepeatedProperties/);
  });

  it("leaves plain trees and validation of recursive schemas intact", async () => {
    const api = sharedApi();
    api.components.schemas = {
      Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" } } },
    };
    const result = await SwaggerParser.validate(api, { validate: { maxRepeatedProperties: 0 } });
    const { Node } = result.components.schemas;
    assert.equal(Node.properties.next, Node);
  });

  it("still validates the resolved content of external references", async () => {
    const api = sharedApi();
    api.components.schemas = { Broken: { $ref: "broken.json" } };
    await assert.rejects(
      SwaggerParser.validate("mem://example/api.json", api, {
        resolve: { memory: { canRead: /^mem:/, read: () => ({ type: "unknown-type" }) } },
      }),
      { name: "SyntaxError", message: /Swagger schema validation failed/ },
    );
  });

  it("counts shared external definitions in OpenAPI 3.1 after resolving them", async () => {
    const ref = () => ({ $ref: "models.json#/Model" });
    const run = (maxRepeatedProperties) => {
      const api = sharedApi();
      api.openapi = "3.1.0";
      api.components.schemas = { A: ref(), B: ref() };
      return SwaggerParser.validate("mem://example/api.json", api, {
        resolve: { memory: { canRead: /^mem:/, read: () => ({ Model: { type: "string", maxLength: 40 } }) } },
        validate: { maxRepeatedProperties },
      });
    };
    await assert.rejects(run(1), { name: "RangeError", message: /maxRepeatedProperties/ });
    const { A, B } = (await run(2)).components.schemas;
    assert.equal(A, B);
    assert.equal(A.maxLength, 40);
  });

  it("allows schema validation to be disabled and leaves dereference() independent", async () => {
    const options = { validate: { schema: false, maxRepeatedProperties: 0 } };
    const api = await SwaggerParser.validate(sharedApi(), options);
    const { First, Second } = api.components.schemas;
    assert.equal(First, Second);
    const resolved = await SwaggerParser.dereference(sharedApi(), { validate: { maxRepeatedProperties: 0 } });
    assert.deepEqual(api, resolved);
  });

  it("rejects invalid limits before starting the validator", async () => {
    for (const limit of [-1, 0.25, NaN, Infinity]) {
      await assert.rejects(SwaggerParser.validate(sharedApi(), { validate: { maxRepeatedProperties: limit } }), {
        name: "RangeError",
        message: /non-negative safe integer/,
      });
    }
  });
});
