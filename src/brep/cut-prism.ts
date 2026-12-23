import { transformDirection, transformPoint, type Placement } from '../math/placement.js';
import { segmentStart } from '../math/path.js';
import {
  loopArea,
  loopSegments,
  loopsDisjoint,
  loopsEqual,
  loopStrictlyInside,
  normalizeLoop,
  type ProfileLoop,
} from '../math/profile.js';
import type { Vector3 } from '../math/vector3.js';
import { buildSolidBrep, type SolidEdge, type SolidEdgeUse, type SolidFace } from './solid.js';

/**
 * One feature step on a `CutPrism`, applied in order: the region inside `loop`, between heights
 * `from` and `to` along the prism's axis (either may be infinite), is cut away (`'cut'`, the
 * default — a Pocket, or a pad sketch's inner loop) or filled in (`'add'` — a later Pad: a boss).
 */
export interface PrismStep {
  readonly loop: ProfileLoop;
  readonly from: number;
  readonly to: number;
  readonly kind?: 'cut' | 'add';
}

/**
 * A right prism changed by straight steps along its own axis, all described in one sketch-plane
 * frame: `outer` extruded from height `bottom` to `top` along the frame's local +Z (the base
 * Pad), then each of `steps` in order. Loops are straight-edged polygons or full circles.
 *
 * This is the whole geometry model behind `Body.pad()` + `Body.pocket()`. It is deliberately
 * narrow, because without a boolean kernel the result has to be built directly (see
 * docs/implementation-strategy.md):
 * - every step's loop lies strictly inside `outer`, and any two step loops are either the same
 *   loop (a seat cut into each face, sharing one profile), strictly nested (one inside the other,
 *   not touching — a bearing seat with an axle hole through its floor, a boss with a hole) or
 *   share no point at all;
 * - the distinct loops form a tree (each loop's parent is the smallest loop around it; steps on
 *   the same loop share its node). A region of it —
 *   a loop minus the loops directly inside it — gets its material by applying, in order, every
 *   step whose loop contains it. Afterwards each region must hold one interval of material or
 *   none (two would mean an enclosed void, or a boss floating off the surface), and a region's
 *   material must overlap its parent region's by a positive height (no islands, nothing joined
 *   only along an edge). Every step must change something.
 */
export interface CutPrism {
  /** The sketch plane's placement (without any sketch offset): heights are along its local +Z. */
  readonly frame: Placement;
  readonly outer: ProfileLoop;
  readonly bottom: number;
  readonly top: number;
  readonly steps: readonly PrismStep[];
}

const EPSILON = 1e-9;

/** Material along the axis inside one region: [lo, hi], or `undefined` when there is none. */
type Interval = { readonly lo: number; readonly hi: number } | undefined;
type Intervals = readonly { readonly lo: number; readonly hi: number }[];

/** The containment tree: node 0 is the outline, the rest are the distinct step loops. */
export interface CutPrismRegions {
  readonly loops: readonly ProfileLoop[];
  /** `nodeOf[s]`: the node holding step s's loop. */
  readonly nodeOf: readonly number[];
  /** `parent[i]` for i >= 1; `parent[0]` is -1. */
  readonly parent: readonly number[];
  readonly children: readonly (readonly number[])[];
  /** Each region's material (the loop minus its children's loops). */
  readonly material: readonly Interval[];
}

function union(set: Intervals, lo: number, hi: number): Intervals {
  const all = [...set, { lo, hi }].sort((a, b) => a.lo - b.lo);
  const merged: { lo: number; hi: number }[] = [];
  for (const iv of all) {
    const last = merged[merged.length - 1];
    if (last && iv.lo <= last.hi + EPSILON) last.hi = Math.max(last.hi, iv.hi);
    else merged.push({ ...iv });
  }
  return merged;
}

function subtract(set: Intervals, lo: number, hi: number): Intervals {
  return set.flatMap((iv) => {
    if (hi <= iv.lo + EPSILON || lo >= iv.hi - EPSILON) return [iv]; // no overlap
    const parts = [];
    if (lo - iv.lo > EPSILON) parts.push({ lo: iv.lo, hi: lo });
    if (iv.hi - hi > EPSILON) parts.push({ lo: hi, hi: iv.hi });
    return parts;
  });
}

