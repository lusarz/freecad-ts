import { describe, expect, it } from 'vitest';
import { buildPrismBrep } from '../../src/brep/prism.js';
import type { Vector3 } from '../../src/math/vector3.js';

function parseSurfaces(brep: string): {
  point: Vector3;
  normal: Vector3;
  uDir: Vector3;
  vDir: Vector3;
}[] {
  const section = brep.slice(brep.indexOf('\nSurfaces '), brep.indexOf('\nTriangulations'));
  const lines = section.split('\n').filter((l) => l.startsWith('1 '));
  return lines.map((line) => {
    const nums = line.trim().split(/\s+/).slice(1).map(Number);
    return {
      point: { x: nums[0]!, y: nums[1]!, z: nums[2]! },
      normal: { x: nums[3]!, y: nums[4]!, z: nums[5]! },
      uDir: { x: nums[6]!, y: nums[7]!, z: nums[8]! },
      vDir: { x: nums[9]!, y: nums[10]!, z: nums[11]! },
    };
  });
}

function parseVertices(brep: string): Vector3[] {
  const lines = brep
    .split('\n')
    .filter((line) => /^-?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/.test(line.trim()));
  return lines.map((line) => {
    const [x, y, z] = line.trim().split(' ').map(Number);
    return { x: x!, y: y!, z: z! };
  });
}

const dot = (a: Vector3, b: Vector3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vector3, b: Vector3): Vector3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const length = (a: Vector3): number => Math.sqrt(dot(a, a));
const sub = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const centroid = (points: readonly Vector3[]): Vector3 => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
  z: points.reduce((s, p) => s + p.z, 0) / points.length,
});

describe.each([
  {
    name: 'rectangle (N=4)',
    base: [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 10, y: 20, z: 0 },
      { x: 0, y: 20, z: 0 },
    ],
  },
  {
    name: 'pentagon (N=5)',
    base: [0, 1, 2, 3, 4].map((i) => ({
      x: 10 * Math.cos((2 * Math.PI * i) / 5),
      y: 10 * Math.sin((2 * Math.PI * i) / 5),
      z: 0,
    })),
  },
])('buildPrismBrep — $name', ({ base }) => {
  const extrude: Vector3 = { x: 0, y: 0, z: 7 };
  const n = base.length;
  const brep = buildPrismBrep(base, extrude);

  it('has the expected record counts (7n+6 TShapes, 3n Curves, n+2 Surfaces, 6n Curve2ds)', () => {
    expect(brep).toContain(`TShapes ${7 * n + 6}`);
    expect(brep).toContain(`Curves ${3 * n}`);
    expect(brep).toContain(`Surfaces ${n + 2}`);
    expect(brep).toContain(`Curve2ds ${6 * n}`);
  });

  it('places exactly the bottom ring and the extruded top ring, nothing else', () => {
    const vertices = parseVertices(brep);
    expect(vertices).toHaveLength(2 * n);
    const expected = [...base, ...base.map((p) => ({ x: p.x, y: p.y, z: p.z + extrude.z }))];
    for (const e of expected) {
      expect(vertices.some((v) => close(v, e))).toBe(true);
    }
  });

  it('gives every face a unit normal with a right-handed (uDir x vDir = normal) basis', () => {
    const surfaces = parseSurfaces(brep);
    expect(surfaces).toHaveLength(n + 2);
    for (const s of surfaces) {
      expect(length(s.normal)).toBeCloseTo(1, 9);
      expect(length(s.uDir)).toBeCloseTo(1, 9);
      expect(length(s.vDir)).toBeCloseTo(1, 9);
      expect(dot(s.uDir, s.normal)).toBeCloseTo(0, 9);
      expect(dot(s.vDir, s.normal)).toBeCloseTo(0, 9);
      const computed = cross(s.uDir, s.vDir);
      expect(close(computed, s.normal, 1e-9)).toBe(true);
    }
  });

  it('points every face normal outward', () => {
    const surfaces = parseSurfaces(brep);
    const solidCentroid = centroid([
      ...base,
      ...base.map((p) => ({ x: p.x, y: p.y, z: p.z + extrude.z })),
    ]);
    for (const s of surfaces) {
      const outward = dot(s.normal, sub(s.point, solidCentroid));
      expect(outward).toBeGreaterThan(0);
    }
    // Specifically: the top cap's normal is the extrude direction, the bottom cap's is its negation.
    const top = surfaces.find((s) => close(s.normal, { x: 0, y: 0, z: 1 }));
    const bottom = surfaces.find((s) => close(s.normal, { x: 0, y: 0, z: -1 }));
    expect(top).toBeDefined();
    expect(bottom).toBeDefined();
  });

  it('rejects degenerate input', () => {
    expect(() => buildPrismBrep(base.slice(0, 2), extrude)).toThrow(RangeError);
    expect(() => buildPrismBrep(base, { x: 0, y: 0, z: 0 })).toThrow(RangeError);
  });
});

function close(a: Vector3, b: Vector3, tolerance = 1e-6): boolean {
  return (
    Math.abs(a.x - b.x) < tolerance &&
    Math.abs(a.y - b.y) < tolerance &&
    Math.abs(a.z - b.z) < tolerance
  );
}
