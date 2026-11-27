import {
  pathSignedArea,
  pathsTouch,
  pointStrictlyInsidePath,
  reversePath,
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

export function loopArea(loop: ProfileLoop): number {
  return Math.abs(pathSignedArea(loopSegments(loop)));
}

/** The loop running counter-clockwise (circles are returned as given). */
export function normalizeLoop(loop: ProfileLoop): ProfileLoop {
  if (loop.kind === 'circle') return loop;
  if (loop.kind === 'polygon') return { kind: 'polygon', points: counterClockwise(loop.points) };
  return pathSignedArea(loop.segments) < 0
    ? { kind: 'path', segments: reversePath(loop.segments) }
    : loop;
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