function sameIntervals(a: Intervals, b: Intervals): boolean {
  return a.length === b.length && a.every((iv, k) => iv.lo === b[k]!.lo && iv.hi === b[k]!.hi);
}

/** Builds the containment tree and each region's material, checking the model's rules. */
// eslint-disable-next-line max-lines-per-function -- refactoring backlog: split into smaller functions
export function analyzeCutPrism(prism: CutPrism): CutPrismRegions {
  if (!(prism.top - prism.bottom > EPSILON)) {
    throw new RangeError(`Prism height must be positive (bottom ${prism.bottom}, top ${prism.top})`);
  }
  if (prism.outer.kind === 'circle' && !(prism.outer.radius > EPSILON)) {
    throw new RangeError('A circle needs a positive radius');
  }
  const steps = prism.steps;
  const label = (i: number): string => {
    const step = steps[i]!;
    return `${step.kind === 'add' ? 'Pad step' : 'Cut'} ${i} (heights ${step.from}..${step.to})`;
  };

  steps.forEach((step, i) => {
    if (!loopStrictlyInside(step.loop, prism.outer)) {
      throw new RangeError(
        `${label(i)}: its profile must lie strictly inside the solid's outline (touching or ` +
          "crossing its edge isn't supported)",
      );
    }
  });
  // Steps on the same loop (e.g. a seat cut into each face) share one node.
  const loops = [normalizeLoop(prism.outer)];
  const nodeSteps: number[][] = [[]];
  const nodeOf = steps.map((step, s) => {
    let node = loops.findIndex((loop, j) => j > 0 && loopsEqual(loop, step.loop));
    if (node < 0) {
      node = loops.push(normalizeLoop(step.loop)) - 1;
      nodeSteps.push([]);
    }
    nodeSteps[node]!.push(s);
    return node;
  });
  const count = loops.length;
  /** The label of the step behind node i's region (preferring a pad step, else the first). */
  const nodeLabel = (i: number): string =>
    label(nodeSteps[i]!.find((s) => steps[s]!.kind === 'add') ?? nodeSteps[i]![0]!);
  const nodeHasPad = (i: number): boolean => nodeSteps[i]!.some((s) => steps[s]!.kind === 'add');

  // Pairwise: strictly nested or fully apart.
  const inside: boolean[][] = loops.map(() => loops.map(() => false)); // inside[a][b]: a in b
  for (let a = 1; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      if (loopStrictlyInside(loops[a]!, loops[b]!)) inside[a]![b] = true;
      else if (loopStrictlyInside(loops[b]!, loops[a]!)) inside[b]![a] = true;
      else if (!loopsDisjoint(loops[a]!, loops[b]!)) {
        throw new RangeError(
          `Steps ${nodeSteps[a]![0]} and ${nodeSteps[b]![0]} overlap or touch in the sketch ` +
            'plane; profiles must be the same, fully apart or one strictly inside the other',
        );
      }
    }
  }
  // Parent: the smallest loop strictly around it (the outline if none).
  const parent = loops.map((_, i) => {
    if (i === 0) return -1;
    let best = 0;
    for (let j = 1; j < count; j++) {
      if (inside[i]![j] && (best === 0 || loopArea(loops[j]!) < loopArea(loops[best]!))) best = j;
    }
    return best;
  });
  const children = loops.map((_, i) => parent.flatMap((p, c) => (p === i ? [c] : [])));
  const chain = (i: number): Set<number> => {
    const nodes = new Set<number>();
    for (let k = i; k >= 0; k = parent[k]!) nodes.add(k);
    return nodes;
  };
  const subtree = (i: number): number[] => {
    const nodes = [i];
    for (let k = 0; k < nodes.length; k++) nodes.push(...children[nodes[k]!]!);
    return nodes;
  };

  /** Region i's material after the base pad and every step up to `upTo` (exclusive) except
   * `skip`, applied in order. */
  const evaluate = (i: number, upTo: number, skip = -1): Intervals => {
    const around = chain(i);
    let set: Intervals = [{ lo: prism.bottom, hi: prism.top }];
    for (let s = 0; s < upTo; s++) {
      if (s === skip || !around.has(nodeOf[s]!)) continue;
      const { from, to } = steps[s]!;
      set = steps[s]!.kind === 'add' ? union(set, from, to) : subtract(set, from, to);
    }
    return set;
  };

  // Every step must change something inside its loop.
  steps.forEach((step, s) => {
    const nodes = subtree(nodeOf[s]!);
    const changed = nodes.some((i) => !sameIntervals(evaluate(i, steps.length), evaluate(i, steps.length, s)));
    if (!changed) {
      const before = nodes.map((i) => evaluate(i, s));
      throw new RangeError(
        step.kind === 'add'
          ? `${label(s)} adds nothing: the solid already fills that height range there`
          : `${label(s)} misses the solid there: no material left inside its profile ` +
              (before.every((set) => set.length === 0) ? '(already cut through)' : ''),
      );
    }
  });

  // One interval (or none) per region, overlapping its parent's.
  const material: Interval[] = loops.map((_, i) => {
    const set = evaluate(i, steps.length);
    if (set.length > 1) {
      throw new RangeError(
        i === 0 || !nodeHasPad(i)
          ? `${i === 0 ? 'The solid' : nodeLabel(i)} would leave an enclosed void inside the ` +
              'solid; a cut must reach the top or the bottom of the material'
          : `${nodeLabel(i)} would float off the solid; a pad must start on or inside the solid ` +
              '(sketch it on its surface)',
      );
    }
    return set[0];
  });
  for (let i = 1; i < count; i++) {
    const own = material[i];
    const outside = material[parent[i]!];
    if (!own) continue;
    if (!outside || Math.min(own.hi, outside.hi) - Math.max(own.lo, outside.lo) <= EPSILON) {
      throw new RangeError(
        `${nodeLabel(i)} would leave material that isn't attached to the rest of the solid ` +
          '(inside a through hole, or touching only along an edge)',
      );
    }
  }
  return { loops, nodeOf, parent, children, material };
}

