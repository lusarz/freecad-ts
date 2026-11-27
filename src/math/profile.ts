import {
  counterClockwise,
  pointStrictlyInside,
  polygonsDisjoint,
  polygonStrictlyInside,
  signedArea,
} from './polygon.js';
import type { Vector2 } from './vector2.js';

/**
 * A closed sketch loop: a simple polygon (straight edges, closing edge implied) or a full circle.
 * Like `polygon.ts`, every relation here is strict — touching counts as overlapping — because the
 * solid writers can't represent shared or tangent boundaries.
 */
export type ProfileLoop =
  | { readonly kind: 'polygon'; readonly points: readonly Vector2[] }
  | { readonly kind: 'circle'; readonly center: Vector2; readonly radius: number };

const EPSILON = 1e-9;

export function loopArea(loop: ProfileLoop): number {
  return loop.kind === 'circle'
    ? Math.PI * loop.radius * loop.radius
    : Math.abs(signedArea(loop.points));
}

/** The loop with a polygon's points counter-clockwise (circles are returned as given). */
export function normalizeLoop(loop: ProfileLoop): ProfileLoop {
  return loop.kind === 'circle' ? loop : { kind: 'polygon', points: counterClockwise(loop.points) };
}

function distanceToSegment(p: Vector2, a: Vector2, b: Vector2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The smallest distance from `p` to the polygon's boundary. */
function distanceToBoundary(p: Vector2, points: readonly Vector2[]): number {
  return Math.min(
    ...points.map((a, i) => distanceToSegment(p, a, points[(i + 1) % points.length]!)),
  );
}

/** Whether `inner` lies strictly inside `outer` (no shared points). */
export function loopStrictlyInside(inner: ProfileLoop, outer: ProfileLoop): boolean {
  if (outer.kind === 'polygon') {
    if (inner.kind === 'polygon') return polygonStrictlyInside(inner.points, outer.points);
    return (
      pointStrictlyInside(inner.center, outer.points) &&
      distanceToBoundary(inner.center, outer.points) - inner.radius > EPSILON
    );
  }
  if (inner.kind === 'polygon') {
    // A disc is convex: a polygon is inside it exactly when all its vertices are.
    return inner.points.every(
      (p) => outer.radius - Math.hypot(p.x - outer.center.x, p.y - outer.center.y) > EPSILON,
    );
  }
  const d = Math.hypot(inner.center.x - outer.center.x, inner.center.y - outer.center.y);
  return outer.radius - (d + inner.radius) > EPSILON;
}

/** Whether two loops share no point at all (neither touches nor contains the other). */
export function loopsDisjoint(a: ProfileLoop, b: ProfileLoop): boolean {
  if (a.kind === 'polygon' && b.kind === 'polygon') return polygonsDisjoint(a.points, b.points);
  if (a.kind === 'circle' && b.kind === 'circle') {
    const d = Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y);
    return d - (a.radius + b.radius) > EPSILON;
  }
  const circle = a.kind === 'circle' ? a : b;
  const polygon = a.kind === 'polygon' ? a : b;
  if (circle.kind !== 'circle' || polygon.kind !== 'polygon') return false; // unreachable
  // Disjoint exactly when the boundary stays farther than the radius and the centre is outside
  // (a polygon inside the disc would have its boundary closer than the radius).
  return (
    !pointStrictlyInside(circle.center, polygon.points) &&
    distanceToBoundary(circle.center, polygon.points) - circle.radius > EPSILON
  );
}
