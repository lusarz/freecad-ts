import { transformDirection, transformPoint, type Placement } from '../math/placement.js';
import {
  loopArea,
  loopsDisjoint,
  loopStrictlyInside,
  normalizeLoop,
  type ProfileLoop,
} from '../math/profile.js';
import type { Vector3 } from '../math/vector3.js';
import { buildSolidBrep, type SolidEdge, type SolidEdgeUse, type SolidFace } from './solid.js';

/**
 * A straight cut through part of a `CutPrism`: the region inside `loop`, between heights `from`
 * and `to` along the prism's axis (either may be infinite).
 */
export interface PrismCut {
  readonly loop: ProfileLoop;
  readonly from: number;
  readonly to: number;
}

/**
 * A right prism with straight cuts along its own axis, all described in one sketch-plane frame:
 * `outer` extruded from height `bottom` to `top` along the frame's local +Z, minus every cut.
 * Loops are straight-edged polygons or full circles (a round outline makes a cylinder, a round
 * cut a round hole or recess).
 *
 * This is the whole geometry model behind `Body.pad()` + `Body.pocket()`. It is deliberately
 * narrow, because without a boolean kernel the result has to be built directly (see
 * docs/implementation-strategy.md):
 * - every cut loop lies strictly inside `outer`, and any two cut loops are either strictly nested
 *   (one inside the other, not touching — a bearing seat with an axle hole through its floor, a
 *   counterbore) or share no point at all;
 * - the loops form a tree (each cut's parent is the smallest loop around it), and each region of
 *   it — a loop minus the loops directly inside it — keeps a single interval of material: its
 *   parent's minus the cut's height range. A cut that would leave material above *and* below its
 *   range (an enclosed void), or that removes nothing, throws.
 */
export interface CutPrism {
  /** The sketch plane's placement (without any sketch offset): heights are along its local +Z. */
  readonly frame: Placement;
  readonly outer: ProfileLoop;
  readonly bottom: number;
  readonly top: number;
  readonly cuts: readonly PrismCut[];
}

const EPSILON = 1e-9;

/** Material along the axis inside one region: [lo, hi], or `undefined` when cut away entirely. */
type Interval = { readonly lo: number; readonly hi: number } | undefined;

/** The containment tree: node 0 is the outline, node i + 1 is cut i. */
export interface CutPrismRegions {
  readonly loops: readonly ProfileLoop[];
  /** `parent[i]` for i >= 1; `parent[0]` is -1. */
  readonly parent: readonly number[];
  readonly children: readonly (readonly number[])[];
  /** Each region's material (the loop minus its children's loops). */
  readonly material: readonly Interval[];
}

