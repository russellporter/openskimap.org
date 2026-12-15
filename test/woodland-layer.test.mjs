import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WoodlandLayer,
  woodlandDrawRange,
} from "../src/components/WoodlandLayer.ts";

test("the zoom and dense forest cutoffs both limit the draw and the shader fade", () => {
  const points = new Float32Array(70000 * 4);
  for (let i = 0; i < points.length / 4; i++) points[4 * i + 3] = i / 70000;
  const low = points[4000 * 4 + 3];
  assert.deepEqual(woodlandDrawRange(points, low), {
    count: 4000,
    density: low,
  });
  assert.deepEqual(woodlandDrawRange(points, 1.12), {
    count: 16000,
    density: points[16000 * 4 + 3],
  });
  assert.deepEqual(woodlandDrawRange(points.subarray(0, 40), 1.12), {
    count: 10,
    density: 1.12,
  });
  assert.equal(woodlandDrawRange(new Float32Array(), 1).count, 0);
});

test("a failed shader compilation releases the program and keeps the flat forest fill", () => {
  const removed = [];
  const layer = new WoodlandLayer();
  layer.onAdd(
    {},
    {
      getExtension: () => ({}),
      createProgram: () => ({}),
      createShader: () => ({}),
      shaderSource() {},
      compileShader() {},
      getShaderParameter: () => false,
      deleteShader() {
        removed.push("shader");
      },
      deleteProgram(p) {
        if (p) removed.push("program");
      },
      createVertexArray: () => ({}),
      createBuffer: () => ({}),
      createTexture: () => ({}),
      deleteVertexArray() {},
      deleteBuffer() {},
      deleteTexture() {},
    },
  );
  assert.equal(layer.supported, false);
  assert.deepEqual(removed, ["shader", "program"]);
});
