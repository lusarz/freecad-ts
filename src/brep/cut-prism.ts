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
 * docs/implementation-strategy.md): each cut must, after clipping to [bottom, top], reach the top
 * or the bottom (a hole or a recess, never an enclosed void), and its loop must lie strictly
 * inside `outer` and share no point with any other cut's loop. Anything else throws.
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

interface ClippedCut {
  readonly loop: ProfileLoop;
  readonly lo: number;
  readonly hi: number;
}

/** Clips every cut to the prism and checks the model's rules; returns the clipped cuts. */
export function checkCutPrism(prism: CutPrism): ClippedCut[] {
  if (!(prism.top - prism.bottom > EPSILON)) {
    throw new RangeError(
      `Prism height must be positive (bottom ${prism.bottom}, top ${prism.top})`,
    );
  }
  if (prism.outer.kind === 'circle' && !(prism.outer.radius > EPSILON)) {
    throw new RangeError('A circle needs a positive radius');
  }
  const clipped = prism.cuts.map((cut, i) => {
    const lo = Math.max(cut.from, prism.bottom);
    const hi = Math.min(cut.to, prism.top);
    if (!(hi - lo > EPSILON)) {
      throw new RangeError(
        `Cut ${i} (heights ${cut.from}..${cut.to}) misses the solid (${prism.bottom}..${prism.top})`,
      );
    }
    const reachesBottom = lo - prism.bottom <= EPSILON;
    const reachesTop = prism.top - hi <= EPSILON;
    if (!reachesBottom && !reachesTop) {
      throw new RangeError(
        `Cut ${i} (heights ${lo}..${hi}) would leave an enclosed void inside the solid ` +
          `(${prism.bottom}..${prism.top}); it must reach the top or the bottom face`,
      );
    }
    if (!loopStrictlyInside(cut.loop, prism.outer)) {
      throw new RangeError(
        `Cut ${i}'s profile must lie strictly inside the solid's outline (touching its edge ` +
          "isn't supported)",
      );
    }
    return {
      loop: normalizeLoop(cut.loop),
      lo: reachesBottom ? prism.bottom : lo,
      hi: reachesTop ? prism.top : hi,
    };
  });
  for (let i = 0; i < clipped.length; i++) {
    for (let j = i + 1; j < clipped.length; j++) {
      if (!loopsDisjoint(clipped[i]!.loop, clipped[j]!.loop)) {
        throw new RangeError(
          `Cuts ${i} and ${j} overlap or touch in the sketch plane; overlapping cuts aren't supported`,
        );
      }
    }
  }
  return clipped;
}

/** The solid's volume (outline area x height, minus each clipped cut's area x depth). */
export function cutPrismVolume(prism: CutPrism): number {
  const cuts = checkCutPrism(prism);
  return (
    loopArea(prism.outer) * (prism.top - prism.bottom) -
    cuts.reduce((sum, c) => sum + loopArea(c.loop) * (c.hi - c.lo), 0)
  );
}

/**
 * Builds the OCCT ASCII BRep text for a `CutPrism`, with the frame baked into the coordinates
 * (the way a `PartDesign::Pad`'s shape is stored — see docs/geometry-and-brep.md).
 *
 * Faces: the outline's wall (one plane per polygon edge, or one cylinder); the bottom and top
 * faces, holed where a cut reaches them; per cut, its wall (facing into the cut) and, unless it
 * goes all the way through, a floor (cut from the top) or ceiling (cut from the bottom).
 *
 * Orientation, in the frame (n = local +Z): a polygon loop is counter-clockwise about n, and its
 * horizontal edges run along it. A circle edge runs counter-clockwise about n for the outline
 * (circle axis n, matching a direct cylinder whose normal points away from the axis) and
 * clockwise for a cut (axis -n, matching an indirect cylinder whose normal points at the axis), so
 * that circle and cylinder share one parameterization. Every wire is then the face boundary with
 * material on its left seen from outside; `buildSolidBrep` re-checks that every edge is used once
 * in each direction.
 */
