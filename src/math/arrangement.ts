import { arcPoint, pathSignedArea, segmentContacts, segmentEnd, segmentStart, type PathSegment } from './path.js';
import type { Vector2 } from './vector2.js';

/**
 * Planar arrangements of lines and circular arcs: every curve split at every point where it
 * meets another, so that no two edges cross or overlap — the face structure of a plane cut by
 * other surfaces (`src/brep/feature-solid.ts`). Plus the cycle tracer that walks chosen edges
 * into closed boundaries.
 */

/** Points closer than this are one vertex (millimetres). */
export const MERGE_DISTANCE = 1e-7;
const TWO_PI = 2 * Math.PI;

/** An edge from vertex `start` to vertex `end`, along `segment` (an arc may be a full circle,
 * then `start === end`; arcs in an arrangement run counter-clockwise, `from < to`). */
export interface ArrangementEdge {
  readonly start: number;
  readonly end: number;
  readonly segment: PathSegment;
}

export interface Arrangement {
  readonly vertices: readonly Vector2[];
  readonly edges: readonly ArrangementEdge[];
}

/** A pool of points where nearby points share one index. */
export class PointPool {
  readonly points: Vector2[] = [];
  private readonly grid = new Map<string, number[]>();
  private readonly cell = 1e-5;

  constructor(private readonly tolerance = MERGE_DISTANCE) {}

  find(p: Vector2): number | undefined {
    const gx = Math.floor(p.x / this.cell);
    const gy = Math.floor(p.y / this.cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const i of this.grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          const q = this.points[i]!;
          if (Math.hypot(q.x - p.x, q.y - p.y) <= this.tolerance) return i;
        }
      }
    }
    return undefined;
  }

  add(p: Vector2): number {
    const found = this.find(p);
    if (found !== undefined) return found;
    const key = `${Math.floor(p.x / this.cell)},${Math.floor(p.y / this.cell)}`;
    const index = this.points.push(p) - 1;
    const bucket = this.grid.get(key);
    if (bucket) bucket.push(index);
    else this.grid.set(key, [index]);
    return index;
  }
}

/** The arc with `from < to` (same points, counter-clockwise). */
function counterClockwiseArc(s: Extract<PathSegment, { kind: 'arc' }>): Extract<PathSegment, { kind: 'arc' }> {
  return s.to >= s.from ? s : { ...s, from: s.to, to: s.from };
}

function isFullCircle(s: PathSegment): boolean {
  return s.kind === 'arc' && Math.abs(s.to - s.from) >= TWO_PI - 1e-12;
}

/** Where `p` lies along `s`: distance from the start for a line, angle for an arc (in
 * [from, from + 2pi)); `undefined` when it isn't on `s`. */
