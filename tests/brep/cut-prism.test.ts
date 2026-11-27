import { describe, expect, it } from 'vitest';
import { buildCutPrismBrep, cutPrismVolume, type CutPrism } from '../../src/brep/cut-prism.js';
import { buildPrismBrep } from '../../src/brep/prism.js';
import { STANDARD_PLANE_PLACEMENTS } from '../../src/document/origin.js';
import {
  pointStrictlyInside,
  polygonsDisjoint,
  polygonStrictlyInside,
  simplePolygonProblem,
} from '../../src/math/polygon.js';
import { loopsDisjoint, loopStrictlyInside, type ProfileLoop } from '../../src/math/profile.js';
import type { Vector2 } from '../../src/math/vector2.js';
import { readTopology, rootType, solidVolume } from './topology.js';

const rect = (x: number, y: number, w: number, h: number): Vector2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const poly = (points: Vector2[]): ProfileLoop => ({ kind: 'polygon', points });
const box = (x: number, y: number, w: number, h: number): ProfileLoop => poly(rect(x, y, w, h));
const circle = (x: number, y: number, radius: number): ProfileLoop => ({
  kind: 'circle',
  center: { x, y },
  radius,
});

describe('polygon helpers', () => {
  it('rejects self-intersecting, degenerate and folded loops', () => {
    expect(simplePolygonProblem(rect(0, 0, 2, 1))).toBeUndefined();
    const bowtie = [
      { x: 0, y: 0 },
      { x: 4, y: 4 },
      { x: 4, y: 0 },
      { x: 0, y: 2 },
    ];
    expect(simplePolygonProblem(bowtie)).toMatch(/touch or cross/);
    expect(
      simplePolygonProblem([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 2, y: 0 },
      ]),
    ).toMatch(/zero area|overlap/);
    expect(
      simplePolygonProblem([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ]),
    ).toMatch(/at least 3/);
  });

  it('treats touching as not inside / not disjoint', () => {
    const outer = rect(0, 0, 10, 10);
    expect(pointStrictlyInside({ x: 5, y: 5 }, outer)).toBe(true);
    expect(pointStrictlyInside({ x: 10, y: 5 }, outer)).toBe(false);
    expect(polygonStrictlyInside(rect(1, 1, 2, 2), outer)).toBe(true);
    expect(polygonStrictlyInside(rect(0, 1, 2, 2), outer)).toBe(false); // shares an edge line
    expect(polygonsDisjoint(rect(1, 1, 2, 2), rect(4, 1, 2, 2))).toBe(true);
    expect(polygonsDisjoint(rect(1, 1, 2, 2), rect(3, 1, 2, 2))).toBe(false); // shared edge
    expect(polygonsDisjoint(rect(1, 1, 8, 8), rect(3, 3, 2, 2))).toBe(false); // nested
  });
});

describe('loop relations with circles (strict)', () => {
  it('inside', () => {
    expect(loopStrictlyInside(circle(5, 5, 2), box(0, 0, 10, 10))).toBe(true);
    expect(loopStrictlyInside(circle(2, 5, 2), box(0, 0, 10, 10))).toBe(false); // tangent
    expect(loopStrictlyInside(circle(12, 5, 1), box(0, 0, 10, 10))).toBe(false);
    expect(loopStrictlyInside(box(-1, -1, 2, 2), circle(0, 0, 2))).toBe(true);
    expect(loopStrictlyInside(box(-1, -1, 3, 2), circle(0, 0, 2))).toBe(false); // corner out
    expect(loopStrictlyInside(circle(1, 0, 1), circle(0, 0, 3))).toBe(true);
    expect(loopStrictlyInside(circle(1, 0, 2), circle(0, 0, 3))).toBe(false); // internally tangent
  });
  it('disjoint', () => {
    expect(loopsDisjoint(circle(0, 0, 1), circle(3, 0, 1))).toBe(true);
    expect(loopsDisjoint(circle(0, 0, 1), circle(2, 0, 1))).toBe(false); // tangent
    expect(loopsDisjoint(circle(0, 0, 1), circle(0, 0, 3))).toBe(false); // nested
    expect(loopsDisjoint(circle(5, 5, 1), box(7, 0, 2, 10))).toBe(true);
    expect(loopsDisjoint(circle(5, 5, 2), box(7, 0, 2, 10))).toBe(false); // tangent
    expect(loopsDisjoint(circle(5, 5, 1), box(0, 0, 10, 10))).toBe(false); // inside the box
    expect(loopsDisjoint(box(4, 4, 1, 1), circle(5, 5, 3))).toBe(false); // box inside circle
  });
});

