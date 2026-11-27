import { describe, expect, it } from 'vitest';
import { cutPrismVolume, type CutPrism } from '../../src/brep/cut-prism.js';
import { buildFeatureSolid, type SolidFeature } from '../../src/brep/feature-solid.js';
import { STANDARD_PLANE_PLACEMENTS as PLANES, type StandardPlaneName } from '../../src/document/origin.js';
import type { ProfileLoop } from '../../src/math/profile.js';
import { readTopology, rootType, solidVolume } from './topology.js';

const PI = Math.PI;
const DEG = PI / 180;
const box = (x: number, y: number, w: number, h: number): ProfileLoop => ({
  kind: 'polygon',
  points: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
});
const circle = (x: number, y: number, r: number): ProfileLoop => ({ kind: 'circle', center: { x, y }, radius: r });
/** A stadium around (x0, y)-(x1, y). */
const slot = (x0: number, x1: number, y: number, r: number): ProfileLoop => ({
  kind: 'path',
  segments: [
    { kind: 'line', start: { x: x0, y: y - r }, end: { x: x1, y: y - r } },
    { kind: 'arc', center: { x: x1, y }, radius: r, from: -90 * DEG, to: 90 * DEG },
    { kind: 'line', start: { x: x1, y: y + r }, end: { x: x0, y: y + r } },
    { kind: 'arc', center: { x: x0, y }, radius: r, from: 90 * DEG, to: 270 * DEG },
  ],
});
const roundedBox = (x: number, y: number, w: number, h: number, r: number): ProfileLoop => ({
  kind: 'path',
  segments: [
    { kind: 'line', start: { x: x + r, y }, end: { x: x + w - r, y } },
    { kind: 'arc', center: { x: x + w - r, y: y + r }, radius: r, from: -90 * DEG, to: 0 },
    { kind: 'line', start: { x: x + w, y: y + r }, end: { x: x + w, y: y + h - r } },
    { kind: 'arc', center: { x: x + w - r, y: y + h - r }, radius: r, from: 0, to: 90 * DEG },
    { kind: 'line', start: { x: x + w - r, y: y + h }, end: { x: x + r, y: y + h } },
    { kind: 'arc', center: { x: x + r, y: y + h - r }, radius: r, from: 90 * DEG, to: 180 * DEG },
    { kind: 'line', start: { x, y: y + h - r }, end: { x, y: y + r } },
    { kind: 'arc', center: { x: x + r, y: y + r }, radius: r, from: 180 * DEG, to: 270 * DEG },
  ],
});

const add = (plane: StandardPlaneName, loops: ProfileLoop[], from: number, to: number): SolidFeature => ({
  frame: PLANES[plane],
  loops,
  from,
  to,
  kind: 'add',
});
const cut = (plane: StandardPlaneName, loops: ProfileLoop[], from: number, to: number): SolidFeature => ({
  frame: PLANES[plane],
  loops,
  from,
  to,
  kind: 'cut',
});

/** Builds the solid and checks it independently: topology references, closed wires, a solid
 * root, and the volume read back from the written BRep (which also checks orientation). */
function check(features: SolidFeature[], volume: number): string {
  const { brep, volume: own } = buildFeatureSolid(features);
  const topology = readTopology(brep);
  expect(topology.problems).toEqual([]);
  expect(rootType(topology)).toBe('So');
  expect(own).toBeCloseTo(volume, 6);
  expect(solidVolume(topology, brep)).toBeCloseTo(volume, 6);
  return brep;
}

/** Circle-segment area beyond a chord at distance d from the centre. */
const segmentArea = (r: number, d: number) => r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);
/** Integral of sqrt(r^2 - x^2) over [-a, a]. */
const halfDiscStrip = (r: number, a: number) => a * Math.sqrt(r * r - a * a) + r * r * Math.asin(a / r);