export function buildCutPrismBrep(prism: CutPrism): string {
  const cuts = checkCutPrism(prism);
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

  /**
   * Adds a loop's wall between heights `lo` and `hi` and returns its two rims: each as the edge
   * uses that traverse it counter-clockwise about n.
   */
  const addWall = (
    loop: ProfileLoop,
    lo: number,
    hi: number,
    isOutline: boolean,
  ): { low: SolidEdgeUse[]; high: SolidEdgeUse[] } => {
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
      return {
        low: [{ edge: low, forward: isOutline }],
        high: [{ edge: high, forward: isOutline }],
      };
    }

    const points = loop.points;
    const n = points.length;
    const lowRing = points.map((p) => addVertex(toGlobal(p.x, p.y, lo)));
    const highRing = points.map((p) => addVertex(toGlobal(p.x, p.y, hi)));
    const lowEdges = points.map((_, i) =>
      addEdge({ kind: 'line', start: lowRing[i]!, end: lowRing[(i + 1) % n]! }),
    );
    const highEdges = points.map((_, i) =>
      addEdge({ kind: 'line', start: highRing[i]!, end: highRing[(i + 1) % n]! }),
    );
    const verticals = points.map((_, i) =>
      addEdge({ kind: 'line', start: lowRing[i]!, end: highRing[i]! }),
    );
    points.forEach((a, i) => {
      const j = (i + 1) % n;
      const b = points[j]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const sign = isOutline ? 1 : -1;
      const normal = direction((sign * (b.y - a.y)) / len, (sign * (a.x - b.x)) / len, 0);
      const outward: SolidEdgeUse[] = [
        { edge: lowEdges[i]!, forward: true },
        { edge: verticals[j]!, forward: true },
        { edge: highEdges[i]!, forward: false },
        { edge: verticals[i]!, forward: false },
      ];
      faces.push({
        surface: {
          kind: 'plane',
          origin: toGlobal(a.x, a.y, lo),
          normal,
          xDir: direction(0, 0, 1),
        },
        wires: [isOutline ? outward : reverse(outward)],
      });
    });
    return {
      low: lowEdges.map((edge) => ({ edge, forward: true })),
      high: highEdges.map((edge) => ({ edge, forward: true })),
    };
  };

  const outline = addWall(normalizeLoop(prism.outer), prism.bottom, prism.top, true);
  const bottomHoles: SolidEdgeUse[][] = [];
  const topHoles: SolidEdgeUse[][] = [];
  for (const cut of cuts) {
    const rims = addWall(cut.loop, cut.lo, cut.hi, false);
    const capOrigin = (z: number): Vector3 => toGlobal(0, 0, z);
    // A cut's rim is used counter-clockwise about n at its low end (bottom-face hole, seen from
    // below, or a floor seen from above) and clockwise at its high end (top-face hole or ceiling).
    if (cut.lo === prism.bottom) bottomHoles.push(rims.low);
    else faces.push({ surface: plane(capOrigin(cut.lo), up), wires: [rims.low] });
    if (cut.hi === prism.top) topHoles.push(reverse(rims.high));
    else faces.push({ surface: plane(capOrigin(cut.hi), down), wires: [reverse(rims.high)] });
  }
  faces.push({
    surface: plane(toGlobal(0, 0, prism.bottom), down),
    wires: [reverse(outline.low), ...bottomHoles],
  });
  faces.push({
    surface: plane(toGlobal(0, 0, prism.top), up),
    wires: [outline.high, ...topHoles],
  });

  return buildSolidBrep(vertices, edges, faces);

  function plane(origin: Vector3, normal: Vector3): SolidFace['surface'] {
    // Any in-plane direction will do; the frame's local X always is one here.
    return { kind: 'plane', origin, normal, xDir: direction(1, 0, 0) };
  }
}

/** The same closed chain of edges traversed the other way. */
function reverse(uses: readonly SolidEdgeUse[]): SolidEdgeUse[] {
  return [...uses].reverse().map((u) => ({ edge: u.edge, forward: !u.forward }));
}