describe('solidVolume (test helper) on a known prism', () => {
  it('gives the prism volume, and its negative for an inside-out copy', () => {
    const base = [0, 1, 2, 3].map((i) => ({ ...rect(0, 0, 4, 5)[i]!, z: 0 }));
    const brep = buildPrismBrep(base, { x: 0, y: 0, z: 3 });
    expect(solidVolume(readTopology(brep), brep)).toBeCloseTo(60, 9);
    // Orientation comes from the topology: flipping every face in the shell turns it inside out.
    const reversedShell = brep.replace(/^Sh\n\n0101100\n(.*)$/m, (line) =>
      line.replace(/\+/g, '-'),
    );
    expect(solidVolume(readTopology(reversedShell), reversedShell)).toBeCloseTo(-60, 9);
  });
});

const outer = box(0, 0, 20, 10);
const holeA = box(2, 2, 4, 4); // area 16
const holeB = box(10, 2, 4, 4); // area 16
const roundA = circle(16, 5, 2); // area 4 pi
const PI = Math.PI;

describe.each([
  { plane: 'XY_Plane' as const },
  { plane: 'XZ_Plane' as const },
  { plane: 'YZ_Plane' as const },
])('buildCutPrismBrep on $plane', ({ plane }) => {
  const frame = STANDARD_PLANE_PLACEMENTS[plane];
  const base: CutPrism = { frame, outer, bottom: 1, top: 6, steps: [] };

  it.each([
    { name: 'no cuts (plain prism)', steps: [], volume: 1000 },
    {
      name: 'a through hole (pad inner loop)',
      steps: [{ loop: holeA, from: -Infinity, to: Infinity }],
      volume: 1000 - 16 * 5,
    },
    {
      name: 'two recesses from the top, 2 deep',
      steps: [
        { loop: holeA, from: 4, to: 6 },
        { loop: holeB, from: 4, to: 6 },
      ],
      volume: 1000 - 2 * 16 * 2,
    },
    {
      name: 'a recess from the bottom and a through-all pocket from the top',
      steps: [
        { loop: holeA, from: 1, to: 2.5 },
        { loop: holeB, from: -Infinity, to: 6 },
      ],
      volume: 1000 - 16 * 1.5 - 16 * 5,
    },
    {
      name: 'a pocket deeper than the solid (clipped to a hole), from a sketch above it',
      steps: [{ loop: poly(rect(2, 2, 4, 4).reverse()), from: -3, to: 9 }],
      volume: 1000 - 16 * 5,
    },
    {
      name: 'a round through hole',
      steps: [{ loop: roundA, from: -Infinity, to: Infinity }],
      volume: 1000 - 4 * PI * 5,
    },
    {
      name: 'a round blind pocket from the top next to a square one',
      steps: [
        { loop: roundA, from: 3, to: 6 },
        { loop: holeA, from: 3, to: 6 },
      ],
      volume: 1000 - 4 * PI * 3 - 16 * 3,
    },
    {
      name: 'a round recess from the bottom',
      steps: [{ loop: roundA, from: 0, to: 2 }],
      volume: 1000 - 4 * PI * 1,
    },
    {
      name: 'a round outline (cylinder)',
      outer: circle(0, 0, 4),
      steps: [],
      volume: 16 * PI * 5,
    },
    {
      name: 'a tube (round outline, round through hole)',
      outer: circle(0, 0, 4),
      steps: [{ loop: circle(0, 0, 2), from: -Infinity, to: Infinity }],
      volume: (16 - 4) * PI * 5,
    },
    {
      name: 'a round outline with a square blind pocket',
      outer: circle(0, 0, 4),
      steps: [{ loop: box(-1, -1, 2, 2), from: 4, to: 6 }],
      volume: 16 * PI * 5 - 4 * 2,
    },
    // Nested cuts (heights: bottom 1, top 6).
    {
      name: 'nested: a round seat 2 deep with an axle hole through its floor',
      steps: [
        { loop: circle(15, 5, 3), from: 4, to: 6 },
        { loop: circle(15, 5, 1), from: -Infinity, to: 6 },
      ],
      volume: 1000 - 9 * PI * 2 - PI * 3,
    },
    {
      name: 'nested: the same, axle hole added first',
      steps: [
        { loop: circle(15, 5, 1), from: -Infinity, to: 6 },
        { loop: circle(15, 5, 3), from: 4, to: 6 },
      ],
      volume: 1000 - 9 * PI * 2 - PI * 3,
    },
    {
      name: 'nested: a counterbore (square 2 deep, round 4 deep inside it)',
      steps: [
        { loop: box(2, 2, 6, 6), from: 4, to: 6 },
        { loop: circle(5, 5, 1), from: 2, to: 6 },
      ],
      volume: 1000 - 36 * 2 - PI * 2,
    },
    {
      name: 'nested: a seat from the top over a recess from the bottom (a membrane between)',
      steps: [
        { loop: box(2, 2, 6, 6), from: 3, to: 6 },
        { loop: circle(5, 5, 1), from: -Infinity, to: 2 },
      ],
      volume: 1000 - 36 * 3 - PI * 1,
    },
    {
      name: 'nested: three cuts in one seat floor, one of them nested again',
      steps: [
        { loop: box(2, 1, 10, 8), from: 4, to: 6 },
        { loop: circle(5, 5, 1.5), from: -Infinity, to: 6 },
        { loop: box(8, 3, 3, 4), from: 2, to: 6 },
        { loop: circle(9.5, 5, 1), from: -Infinity, to: Infinity },
      ],
      volume: 1000 - 80 * 2 - 2.25 * PI * 3 - 12 * 2 - PI * 1,
    },
    // Bosses (later pads), heights: bottom 1, top 6.
    {
      name: 'boss: a round boss on top',
      steps: [{ loop: circle(5, 5, 2), from: 6, to: 9, kind: 'add' as const }],
      volume: 1000 + 4 * PI * 3,
    },
    {
      name: 'boss: a square boss below (negative-offset sketch)',
      steps: [{ loop: box(2, 2, 4, 4), from: -1, to: 1, kind: 'add' as const }],
      volume: 1000 + 16 * 2,
    },
    {
      name: 'boss: a round boss with a hole pocketed through it and the plate',
      steps: [
        { loop: circle(15, 5, 3), from: 6, to: 9, kind: 'add' as const },
        { loop: circle(15, 5, 1), from: -Infinity, to: 9 },
      ],
      volume: 1000 + 9 * PI * 3 - PI * 8,
    },
    {
      name: 'boss: rising from a seat floor past the top',
      steps: [
        { loop: box(2, 2, 6, 6), from: 4, to: 6 },
        { loop: circle(5, 5, 1), from: 4, to: 8, kind: 'add' as const },
      ],
      volume: 1000 - 36 * 2 + PI * 4,
    },
    {
      name: 'boss: a square boss with a round pocket into its top',
      steps: [
        { loop: box(2, 2, 6, 6), from: 6, to: 10, kind: 'add' as const },
        { loop: circle(5, 5, 1), from: 8, to: 10 },
      ],
      volume: 1000 + 36 * 4 - PI * 2,
    },
    {
      name: 'boss: stacked round bosses',
      steps: [
        { loop: circle(10, 5, 4), from: 6, to: 8, kind: 'add' as const },
        { loop: circle(10, 5, 2), from: 8, to: 10, kind: 'add' as const },
      ],
      volume: 1000 + 16 * PI * 2 + 4 * PI * 2,
    },
  ])('$name: valid topology and the expected volume', ({ steps, volume, ...rest }) => {
    const prism: CutPrism = {
      ...base,
      ...('outer' in rest ? { outer: rest.outer } : {}),
      steps,
    };
    const brep = buildCutPrismBrep(prism);
    const topology = readTopology(brep);
    expect(topology.problems).toEqual([]);
    expect(rootType(topology)).toBe('So');
    expect(cutPrismVolume(prism)).toBeCloseTo(volume, 9);
    expect(solidVolume(topology, brep)).toBeCloseTo(volume, 9);
  });
});