/** Builds the containment tree and each region's material, checking the model's rules. */
export function analyzeCutPrism(prism: CutPrism): CutPrismRegions {
  if (!(prism.top - prism.bottom > EPSILON)) {
    throw new RangeError(
      `Prism height must be positive (bottom ${prism.bottom}, top ${prism.top})`,
    );
  }
  if (prism.outer.kind === 'circle' && !(prism.outer.radius > EPSILON)) {
    throw new RangeError('A circle needs a positive radius');
  }
  const loops = [prism.outer, ...prism.cuts.map((c) => c.loop)].map(normalizeLoop);
  const count = loops.length;

  prism.cuts.forEach((cut, i) => {
    if (!loopStrictlyInside(cut.loop, prism.outer)) {
      throw new RangeError(
        `Cut ${i}'s profile must lie strictly inside the solid's outline (touching its edge ` +
          "isn't supported)",
      );
    }
  });
  // Pairwise: strictly nested or fully apart.
  const inside: boolean[][] = loops.map(() => loops.map(() => false)); // inside[a][b]: a in b
  for (let a = 1; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      if (loopStrictlyInside(loops[a]!, loops[b]!)) inside[a]![b] = true;
      else if (loopStrictlyInside(loops[b]!, loops[a]!)) inside[b]![a] = true;
      else if (!loopsDisjoint(loops[a]!, loops[b]!)) {
        throw new RangeError(
          `Cuts ${a - 1} and ${b - 1} overlap or touch in the sketch plane; cuts must be fully ` +
            'apart or one strictly inside the other',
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

  // Material, parents before children (depth order).
  const material: Interval[] = new Array<Interval>(count);
  material[0] = { lo: prism.bottom, hi: prism.top };
  const order = [0];
  for (let k = 0; k < order.length; k++) order.push(...children[order[k]!]!);
  for (const i of order.slice(1)) {
    const cut = prism.cuts[i - 1]!;
    const base = material[parent[i]!];
    const what = `Cut ${i - 1} (heights ${cut.from}..${cut.to})`;
    if (!base || cut.to - base.lo <= EPSILON || base.hi - cut.from <= EPSILON) {
      throw new RangeError(
        `${what} misses the solid there: no material left inside its profile ` +
          (base ? `(${base.lo}..${base.hi})` : '(already cut through)'),
      );
    }
    const keepsBelow = cut.from - base.lo > EPSILON;
    const keepsAbove = base.hi - cut.to > EPSILON;
    if (keepsBelow && keepsAbove) {
      throw new RangeError(
        `${what} would leave an enclosed void inside the solid (material ${base.lo}..${base.hi} ` +
          'there); it must reach the top or the bottom of the material',
      );
    }
    material[i] = keepsBelow
      ? { lo: base.lo, hi: cut.from }
      : keepsAbove
        ? { lo: cut.to, hi: base.hi }
        : undefined;
  }
  return { loops, parent, children, material };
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
 * - walls: the outline's, over the whole height, facing out; and at each cut loop, a band over
 *   every height range where its parent region has material and its own region doesn't (up to two
 *   bands), facing into the cut;
 * - caps: at the top and bottom of each region's material. Neighbouring regions whose material
 *   ends at the same height share one cap face (a counterbore's outer region and the body share
 *   the bottom face); a cap's outer wire is its topmost region's loop and its holes are the loops
 *   just inside it whose material ends elsewhere.
 *
 * Orientation, in the frame (n = local +Z): each rim (a loop at one height) is stored as the edge
 * uses that run counter-clockwise about n. A polygon loop's edges run counter-clockwise; a circle
 * runs counter-clockwise about n for the outline (axis n, matching its direct cylinder) and
 * clockwise for a cut (axis -n, matching its indirect cylinder), so circle and cylinder share one
 * parameterization. A wall uses its lower rim one way and its upper rim the other; the cap on the
 * other side of each rim uses it the opposite way. `buildSolidBrep` re-checks that every edge ends
 * up used once in each direction.
 */
export function buildCutPrismBrep(prism: CutPrism): string {
  const { loops, parent, children, material } = analyzeCutPrism(prism);
  const toGlobal = (x: number, y: number, z: number): Vector3 =>
    transformPoint(prism.frame, { x, y, z });
  const direction = (x: number, y: number, z: number): Vector3 =>
    transformDirection(prism.frame, { x, y, z });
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

  /** Adds loop i's wall between heights lo and hi, and records its two rims. */
  const addBand = (i: number, lo: number, hi: number): void => {
    const loop = loops[i]!;
    const isOutline = i === 0;
    if (loop.kind === 'circle') {
      const { center, radius } = loop;
      const xDir = direction(1, 0, 0);
      const axis = isOutline ? up : down;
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
          normalTowardAxis: !isOutline,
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
      // Counter-clockwise about n is forward for the outline's circles, reversed for a cut's.
      rims.set(`${i}@${lo}`, [{ edge: low, forward: isOutline }]);
      rims.set(`${i}@${hi}`, [{ edge: high, forward: isOutline }]);
      return;
    }

    const points = loop.points;
    const n = points.length;
    const lowRing = points.map((p) => addVertex(toGlobal(p.x, p.y, lo)));
    const highRing = points.map((p) => addVertex(toGlobal(p.x, p.y, hi)));
    const lowEdges = points.map((_, k) =>
      addEdge({ kind: 'line', start: lowRing[k]!, end: lowRing[(k + 1) % n]! }),
    );
    const highEdges = points.map((_, k) =>
      addEdge({ kind: 'line', start: highRing[k]!, end: highRing[(k + 1) % n]! }),
    );
    const verticals = points.map((_, k) =>
      addEdge({ kind: 'line', start: lowRing[k]!, end: highRing[k]! }),
    );
    points.forEach((a, k) => {
      const j = (k + 1) % n;
      const b = points[j]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const sign = isOutline ? 1 : -1;
      const normal = direction((sign * (b.y - a.y)) / len, (sign * (a.x - b.x)) / len, 0);
      const outward: SolidEdgeUse[] = [
        { edge: lowEdges[k]!, forward: true },
        { edge: verticals[j]!, forward: true },
        { edge: highEdges[k]!, forward: false },
        { edge: verticals[k]!, forward: false },
      ];
      faces.push({
        surface: { kind: 'plane', origin: toGlobal(a.x, a.y, lo), normal, xDir: up },
        wires: [isOutline ? outward : reverse(outward)],
      });
    });
    rims.set(
      `${i}@${lo}`,
      lowEdges.map((edge) => ({ edge, forward: true })),
    );
    rims.set(
      `${i}@${hi}`,
      highEdges.map((edge) => ({ edge, forward: true })),
    );
  };

  // --- Walls ---
  addBand(0, prism.bottom, prism.top);
  for (let i = 1; i < loops.length; i++) {
    const outside = material[parent[i]!]!; // a cut's parent always has material (checked)
    const own = material[i];
    if (!own) addBand(i, outside.lo, outside.hi);
    else {
      if (own.lo > outside.lo) addBand(i, outside.lo, own.lo);
      if (own.hi < outside.hi) addBand(i, own.hi, outside.hi);
    }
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