/** The solid's volume: each region's area times its material's length. */
export function cutPrismVolume(prism: CutPrism): number {
  const { loops, children, material } = analyzeCutPrism(prism);
  return loops.reduce((sum, loop, i) => {
    const m = material[i];
    if (!m) return sum;
    const area = loopArea(loop) - children[i]!.reduce((a, c) => a + loopArea(loops[c]!), 0);
    return sum + area * (m.hi - m.lo);
  }, 0);
}

/**
 * Builds the OCCT ASCII BRep text for a `CutPrism`, with the frame baked into the coordinates
 * (the way a `PartDesign::Pad`'s shape is stored — see docs/geometry-and-brep.md).
 *
 * Faces:
 * - walls: the outline's, over the whole height, facing out; and at each step loop, a band over
 *   every height range where exactly one side has material — facing into the loop where only the
 *   parent region has it (a cut's wall), facing out of the loop where only the loop's own region
 *   has it (a boss's side);
 * - caps: at the top and bottom of each region's material. Neighbouring regions whose material
 *   ends at the same height share one cap face; a cap's outer wire is its topmost region's loop
 *   and its holes are the loops just inside it whose material ends elsewhere.
 *
 * Orientation, in the frame (n = local +Z): each rim (a loop at one height) is stored as the edge
 * uses that run counter-clockwise about n. A polygon loop's edges run counter-clockwise; a
 * circle's run counter-clockwise about n on an outward-facing wall (axis n, direct cylinder) and
 * clockwise on an inward-facing one (axis -n, indirect cylinder), so circle and cylinder share
 * one parameterization. An outward wall uses its lower rim counter-clockwise and its upper rim
 * clockwise, an inward wall the reverse; the cap on the other side of each rim uses it the
 * opposite way. `buildSolidBrep` re-checks that every edge is used once in each direction.
 */
