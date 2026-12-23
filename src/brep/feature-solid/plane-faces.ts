import { cycleArea, reverseEdge, segmentMidpoint, traceCycles, type DirectedEdge } from '../../math/arrangement.js';
import { pointStrictlyInsidePath, segmentEnd, segmentStart } from '../../math/path.js';
import type { Vector2 } from '../../math/vector2.js';
import { add, scale, subtract, dot, type Vector3 } from '../../math/vector3.js';
import type { Curve3, ResultFace } from './shared.js';

/** Faces on a plane, from the edges of its arrangement that have material on one side only. */

/** A plane n . p = d (n unit), with origin o = d n and in-plane axes u, v (u x v = n). */
export interface PlaneFrame {
  readonly n: Vector3;
  readonly d: number;
  readonly o: Vector3;
  readonly u: Vector3;
  readonly v: Vector3;
}

/** Which side of the plane has material, left and right of an arrangement edge (seen along n):
 * 1 behind the plane (a face looking along +n), -1 in front, 0 neither. */
export interface BoundaryEdge {
  readonly edge: DirectedEdge;
  readonly left: -1 | 0 | 1;
  readonly right: -1 | 0 | 1;
}

/** A point of the plane in its own 2D coordinates. */
export function planeCoordinates(s: PlaneFrame, p: Vector3): Vector2 {
  const r = subtract(p, s.o);
  return { x: dot(r, s.u), y: dot(r, s.v) };
}

/** A point of the plane, from its own 2D coordinates. */
export function planePoint(s: PlaneFrame, q: Vector2): Vector3 {
  return add(s.o, add(scale(s.u, q.x), scale(s.v, q.y)));
}

/** The faces looking along +n, then those looking along -n. */
export function planeBoundaryFaces(
  s: PlaneFrame,
  vertices: readonly Vector2[],
  boundary: readonly BoundaryEdge[],
): ResultFace[] {
  const result: ResultFace[] = [];
  for (const side of [1, -1] as const) {
    // Material on the left seen from the face's outward normal (side * n).
    const directed = boundary.flatMap(({ edge, left, right }) =>
      left === side
        ? [side > 0 ? edge : reverseEdge(edge)]
        : right === side
          ? [side > 0 ? reverseEdge(edge) : edge]
          : [],
    );
    if (directed.length === 0) continue;
    const cycles = traceCycles(vertices, directed, side > 0 ? 'cw' : 'ccw');
    const areas = cycles.map((c) => cycleArea(c) * side);
    for (const [outer, holes] of nestHoles(cycles, areas)) {
      const wires = [outer, ...holes];
      const area = wires.reduce((sum, w) => sum + cycleArea(cycles[w]!), 0);
      result.push({
        surface: { kind: 'plane', origin: s.o, normal: scale(s.n, side), xDir: s.u },
        wires: wires.map((w) => cycles[w]!.map((e) => planeEdgeCurve(s, e))),
        volume: (s.d * area) / 3,
      });
    }
  }
  return result;
}

/** Each outer cycle (positive area) with the holes (the others) it most tightly contains. */
function nestHoles(cycles: readonly DirectedEdge[][], areas: readonly number[]): Map<number, number[]> {
  const outers = cycles.flatMap((c, i) => (areas[i]! > 0 ? [i] : []));
  const holes = new Map<number, number[]>(outers.map((i) => [i, []]));
  cycles.forEach((cycle, i) => {
    if (areas[i]! > 0) return;
    const sample = segmentMidpoint(cycle[0]!.segment).point;
    let best = -1;
    for (const o of outers) {
      if (
        !pointStrictlyInsidePath(
          sample,
          cycles[o]!.map((e) => e.segment),
        )
      )
        continue;
      if (best < 0 || areas[o]! < areas[best]!) best = o;
    }
    if (best < 0) throw new Error('Internal error: a hole outside every face');
    holes.get(best)!.push(i);
  });
  return holes;
}

function planeEdgeCurve(s: PlaneFrame, e: DirectedEdge): Curve3 {
  const seg = e.segment;
  if (seg.kind === 'line') return { kind: 'line', p0: planePoint(s, seg.start), p1: planePoint(s, seg.end) };
  return {
    kind: 'arc',
    center: planePoint(s, seg.center),
    axis: seg.to > seg.from ? s.n : scale(s.n, -1),
    radius: seg.radius,
    p0: planePoint(s, segmentStart(seg)),
    p1: planePoint(s, segmentEnd(seg)),
    sweep: Math.abs(seg.to - seg.from),
  };
}
