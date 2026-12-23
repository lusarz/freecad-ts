import { describe, expect, it } from 'vitest';
import { buildSolidBrep, type SolidEdge, type SolidFace, type SolidSurface } from '../../src/brep/solid.js';
import type { Vector3 } from '../../src/math/vector3.js';
import { readTopology, rootType, solidVolume } from './topology.js';

/**
 * `buildSolidBrep`'s input checks: each test starts from a valid solid and breaks one thing, so a
 * caller's bug throws a clear error instead of writing a shape OCCT would reject or misread.
 */

const X: Vector3 = { x: 1, y: 0, z: 0 };
const Y: Vector3 = { x: 0, y: 1, z: 0 };
const Z: Vector3 = { x: 0, y: 0, z: 1 };
const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };

interface Solid {
  vertices: Vector3[];
  edges: SolidEdge[];
  faces: SolidFace[];
}

/** A radius-1 cylinder from z = 0 to 2: edge 0 is the seam (written first, so its checks run
 * first), 1 and 2 the bottom and top circles; faces: wall, top, bottom. */
function cylinder(): Solid {
  return {
    vertices: [X, { x: 1, y: 0, z: 2 }],
    edges: [
      { kind: 'line', start: 0, end: 1 },
      { kind: 'circle', vertex: 0, center: ORIGIN, axis: Z, xDir: X, radius: 1 },
      { kind: 'circle', vertex: 1, center: { x: 0, y: 0, z: 2 }, axis: Z, xDir: X, radius: 1 },
    ],
    faces: [
      {
        surface: { kind: 'cylinder', origin: ORIGIN, axis: Z, xDir: X, radius: 1, normalTowardAxis: false },
        wires: [
          [
            { edge: 1, forward: true },
            { edge: 0, forward: true },
            { edge: 2, forward: false },
            { edge: 0, forward: false },
          ],
        ],
      },
      {
        surface: { kind: 'plane', origin: { x: 0, y: 0, z: 2 }, normal: Z, xDir: X },
        wires: [[{ edge: 2, forward: true }]],
      },
      { surface: { kind: 'plane', origin: ORIGIN, normal: neg(Z), xDir: X }, wires: [[{ edge: 1, forward: false }]] },
    ],
  };
}

/** A half cylinder (a "D": an arc from angle 0 to pi and the diameter back), radius 1, from z = 0
 * to 1. Edges 0 and 1 are the vertical lines at (1, 0) and (-1, 0) — rulings of the round wall —
 * 2 and 3 the low and high arcs, 4 and 5 the low and high diameter lines. Faces: round wall, flat
 * wall, top, bottom. */
function halfCylinder(): Solid {
  return {
    vertices: [X, neg(X), { x: 1, y: 0, z: 1 }, { x: -1, y: 0, z: 1 }],
    edges: [
      { kind: 'line', start: 0, end: 2 },
      { kind: 'line', start: 1, end: 3 },
      { kind: 'arc', start: 0, end: 1, from: 0, to: Math.PI, center: ORIGIN, axis: Z, xDir: X, radius: 1 },
      { kind: 'arc', start: 2, end: 3, from: 0, to: Math.PI, center: Z, axis: Z, xDir: X, radius: 1 },
      { kind: 'line', start: 1, end: 0 },
      { kind: 'line', start: 3, end: 2 },
    ],
    faces: [
      {
        surface: { kind: 'cylinder', origin: ORIGIN, axis: Z, xDir: X, radius: 1, normalTowardAxis: false },
        wires: [
          [
            { edge: 2, forward: true },
            { edge: 1, forward: true },
            { edge: 3, forward: false },
            { edge: 0, forward: false },
          ],
        ],
      },
      {
        surface: { kind: 'plane', origin: neg(X), normal: neg(Y), xDir: Z },
        wires: [
          [
            { edge: 4, forward: true },
            { edge: 0, forward: true },
            { edge: 5, forward: false },
            { edge: 1, forward: false },
          ],
        ],
      },
      {
        surface: { kind: 'plane', origin: Z, normal: Z, xDir: X },
        wires: [
          [
            { edge: 3, forward: true },
            { edge: 5, forward: true },
          ],
        ],
      },
      {
        surface: { kind: 'plane', origin: ORIGIN, normal: neg(Z), xDir: X },
        wires: [
          [
            { edge: 4, forward: false },
            { edge: 2, forward: false },
          ],
        ],
      },
    ],
  };
}

function neg(v: Vector3): Vector3 {
  return { x: -v.x, y: -v.y, z: -v.z };
}

function build(solid: Solid): string {
  return buildSolidBrep(solid.vertices, solid.edges, solid.faces);
}

/** `solid` with face f's surface replaced. */
function withSurface(solid: Solid, f: number, surface: SolidSurface): Solid {
  return { ...solid, faces: solid.faces.map((face, i) => (i === f ? { ...face, surface } : face)) };
}

/** `solid` with edge e replaced. */
function withEdge(solid: Solid, e: number, edge: SolidEdge): Solid {
  return { ...solid, edges: solid.edges.map((old, i) => (i === e ? edge : old)) };
}

const cylinderWall = (changes: Partial<Extract<SolidSurface, { kind: 'cylinder' }>>): SolidSurface => ({
  kind: 'cylinder',
  origin: ORIGIN,
  axis: Z,
  xDir: X,
  radius: 1,
  normalTowardAxis: false,
  ...changes,
});

describe('buildSolidBrep fixtures', () => {
  it.each([
    ['a cylinder', cylinder(), 2 * Math.PI],
    ['a half cylinder', halfCylinder(), Math.PI / 2],
  ])('writes %s as one solid of the right volume', (_name, solid, volume) => {
    const brep = build(solid);
    const topology = readTopology(brep);
    expect(rootType(topology)).toBe('So');
    expect(solidVolume(topology, brep)).toBeCloseTo(volume, 6);
  });
});