// eslint-disable-next-line max-lines-per-function -- refactoring backlog: split into smaller functions
export function buildCutPrismBrep(prism: CutPrism): string {
  const { loops, parent, children, material } = analyzeCutPrism(prism);
  const toGlobal = (x: number, y: number, z: number): Vector3 => transformPoint(prism.frame, { x, y, z });
  const direction = (x: number, y: number, z: number): Vector3 => transformDirection(prism.frame, { x, y, z });
  const up = direction(0, 0, 1);
  const down = direction(0, 0, -1);

  const vertices: Vector3[] = [];
  const edges: SolidEdge[] = [];
  const faces: SolidFace[] = [];
  const addVertex = (p: Vector3): number => vertices.push(p) - 1;
  const addEdge = (e: SolidEdge): number => edges.push(e) - 1;

  /** Counter-clockwise-about-n edge uses of loop i at height z (filled in by `addBand`). */
  const rims = new Map<string, SolidEdgeUse[]>();
  const rim = (i: number, z: number): SolidEdgeUse[] => {
    const uses = rims.get(`${i}@${z}`);
    if (!uses) throw new Error(`Internal error: no rim for loop ${i} at height ${z}`);
    return uses;
  };

  /** Adds loop i's wall between heights lo and hi (facing out of the loop, or into it), and
   * records its two rims. */
  // eslint-disable-next-line max-lines-per-function -- refactoring backlog: split into smaller functions
  const addBand = (i: number, lo: number, hi: number, outward: boolean): void => {
    const loop = loops[i]!;
    if (loop.kind === 'circle') {
      const { center, radius } = loop;
      const xDir = direction(1, 0, 0);
      const axis = outward ? up : down;
      const vLow = addVertex(toGlobal(center.x + radius, center.y, lo));
      const vHigh = addVertex(toGlobal(center.x + radius, center.y, hi));
      const circle = (vertex: number, z: number): SolidEdge => ({
        kind: 'circle',
        vertex,
        center: toGlobal(center.x, center.y, z),
        axis,
        xDir,
        radius,
      });
      const low = addEdge(circle(vLow, lo));
      const high = addEdge(circle(vHigh, hi));
      const seam = addEdge({ kind: 'line', start: vLow, end: vHigh });
      faces.push({
        surface: {
          kind: 'cylinder',
          origin: toGlobal(center.x, center.y, 0),
          axis: up,
          xDir,
          radius,
          normalTowardAxis: !outward,
        },
        // Counter-clockwise around the (u, v) rectangle: bottom rim, seam at u = 2pi, top rim
        // back, seam at u = 0 back down.
        wires: [
          [
            { edge: low, forward: true },
            { edge: seam, forward: true },
            { edge: high, forward: false },
            { edge: seam, forward: false },
          ],
        ],
      });
      // Counter-clockwise about n is forward on an outward wall, reversed on an inward one.
      rims.set(`${i}@${lo}`, [{ edge: low, forward: outward }]);
      rims.set(`${i}@${hi}`, [{ edge: high, forward: outward }]);
      return;
    }

    // Polygon or line/arc path: one wall face per segment, sharing the vertical edges at the
    // segment starts. A polygon is a path of lines.
    const segments = loopSegments(loop);
    const n = segments.length;
    const starts = segments.map(segmentStart);
    const lowRing = starts.map((p) => addVertex(toGlobal(p.x, p.y, lo)));
    const highRing = starts.map((p) => addVertex(toGlobal(p.x, p.y, hi)));
    const verticals = starts.map((_, k) => addEdge({ kind: 'line', start: lowRing[k]!, end: highRing[k]! }));
    const lowRim: SolidEdgeUse[] = [];
    const highRim: SolidEdgeUse[] = [];
    segments.forEach((seg, k) => {
      const j = (k + 1) % n;
      if (seg.kind === 'line') {
        const a = seg.start;
        const b = seg.end;
        const low = addEdge({ kind: 'line', start: lowRing[k]!, end: lowRing[j]! });
        const high = addEdge({ kind: 'line', start: highRing[k]!, end: highRing[j]! });
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const sign = outward ? 1 : -1;
        const normal = direction((sign * (b.y - a.y)) / len, (sign * (a.x - b.x)) / len, 0);
        const outwardWire: SolidEdgeUse[] = [
          { edge: low, forward: true },
          { edge: verticals[j]!, forward: true },
          { edge: high, forward: false },
          { edge: verticals[k]!, forward: false },
        ];
        faces.push({
          surface: { kind: 'plane', origin: toGlobal(a.x, a.y, lo), normal, xDir: up },
          wires: [outward ? outwardWire : reverse(outwardWire)],
        });
        lowRim.push({ edge: low, forward: true });
        highRim.push({ edge: high, forward: true });
        return;
      }
      // An arc's wall is part of a cylinder. The material side decides its normal: away from the
      // axis for a convex arc on an outward wall or a concave one on an inward wall, else toward
      // it. The circle edges then use the cylinder's parameterization (axis n, t = angle, when the
      // normal points away; axis -n, t = -angle, when it points at the axis).
      const { center, radius, from, to } = seg;
      const sweep = to - from;
      const direct = sweep > 0 === outward;
      const [tFrom, tTo] = direct
        ? [Math.min(from, to), Math.max(from, to)]
        : [-Math.max(from, to), -Math.min(from, to)];
      // The ring vertex at parameter tTo: segment k's end (k + 1) on outward walls, its start (k)
      // on inward ones (worked out per case in docs/geometry-and-brep.md, "Arcs").
      const [toV, fromV] = outward ? [j, k] : [k, j];
      const xDir = direction(1, 0, 0);
      const axis = direct ? up : down;
      const arc = (ring: number[], z: number): SolidEdge => ({
        kind: 'arc',
        start: ring[fromV]!,
        end: ring[toV]!,
        from: tFrom,
        to: tTo,
        center: toGlobal(center.x, center.y, z),
        axis,
        xDir,
        radius,
      });
      const low = addEdge(arc(lowRing, lo));
      const high = addEdge(arc(highRing, hi));
      faces.push({
        surface: {
          kind: 'cylinder',
          origin: toGlobal(center.x, center.y, 0),
          axis: up,
          xDir,
          radius,
          normalTowardAxis: !direct,
        },
        // Counter-clockwise around the (u, v) rectangle.
        wires: [
          [
            { edge: low, forward: true },
            { edge: verticals[toV]!, forward: true },
            { edge: high, forward: false },
            { edge: verticals[fromV]!, forward: false },
          ],
        ],
      });
      // Counter-clockwise about n is the edge's own direction on an outward wall.
      lowRim.push({ edge: low, forward: outward });
      highRim.push({ edge: high, forward: outward });
    });
    rims.set(`${i}@${lo}`, lowRim);
    rims.set(`${i}@${hi}`, highRim);
  };

  // --- Walls: where exactly one side of a loop has material ---
  addBand(0, prism.bottom, prism.top, true);
  for (let i = 1; i < loops.length; i++) {
    const outside = material[parent[i]!];
    const own = material[i];
    const only = (a: Interval, b: Interval): Intervals => (a ? (b ? subtract([a], b.lo, b.hi) : [a]) : []);
    for (const band of only(outside, own)) addBand(i, band.lo, band.hi, false);
    for (const band of only(own, outside)) addBand(i, band.lo, band.hi, true);
  }

  // --- Caps: one face per group of neighbouring regions whose material ends at the same height ---
  const plane = (z: number, normal: Vector3): SolidFace['surface'] => ({
    kind: 'plane',
    origin: toGlobal(0, 0, z),
    normal,
    xDir: direction(1, 0, 0),
  });
  for (const side of ['hi', 'lo'] as const) {
    const endOf = (i: number): number | undefined => material[i]?.[side];
    for (let root = 0; root < loops.length; root++) {
      const z = endOf(root);
      if (z === undefined) continue;
      if (root !== 0 && endOf(parent[root]!) === z) continue; // part of its parent's cap
      const holes: SolidEdgeUse[][] = [];
      const stack = [root];
      while (stack.length > 0) {
        for (const c of children[stack.pop()!]!) {
          if (endOf(c) === z) stack.push(c);
          else holes.push(rim(c, z));
        }
      }
      // Top caps (normal n): outer counter-clockwise, holes clockwise; bottom caps the reverse.
      faces.push(
        side === 'hi'
          ? { surface: plane(z, up), wires: [rim(root, z), ...holes.map(reverse)] }
          : { surface: plane(z, down), wires: [reverse(rim(root, z)), ...holes] },
      );
    }
  }

  return buildSolidBrep(vertices, edges, faces);
}

/** The same closed chain of edges traversed the other way. */
function reverse(uses: readonly SolidEdgeUse[]): SolidEdgeUse[] {
  return [...uses].reverse().map((u) => ({ edge: u.edge, forward: !u.forward }));
}
