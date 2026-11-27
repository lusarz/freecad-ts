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
import type { Vector2 } from '../../src/math/vector2.js';
import { readTopology, rootType, solidVolume } from './topology.js';

const rect = (x: number, y: number, w: number, h: number): Vector2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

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

describe('solidVolume (test helper) on a known prism', () => {
  it('gives the prism volume, and its negative for an inside-out copy', () => {
    const base = [0, 1, 2, 3].map((i) => ({ ...rect(0, 0, 4, 5)[i]!, z: 0 }));
    const brep = buildPrismBrep(base, { x: 0, y: 0, z: 3 });
    expect(solidVolume(readTopology(brep))).toBeCloseTo(60, 9);
    // Orientation comes from the topology: flipping every face in the shell turns it inside out.
    const reversedShell = brep.replace(/^Sh\n\n0101100\n(.*)$/m, (line) =>
      line.replace(/\+/g, '-'),
    );
    expect(solidVolume(readTopology(reversedShell))).toBeCloseTo(-60, 9);
  });
});

const outer = rect(0, 0, 20, 10);
const holeA = rect(2, 2, 4, 4); // area 16
const holeB = rect(10, 2, 4, 4); // area 16

describe.each([
  { plane: 'XY_Plane' as const },
  { plane: 'XZ_Plane' as const },
  { plane: 'YZ_Plane' as const },
])('buildCutPrismBrep on $plane', ({ plane }) => {
  const frame = STANDARD_PLANE_PLACEMENTS[plane];
  const base: CutPrism = { frame, outer, bottom: 1, top: 6, cuts: [] };

  it.each([
    { name: 'no cuts (plain prism)', cuts: [], volume: 1000 },
    {
      name: 'a through hole (pad inner loop)',
      cuts: [{ loop: holeA, from: -Infinity, to: Infinity }],
      volume: 1000 - 16 * 5,
    },
    {
      name: 'two recesses from the top, 2 deep',
      cuts: [
        { loop: holeA, from: 4, to: 6 },
        { loop: holeB, from: 4, to: 6 },
      ],
      volume: 1000 - 2 * 16 * 2,
    },
    {
      name: 'a recess from the bottom and a through-all pocket from the top',
      cuts: [
        { loop: holeA, from: 1, to: 2.5 },
        { loop: holeB, from: -Infinity, to: 6 },
      ],
      volume: 1000 - 16 * 1.5 - 16 * 5,
    },
    {
      name: 'a pocket deeper than the solid (clipped to a hole), from a sketch above it',
      cuts: [{ loop: holeA.slice().reverse(), from: -3, to: 9 }],
      volume: 1000 - 16 * 5,
    },
  ])('$name: valid topology and the expected volume', ({ cuts, volume }) => {
    const prism = { ...base, cuts };
    const topology = readTopology(buildCutPrismBrep(prism));
    expect(topology.problems).toEqual([]);
    expect(rootType(topology)).toBe('So');
    expect(cutPrismVolume(prism)).toBeCloseTo(volume, 9);
    expect(solidVolume(topology)).toBeCloseTo(volume, 9);
  });
});

describe('buildCutPrismBrep rejects what it cannot build', () => {
  const base: CutPrism = {
    frame: STANDARD_PLANE_PLACEMENTS.XY_Plane,
    outer,
    bottom: 0,
    top: 5,
    cuts: [],
  };
  it.each([
    { name: 'an enclosed void', cut: { loop: holeA, from: 1, to: 4 }, error: /enclosed void/ },
    { name: 'a cut above the solid', cut: { loop: holeA, from: 6, to: 8 }, error: /misses/ },
    { name: 'a cut below the solid', cut: { loop: holeA, from: -3, to: 0 }, error: /misses/ },
    {
      name: 'a cut touching the outline',
      cut: { loop: rect(0, 2, 4, 4), from: 3, to: 5 },
      error: /strictly inside/,
    },
    {
      name: 'a cut outside the outline',
      cut: { loop: rect(30, 2, 4, 4), from: 3, to: 5 },
      error: /strictly inside/,
    },
  ])('$name', ({ cut, error }) => {
    expect(() => buildCutPrismBrep({ ...base, cuts: [cut] })).toThrow(error);
  });

  it('overlapping or touching cuts', () => {
    for (const other of [rect(4, 4, 4, 4), rect(6, 2, 4, 4)]) {
      expect(() =>
        buildCutPrismBrep({
          ...base,
          cuts: [
            { loop: holeA, from: 3, to: 5 },
            { loop: other, from: -Infinity, to: Infinity },
          ],
        }),
      ).toThrow(/overlap or touch/);
    }
  });
});