describe('buildSolidBrep topology checks', () => {
  it('rejects an edge index no edge has', () => {
    const solid = cylinder();
    solid.faces[1] = { ...solid.faces[1]!, wires: [[{ edge: 9, forward: true }]] };
    expect(() => build(solid)).toThrow('Face 1 uses missing edge 9');
  });

  it('rejects a vertex index no vertex has', () => {
    expect(() => build(withEdge(cylinder(), 0, { kind: 'line', start: 0, end: 7 }))).toThrow(
      'Edge 0 uses missing vertex 7',
    );
  });

  it('rejects an edge used twice the same way', () => {
    const solid = cylinder();
    solid.faces[1] = { ...solid.faces[1]!, wires: [[{ edge: 2, forward: false }]] };
    expect(() => build(solid)).toThrow(
      /Edge 2 must be used exactly twice, once in each direction \(it is used - by face 0, - by face 1\)/,
    );
  });

  it('rejects an edge no face uses', () => {
    const solid = cylinder();
    solid.edges.push({ kind: 'line', start: 0, end: 1 });
    expect(() => build(solid)).toThrow('Edge 3 must be used exactly twice, once in each direction (it is used never)');
  });
});

describe('buildSolidBrep edge checks', () => {
  it('rejects a zero-length line', () => {
    expect(() => build(withEdge(halfCylinder(), 0, { kind: 'line', start: 0, end: 0 }))).toThrow(
      'Edge 0 has zero length',
    );
  });

  it.each([0, 2 * Math.PI])('rejects an arc sweeping %s', (sweep) => {
    const arc = halfCylinder().edges[2] as Extract<SolidEdge, { kind: 'arc' }>;
    expect(() => build(withEdge(halfCylinder(), 2, { ...arc, to: arc.from + sweep }))).toThrow(
      'Edge 2: an arc needs 0 < to - from < 2pi',
    );
  });

  it("rejects a circle whose vertex isn't on it", () => {
    const circle = cylinder().edges[1] as Extract<SolidEdge, { kind: 'circle' }>;
    expect(() => build(withEdge(cylinder(), 1, { ...circle, vertex: 1 }))).toThrow(
      "Edge 1: its vertices aren't the curve's points at its ends",
    );
  });

  it("rejects a line off its face's plane", () => {
    const solid = withSurface(halfCylinder(), 1, {
      kind: 'plane',
      origin: { x: -1, y: 0.5, z: 0 },
      normal: neg(Y),
      xDir: Z,
    });
    expect(() => build(solid)).toThrow(/^Edge 0 is .* off its face's plane$/);
  });

  it("rejects a circle not parallel to its face's plane", () => {
    const tilted = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    const solid = withSurface(cylinder(), 1, {
      kind: 'plane',
      origin: { x: 0, y: 0, z: 2 },
      normal: tilted,
      xDir: { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
    });
    expect(() => build(solid)).toThrow("Edge 2: circle isn't parallel to face 1's plane");
  });
});

describe('buildSolidBrep surface checks', () => {
  it("rejects a plane whose xDir isn't in the plane", () => {
    expect(() => build(withSurface(cylinder(), 1, { kind: 'plane', origin: Z, normal: Z, xDir: Z }))).toThrow(
      "A plane's xDir must be perpendicular to its normal",
    );
  });

  it("rejects a cylinder whose xDir isn't perpendicular to its axis", () => {
    expect(() => build(withSurface(cylinder(), 0, cylinderWall({ xDir: Z })))).toThrow(
      "A cylinder's xDir must be perpendicular to its axis",
    );
  });

  it('rejects a cylinder of zero radius', () => {
    expect(() => build(withSurface(cylinder(), 0, cylinderWall({ radius: 0 })))).toThrow(
      'A cylinder needs a positive radius',
    );
  });
});

describe('buildSolidBrep pcurve checks on cylinders', () => {
  const tiltedAxis = cylinderWall({ axis: { x: 0, y: 0.6, z: 0.8 } });

  it("rejects a seam that doesn't run along the axis", () => {
    expect(() => build(withSurface(cylinder(), 0, tiltedAxis))).toThrow(
      "Edge 0 lies on a cylinder but isn't parallel to its axis",
    );
  });

  it("rejects a seam that isn't at u = 0", () => {
    expect(() => build(withSurface(cylinder(), 0, cylinderWall({ xDir: Y })))).toThrow(
      "Edge 0 isn't the cylinder's seam (at u = 0 on its surface)",
    );
  });

  it('rejects a circle parameterized unlike its cylinder', () => {
    expect(() => build(withSurface(cylinder(), 0, cylinderWall({ normalTowardAxis: true })))).toThrow(
      "Edge 1: circle doesn't match its cylinder (same axis, radius, x and y directions needed)",
    );
  });

  it("rejects a ruling that doesn't run along the axis", () => {
    expect(() => build(withSurface(halfCylinder(), 0, tiltedAxis))).toThrow(
      "Edge 0 lies on a cylinder but isn't parallel to its axis",
    );
  });

  it("rejects a ruling that isn't on its cylinder", () => {
    expect(() => build(withSurface(halfCylinder(), 0, cylinderWall({ radius: 2 })))).toThrow(
      "Edge 0 isn't on its cylinder",
    );
  });

  it("rejects a ruling outside its face's angle range", () => {
    expect(() => build(withSurface(halfCylinder(), 0, cylinderWall({ xDir: Y })))).toThrow(
      "Edge 0 lies outside its cylinder face's angular range",
    );
  });
});