function parameterOn(s: PathSegment, p: Vector2): number | undefined {
  if (s.kind === 'line') {
    const dx = s.end.x - s.start.x;
    const dy = s.end.y - s.start.y;
    const len = Math.hypot(dx, dy);
    const t = ((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / len;
    const off = Math.abs((p.x - s.start.x) * dy - (p.y - s.start.y) * dx) / len;
    if (off > MERGE_DISTANCE || t < -MERGE_DISTANCE || t > len + MERGE_DISTANCE) return undefined;
    return t;
  }
  const d = Math.hypot(p.x - s.center.x, p.y - s.center.y);
  if (Math.abs(d - s.radius) > MERGE_DISTANCE) return undefined;
  const slack = MERGE_DISTANCE / s.radius;
  let angle = Math.atan2(p.y - s.center.y, p.x - s.center.x);
  while (angle < s.from - slack) angle += TWO_PI;
  while (angle >= s.from + TWO_PI - slack) angle -= TWO_PI;
  if (angle > s.to + slack) return undefined;
  return angle;
}

/** Length of a segment. */
export function segmentLength(s: PathSegment): number {
  return s.kind === 'line' ? Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) : Math.abs(s.to - s.from) * s.radius;
}

/** The point at distance `d` from the segment's start (or from its end, `fromEnd`), along it. */
export function pointAlong(s: PathSegment, d: number, fromEnd = false): Vector2 {
  if (s.kind === 'line') {
    const len = segmentLength(s);
    const [a, b] = fromEnd ? [s.end, s.start] : [s.start, s.end];
    return { x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len };
  }
  const sign = s.to > s.from ? 1 : -1;
  const angle = fromEnd ? s.to - (sign * d) / s.radius : s.from + (sign * d) / s.radius;
  return arcPoint(s.center, s.radius, angle);
}

/** The midpoint of a segment and its unit tangent there (direction of travel). */
export function segmentMidpoint(s: PathSegment): { point: Vector2; tangent: Vector2 } {
  if (s.kind === 'line') {
    const len = segmentLength(s);
    return {
      point: { x: (s.start.x + s.end.x) / 2, y: (s.start.y + s.end.y) / 2 },
      tangent: { x: (s.end.x - s.start.x) / len, y: (s.end.y - s.start.y) / len },
    };
  }
  const angle = (s.from + s.to) / 2;
  const sign = s.to > s.from ? 1 : -1;
  return {
    point: arcPoint(s.center, s.radius, angle),
    tangent: { x: -sign * Math.sin(angle), y: sign * Math.cos(angle) },
  };
}

/**
 * Splits `curves` (lines and arcs, possibly full circles, possibly overlapping) at every
 * contact, giving edges that meet only at their end vertices. Identical edges from overlapping
 * curves are kept once; degenerate curves are dropped.
 */
export function buildArrangement(curves: readonly PathSegment[]): Arrangement {
  const usable = curves
    .map((c) => (c.kind === 'arc' ? counterClockwiseArc(c) : c))
    .filter((c) =>
      c.kind === 'line'
        ? segmentLength(c) > MERGE_DISTANCE
        : c.radius > MERGE_DISTANCE && segmentLength(c) > MERGE_DISTANCE,
    );
  const bounds = usable.map(segmentBounds);
  const pool = contactPoints(usable, bounds);
  const edges = new EdgeSet();
  usable.forEach((c, ci) => splitCurve(c, pointsOn(c, bounds[ci]!, pool), pool, edges));
  return { vertices: pool.points, edges: edges.edges };
}

/** The curves' end points and every point where two of them meet. */
function contactPoints(usable: readonly PathSegment[], bounds: readonly Bounds[]): PointPool {
  const pool = new PointPool();
  for (const c of usable) {
    if (!isFullCircle(c)) {
      pool.add(segmentStart(c));
      pool.add(segmentEnd(c));
    }
  }
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      if (!boundsOverlap(bounds[i]!, bounds[j]!)) continue;
      const a = usable[i]!;
      const b = usable[j]!;
      const contacts = segmentContacts(a, b);
      if (contacts === 'overlap') {
        for (const [s, t] of [
          [a, b],
          [b, a],
        ] as const) {
          if (isFullCircle(s)) continue;
          for (const p of [segmentStart(s), segmentEnd(s)]) if (parameterOn(t, p) !== undefined) pool.add(p);
        }
      } else {
        for (const p of contacts) pool.add(p);
      }
    }
  }
  return pool;
}

/** Edges, keeping one of any that coincide (from overlapping curves). */
class EdgeSet {
  readonly edges: ArrangementEdge[] = [];
  private readonly seen = new Map<string, ArrangementEdge[]>();

  add(edge: ArrangementEdge): void {
    const key = `${Math.min(edge.start, edge.end)},${Math.max(edge.start, edge.end)},${edge.segment.kind}`;
    const list = this.seen.get(key) ?? [];
    const mid = segmentMidpoint(edge.segment).point;
    if (
      list.some((other) => {
        const m = segmentMidpoint(other.segment).point;
        return Math.hypot(m.x - mid.x, m.y - mid.y) <= MERGE_DISTANCE * 10;
      })
    ) {
      return;
    }
    list.push(edge);
    this.seen.set(key, list);
    this.edges.push(edge);
  }
}

/** The pool points on curve `c` (within its bounding `box`), by parameter along it. */
function pointsOn(c: PathSegment, box: Bounds, pool: PointPool): { t: number; v: number }[] {
  const onIt: { t: number; v: number }[] = [];
  pool.points.forEach((p, v) => {
    if (p.x < box.minX - 1e-6 || p.x > box.maxX + 1e-6 || p.y < box.minY - 1e-6 || p.y > box.maxY + 1e-6) return;
    const t = parameterOn(c, p);
    if (t !== undefined) onIt.push({ t, v });
  });
  return onIt.sort((a, b) => a.t - b.t);
}

/** Adds the edges curve `c` splits into at the points `onIt` (sorted by parameter). A full circle
 * with none gets one vertex, at its start. */