describe('buildFeatureSolid agrees with CutPrism where both apply', () => {
  const asFeatures = (prism: CutPrism): SolidFeature[] => [
    { frame: prism.frame, loops: [prism.outer], from: prism.bottom, to: prism.top, kind: 'add' },
    ...prism.steps.map((s) => ({ frame: prism.frame, loops: [s.loop], from: s.from, to: s.to, kind: s.kind ?? 'cut' })),
  ];
  const cases: [string, Omit<CutPrism, 'frame'>][] = [
    [
      'a through hole and a blind recess',
      {
        outer: box(0, 0, 30, 20),
        bottom: 0,
        top: 6,
        steps: [
          { loop: box(2, 2, 4, 4), from: -Infinity, to: Infinity },
          { loop: box(10, 4, 6, 6), from: 3, to: 6 },
        ],
      },
    ],
    [
      'a round seat with an axle hole through its floor',
      {
        outer: box(0, 0, 30, 20),
        bottom: 0,
        top: 8,
        steps: [
          { loop: circle(8, 10, 5), from: 4, to: 8 },
          { loop: circle(8, 10, 1.5), from: -Infinity, to: 8 },
        ],
      },
    ],
    [
      'the same seat from both faces with a hole between',
      {
        outer: box(0, 0, 20, 20),
        bottom: 0,
        top: 10,
        steps: [
          { loop: circle(10, 10, 5.05), from: 6, to: 10 },
          { loop: circle(10, 10, 5.05), from: 0, to: 4 },
          { loop: circle(10, 10, 1.5), from: -Infinity, to: 10 },
        ],
      },
    ],
    [
      'bosses: a standoff with a hole, a rib below, a pin in a seat',
      {
        outer: box(0, 0, 40, 30),
        bottom: 0,
        top: 3,
        steps: [
          { loop: circle(8, 8, 3.5), from: 3, to: 9, kind: 'add' },
          { loop: circle(8, 8, 1.6), from: -Infinity, to: 9 },
          { loop: box(15, 2, 20, 4), from: -2, to: 0, kind: 'add' },
          { loop: box(20, 14, 12, 12), from: 1, to: 3 },
          { loop: circle(26, 20, 1), from: 1, to: 6, kind: 'add' },
        ],
      },
    ],
    [
      'a rounded outline with slots and a rounded pocket',
      {
        outer: roundedBox(0, 0, 40, 20, 4),
        bottom: 0,
        top: 4,
        steps: [
          { loop: slot(8, 16, 6, 2), from: -Infinity, to: Infinity },
          { loop: roundedBox(22, 6, 12, 8, 2), from: 2, to: 4 },
        ],
      },
    ],
    [
      'a round plate with a square recess on each face',
      {
        outer: circle(0, 0, 10),
        bottom: 0,
        top: 6,
        steps: [
          { loop: box(-3, -3, 6, 6), from: 4, to: 6 },
          { loop: box(-3, -3, 6, 6), from: 0, to: 2 },
        ],
      },
    ],
  ];
  for (const plane of ['XY_Plane', 'XZ_Plane', 'YZ_Plane'] as const) {
    it.each(cases)(`%s (${plane})`, (_, prism) => {
      const full = { ...prism, frame: PLANES[plane] };
      check(asFeatures(full), cutPrismVolume(full));
    });
  }
});

describe('buildFeatureSolid: cuts and pads crossing the outline', () => {
  const plate = add('XY_Plane', [box(0, 0, 40, 20)], 0, 5);

  it('a square notch through an edge', () => {
    check([plate, cut('XY_Plane', [box(-5, 8, 10, 4)], -Infinity, 5)], 4000 - 5 * 4 * 5);
  });

  it('a slot running off an edge (an open-ended slot)', () => {
    check([plate, cut('XY_Plane', [slot(35, 45, 10, 3)], -Infinity, 5)], 4000 - (5 * 6 + 4.5 * PI) * 5);
  });

  it('a round blind pocket over a corner', () => {
    check([plate, cut('XY_Plane', [circle(40, 20, 4)], 3, 5)], 4000 - 4 * PI * 2);
  });

  it('two overlapping round pockets of different depths', () => {
    const lens = 2 * segmentArea(3, 2);
    check(
      [plate, cut('XY_Plane', [circle(10, 10, 3)], 3, 5), cut('XY_Plane', [circle(14, 10, 3)], 2, 5)],
      4000 - 9 * PI * 2 - 9 * PI * 3 + lens * 2,
    );
  });

  it('a boss overhanging the edge', () => {
    check([plate, add('XY_Plane', [box(30, 5, 20, 10)], 5, 8)], 4000 + 20 * 10 * 3);
  });

  it('a ring-shaped boss (a tube) from nested loops in one feature', () => {
    check([plate, add('XY_Plane', [circle(10, 10, 4), circle(10, 10, 2)], 5, 9)], 4000 + 12 * PI * 4);
  });
});