describe('buildCutPrismBrep rejects what it cannot build', () => {
  const base: CutPrism = {
    frame: STANDARD_PLANE_PLACEMENTS.XY_Plane,
    outer,
    bottom: 0,
    top: 5,
    steps: [],
  };
  it.each([
    { name: 'an enclosed void', cut: { loop: holeA, from: 1, to: 4 }, error: /enclosed void/ },
    { name: 'a cut above the solid', cut: { loop: holeA, from: 6, to: 8 }, error: /misses/ },
    { name: 'a cut below the solid', cut: { loop: holeA, from: -3, to: 0 }, error: /misses/ },
    {
      name: 'a cut touching the outline',
      cut: { loop: box(0, 2, 4, 4), from: 3, to: 5 },
      error: /strictly inside/,
    },
    {
      name: 'a cut outside the outline',
      cut: { loop: box(30, 2, 4, 4), from: 3, to: 5 },
      error: /strictly inside/,
    },
    {
      name: 'a round cut tangent to the outline',
      cut: { loop: circle(2, 5, 2), from: 3, to: 5 },
      error: /strictly inside/,
    },
  ])('$name', ({ cut, error }) => {
    expect(() => buildCutPrismBrep({ ...base, steps: [cut] })).toThrow(error);
  });

  it('overlapping or touching cuts', () => {
    for (const other of [box(4, 4, 4, 4), box(6, 2, 4, 4), circle(7, 4, 1), circle(5, 4, 1)]) {
      expect(() =>
        buildCutPrismBrep({
          ...base,
          steps: [
            { loop: holeA, from: 3, to: 5 },
            { loop: other, from: -Infinity, to: Infinity },
          ],
        }),
      ).toThrow(/overlap or touch/);
    }
  });

  it.each([
    {
      name: 'a nested cut leaving a void under the seat floor',
      inner: { loop: circle(4, 4, 1), from: 1, to: 2 },
      error: /enclosed void/,
    },
    {
      name: 'a nested cut that removes nothing (stays inside the seat)',
      inner: { loop: circle(4, 4, 1), from: 3.5, to: 5 },
      error: /misses the solid there/,
    },
  ])('$name', ({ inner, error }) => {
    expect(() =>
      buildCutPrismBrep({ ...base, steps: [{ loop: holeA, from: 3, to: 5 }, inner] }),
    ).toThrow(error);
  });

  it('a cut inside a through hole (nothing left to cut)', () => {
    expect(() =>
      buildCutPrismBrep({
        ...base,
        steps: [
          { loop: holeA, from: -Infinity, to: Infinity },
          { loop: circle(4, 4, 1), from: 2, to: 5 },
        ],
      }),
    ).toThrow(/already cut through/);
  });

  it.each([
    {
      name: 'a boss floating above the top',
      steps: [{ loop: circle(5, 5, 2), from: 7, to: 9, kind: 'add' as const }],
      error: /float off the solid/,
    },
    {
      name: 'a boss standing in a through hole',
      steps: [
        { loop: holeA, from: -Infinity, to: Infinity },
        { loop: circle(4, 4, 1), from: 2, to: 4, kind: 'add' as const },
      ],
      error: /isn't attached to the rest of the solid/,
    },
    {
      name: 'a boss inside the solid (adds nothing)',
      steps: [{ loop: circle(4, 4, 1), from: 1, to: 3, kind: 'add' as const }],
      error: /adds nothing/,
    },
  ])('$name', ({ steps, error }) => {
    expect(() => buildCutPrismBrep({ ...base, steps })).toThrow(error);
  });
});