function splitCurve(c: PathSegment, onIt: { t: number; v: number }[], pool: PointPool, edges: EdgeSet): void {
  if (c.kind === 'line') {
    for (let k = 0; k + 1 < onIt.length; k++) {
      const [a, b] = [onIt[k]!, onIt[k + 1]!];
      if (a.v === b.v) continue;
      edges.add({ start: a.v, end: b.v, segment: { kind: 'line', start: pool.points[a.v]!, end: pool.points[b.v]! } });
    }
    return;
  }
  if (isFullCircle(c)) {
    if (onIt.length === 0) onIt.push({ t: c.from, v: pool.add(arcPoint(c.center, c.radius, c.from)) });
    const distinct = onIt.filter((p, k) => k === 0 || p.v !== onIt[k - 1]!.v);
    if (distinct.length > 1 && distinct.at(-1)!.v === distinct[0]!.v) distinct.pop();
    distinct.forEach((p, k) => {
      const next = distinct[(k + 1) % distinct.length]!;
      const to = k + 1 < distinct.length ? next.t : distinct[0]!.t + TWO_PI;
      edges.add({
        start: p.v,
        end: next.v,
        segment: { kind: 'arc', center: c.center, radius: c.radius, from: p.t, to },
      });
    });
    return;
  }
  for (let k = 0; k + 1 < onIt.length; k++) {
    const [a, b] = [onIt[k]!, onIt[k + 1]!];
    if (a.v === b.v || (b.t - a.t) * c.radius <= MERGE_DISTANCE) continue;
    edges.add({
      start: a.v,
      end: b.v,
      segment: { kind: 'arc', center: c.center, radius: c.radius, from: a.t, to: b.t },
    });
  }
}

interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function segmentBounds(s: PathSegment): Bounds {
  if (s.kind === 'line') {
    return {
      minX: Math.min(s.start.x, s.end.x),
      minY: Math.min(s.start.y, s.end.y),
      maxX: Math.max(s.start.x, s.end.x),
      maxY: Math.max(s.start.y, s.end.y),
    };
  }
  return {
    minX: s.center.x - s.radius,
    minY: s.center.y - s.radius,
    maxX: s.center.x + s.radius,
    maxY: s.center.y + s.radius,
  };
}

function boundsOverlap(a: Bounds, b: Bounds): boolean {
  const slack = 1e-6;
  return a.minX <= b.maxX + slack && b.minX <= a.maxX + slack && a.minY <= b.maxY + slack && b.minY <= a.maxY + slack;
}

/** A directed edge for `traceCycles`. */
export interface DirectedEdge {
  readonly start: number;
  readonly end: number;
  readonly segment: PathSegment;
}

/** `edge` traversed the other way. */
export function reverseEdge(edge: DirectedEdge): DirectedEdge {
  const s = edge.segment;
  return {
    start: edge.end,
    end: edge.start,
    segment: s.kind === 'line' ? { kind: 'line', start: s.end, end: s.start } : { ...s, from: s.to, to: s.from },
  };
}

/**
 * Walks directed boundary edges into closed cycles. Every vertex must have as many edges in as
 * out. Where several leave one vertex, the walk takes the first one turning clockwise from the
 * way it came (`'cw'`: keeps the region on the left of each edge apart from any other region
 * touching it at that vertex) or counter-clockwise (`'ccw'`: the same with the region on the
 * right).
 */
export function traceCycles(
  vertices: readonly Vector2[],
  edges: readonly DirectedEdge[],
  turn: 'cw' | 'ccw',
): DirectedEdge[][] {
  const outgoing = new Map<number, number[]>();
  edges.forEach((e, i) => {
    const list = outgoing.get(e.start);
    if (list) list.push(i);
    else outgoing.set(e.start, [i]);
  });
  const probe = (e: DirectedEdge): number => Math.min(1e-3, segmentLength(e.segment) * 0.01);
  const angleFrom = (v: number, p: Vector2): number => {
    const o = vertices[v]!;
    return Math.atan2(p.y - o.y, p.x - o.x);
  };

  const used = new Array<boolean>(edges.length).fill(false);
  const cycles: DirectedEdge[][] = [];
  for (let first = 0; first < edges.length; first++) {
    if (used[first]) continue;
    const cycle: DirectedEdge[] = [];
    let current = first;
    for (;;) {
      used[current] = true;
      const edge = edges[current]!;
      cycle.push(edge);
      const candidates = outgoing.get(edge.end) ?? [];
      if (candidates.length === 0) throw new Error('Internal error: open boundary in a face');
      let next = candidates[0]!;
      if (candidates.length > 1) {
        const back = angleFrom(edge.end, pointAlong(edge.segment, probe(edge), true));
        let best = Infinity;
        for (const c of candidates) {
          const out = angleFrom(edge.end, pointAlong(edges[c]!.segment, probe(edges[c]!)));
          let turnAngle = turn === 'cw' ? back - out : out - back;
          turnAngle = ((turnAngle % TWO_PI) + TWO_PI) % TWO_PI;
          if (turnAngle < 1e-12) turnAngle = TWO_PI;
          if (turnAngle < best) {
            best = turnAngle;
            next = c;
          }
        }
      }
      if (next === first) break;
      if (used[next]) throw new Error('Internal error: inconsistent face boundary');
      current = next;
    }
    cycles.push(cycle);
  }
  return cycles;
}

/** Signed area of a closed cycle (positive counter-clockwise). */
export function cycleArea(cycle: readonly DirectedEdge[]): number {
  return pathSignedArea(cycle.map((e) => e.segment));
}