describe('buildFeatureSolid: features along other axes', () => {
  it('the rc-car axle block: a boss under a plate, bored along X from both ends', () => {
    check(
      [
        add('XY_Plane', [box(-30, -20, 60, 40)], 0, 3),
        add('XY_Plane', [box(-18, -8.5, 36, 17)], -17, 0),
        cut('YZ_Plane', [circle(0, -8.5, 5.05)], 14, 18),
        cut('YZ_Plane', [circle(0, -8.5, 5.05)], -18, -14),
        cut('YZ_Plane', [circle(0, -8.5, 3)], -14, 14),
      ],
      7200 + 36 * 17 * 17 - 2 * PI * 5.05 ** 2 * 4 - PI * 9 * 28,
    );
  });

  it('a window through both walls of a tube (round faces wrapping past openings)', () => {
    const tube = add('XY_Plane', [circle(0, 0, 10), circle(0, 0, 8)], 0, 20);
    // XZ: sketch y = global Z, cutting towards +Y from y = -20.
    const window = cut('XZ_Plane', [box(-3, 8, 6, 4)], -Infinity, 20);
    const wall = halfDiscStrip(10, 3) - halfDiscStrip(8, 3);
    check([tube, window], 36 * PI * 20 - 2 * 4 * wall);
  });

  it('a slot cut sideways through rounded corners', () => {
    const plate = add('XY_Plane', [roundedBox(0, 0, 40, 20, 5)], 0, 10);
    const groove = cut('XZ_Plane', [box(-2, 4, 8, 2)], -Infinity, 1);
    check([plate, groove], (800 - 25 * (4 - PI)) * 10 - 2 * (70 + 12.5 * PI));
  });

  it('a set screw from a milled flat onto the flat of a D bore', () => {
    const h = Math.sqrt(1.5 ** 2 - 1);
    const a0 = Math.acos(1 / 1.5);
    const dBore: ProfileLoop = {
      kind: 'path',
      segments: [
        { kind: 'line', start: { x: 1, y: -h }, end: { x: 1, y: h } },
        { kind: 'arc', center: { x: 0, y: 0 }, radius: 1.5, from: a0, to: 2 * PI - a0 },
      ],
    };
    check(
      [
        add('XY_Plane', [circle(0, 0, 5)], 0, 9),
        cut('XY_Plane', [dBore], -Infinity, 9),
        cut('XY_Plane', [box(4, -4, 3, 8)], 0, 9),
        cut('YZ_Plane', [circle(0, 4.5, 0.8)], 1, 4),
      ],
      (25 * PI - (2.25 * PI - segmentArea(1.5, 1)) - segmentArea(5, 4)) * 9 - 0.64 * PI * 3,
    );
  });

  it('a lip padded along X onto an inside wall', () => {
    const tray = [add('XY_Plane', [box(0, 0, 70, 30)], 0, 15), cut('XY_Plane', [box(2, 2, 66, 26)], 2, 15)];
    check([...tray, add('YZ_Plane', [box(2, 12, 1, 1)], 10, 25)], 31500 - 66 * 26 * 13 + 15);
  });
});

describe('buildFeatureSolid: what it rejects', () => {
  it('a radial hole into a round wall (a curve that is neither a line nor a circle)', () => {
    expect(() =>
      buildFeatureSolid([
        add('XY_Plane', [circle(0, 0, 5)], 0, 9),
        cut('XY_Plane', [circle(0, 0, 1.5)], -Infinity, 9),
        cut('YZ_Plane', [circle(0, 4.5, 0.8)], 0, 6),
      ]),
    ).toThrow(/neither a line nor a circle/);
  });

  it('a cut splitting the solid in two', () => {
    expect(() =>
      buildFeatureSolid([
        add('XY_Plane', [box(0, 0, 40, 20)], 0, 5),
        cut('XZ_Plane', [box(18, -1, 4, 7)], -Infinity, 1),
      ]),
    ).toThrow(/separate pieces/);
  });

  it('a sideways cut buried inside the solid', () => {
    expect(() =>
      buildFeatureSolid([add('XY_Plane', [box(0, 0, 40, 20)], 0, 10), cut('XZ_Plane', [box(18, 4, 4, 2)], -15, -5)]),
    ).toThrow(/enclosed void/);
  });

  it('a boss touching the solid only along an edge', () => {
    expect(() =>
      buildFeatureSolid([add('XY_Plane', [box(0, 0, 10, 10)], 0, 5), add('XY_Plane', [box(10, 0, 5, 10)], 5, 10)]),
    ).toThrow(/only along an edge/);
  });
});
