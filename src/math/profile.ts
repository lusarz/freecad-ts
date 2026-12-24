import {
  arcPoint,
  pathSignedArea,
  pathsTouch,
  pointStrictlyInsidePath,
  reversePath,
  segmentEnd,
  segmentStart,
  type PathSegment,
} from './path.js';
import { counterClockwise } from './polygon.js';
import type { Vector2 } from './vector2.js';

/**
 * A closed sketch loop: a simple polygon (straight edges, closing edge implied), a full circle,
 * or a path of lines and arcs (`path.ts`). Every relation here is strict — touching counts as
 * overlapping — because the solid writers can't represent shared or tangent boundaries.
 */
export type ProfileLoop =
  | { readonly kind: 'polygon'; readonly points: readonly Vector2[] }
  | { readonly kind: 'circle'; readonly center: Vector2; readonly radius: number }
  | { readonly kind: 'path'; readonly segments: readonly PathSegment[] };

/** The loop as path segments (a circle as two half-turn arcs), in its own traversal order. */
export function loopSegments(loop: ProfileLoop): readonly PathSegment[] {
  if (loop.kind === 'path') return loop.segments;
  if (loop.kind === 'circle') {
    const { center, radius } = loop;
    return [
      { kind: 'arc', center, radius, from: 0, to: Math.PI },
      { kind: 'arc', center, radius, from: Math.PI, to: 2 * Math.PI },
    ];
  }
  return loop.points.map((start, i) => ({
    kind: 'line',
    start,
    end: loop.points[(i + 1) % loop.points.length]!,
  }));
}

/** The loop's axis-aligned bounding box. */
export function loopBounds(loop: ProfileLoop): { readonly min: Vector2; readonly max: Vector2 } {
  const points = loopSegments(loop).flatMap((s) => {
    const ends = [segmentStart(s), segmentEnd(s)];
    if (s.kind === 'line') return ends;
    // An arc can also reach furthest where it crosses an axis direction, every quarter turn
    const quarter = Math.PI / 2;
    const last = Math.max(s.from, s.to);
    for (let k = Math.ceil(Math.min(s.from, s.to) / quarter); k * quarter <= last; k++) {
      ends.push(arcPoint(s.center, s.radius, k * quarter));
    }
    return ends;
  });
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

export function loopArea(loop: ProfileLoop): number {
  return Math.abs(pathSignedArea(loopSegments(loop)));
}

/** The loop running counter-clockwise (circles are returned as given). */
export function normalizeLoop(loop: ProfileLoop): ProfileLoop {
  if (loop.kind === 'circle') return loop;
  if (loop.kind === 'polygon') return { kind: 'polygon', points: counterClockwise(loop.points) };
  return pathSignedArea(loop.segments) < 0 ? { kind: 'path', segments: reversePath(loop.segments) } : loop;
}

/** Whether `inner` lies strictly inside `outer` (no shared points). */
export function loopStrictlyInside(inner: ProfileLoop, outer: ProfileLoop): boolean {
  const a = loopSegments(inner);
  const b = loopSegments(outer);
  return !pathsTouch(a, b) && pointStrictlyInsidePath(segmentStart(a[0]!), b);
}

/** Whether two loops share no point at all (neither touches nor contains the other). */
export function loopsDisjoint(a: ProfileLoop, b: ProfileLoop): boolean {
  const sa = loopSegments(a);
  const sb = loopSegments(b);
  return (
    !pathsTouch(sa, sb) &&
    !pointStrictlyInsidePath(segmentStart(sa[0]!), sb) &&
    !pointStrictlyInsidePath(segmentStart(sb[0]!), sa)
  );
}

/**
 * Whether two loops are the same closed curve (to within 1e-9), whatever their kind, starting
 * point or direction: e.g. the same circle sketched twice, or a polygon and a path of the same
 * lines.
 */
export function loopsEqual(a: ProfileLoop, b: ProfileLoop): boolean {
  const sa = loopSegments(normalizeLoop(a));
  const sb = loopSegments(normalizeLoop(b));
  if (sa.length !== sb.length) return false;
  for (let shift = 0; shift < sb.length; shift++) {
    if (sa.every((s, k) => segmentsEqual(s, sb[(k + shift) % sb.length]!))) return true;
  }
  return false;
}

const SAME = 1e-9;

function samePoint(p: Vector2, q: Vector2): boolean {
  return Math.abs(p.x - q.x) <= SAME && Math.abs(p.y - q.y) <= SAME;
}

function segmentsEqual(s: PathSegment, t: PathSegment): boolean {
  if (s.kind !== t.kind) return false;
  if (!samePoint(segmentStart(s), segmentStart(t)) || !samePoint(segmentEnd(s), segmentEnd(t))) {
    return false;
  }
  if (s.kind === 'line' || t.kind === 'line') return true;
  // Same endpoints, centre, radius and sweep: the same arc (angles may differ by full turns).
  return (
    samePoint(s.center, t.center) &&
    Math.abs(s.radius - t.radius) <= SAME &&
    Math.abs(s.to - s.from - (t.to - t.from)) <= SAME
  );
}
