import type { Vector2 } from './vector2.js';

/**
 * 2D polygon checks for sketch profiles (straight edges only). A polygon is its vertex loop; the
 * closing edge from the last vertex back to the first is implied.
 *
 * Every relation here is *strict*: touching counts as intersecting. The solid writers that use
 * these checks can't represent shared or tangent boundaries (that's where a real boolean kernel
 * would be needed), so anything borderline is rejected rather than half-handled.
 */

/** Distances below this count as zero. Sketch coordinates are millimetres. */
const EPSILON = 1e-9;

/** Twice-signed area: positive when the loop runs counter-clockwise. */
export function signedArea(loop: readonly Vector2[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!;
    const b = loop[(i + 1) % loop.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** The loop with counter-clockwise orientation (reversed if needed, otherwise as given). */
export function counterClockwise(loop: readonly Vector2[]): readonly Vector2[] {
  return signedArea(loop) < 0 ? [...loop].reverse() : loop;
}

function orient(a: Vector2, b: Vector2, c: Vector2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(p: Vector2, a: Vector2, b: Vector2): boolean {
  return (
    Math.abs(orient(a, b, p)) <= EPSILON * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) &&
    p.x >= Math.min(a.x, b.x) - EPSILON &&
    p.x <= Math.max(a.x, b.x) + EPSILON &&
    p.y >= Math.min(a.y, b.y) - EPSILON &&
    p.y <= Math.max(a.y, b.y) + EPSILON
  );
}

/** Whether two closed segments share any point (crossing, touching or overlapping). */
export function segmentsTouch(a1: Vector2, a2: Vector2, b1: Vector2, b2: Vector2): boolean {
  const d1 = orient(b1, b2, a1);
  const d2 = orient(b1, b2, a2);
  const d3 = orient(a1, a2, b1);
  const d4 = orient(a1, a2, b2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return (
    onSegment(a1, b1, b2) || onSegment(a2, b1, b2) || onSegment(b1, a1, a2) || onSegment(b2, a1, a2)
  );
}

function edges(loop: readonly Vector2[]): [Vector2, Vector2][] {
  return loop.map((p, i) => [p, loop[(i + 1) % loop.length]!]);
}

/**
 * Why `loop` isn't a simple polygon (at least 3 vertices, no zero-length edges, no edge touching
 * any edge other than its two neighbours at their shared vertex), or `undefined` if it is.
 */
export function simplePolygonProblem(loop: readonly Vector2[]): string | undefined {
  const n = loop.length;
  if (n < 3) return `has ${n} edge(s), needs at least 3`;
  const sides = edges(loop);
  for (let i = 0; i < n; i++) {
    const [a, b] = sides[i]!;
    if (Math.hypot(b.x - a.x, b.y - a.y) <= EPSILON) return `edge ${i} has zero length`;
  }
  if (Math.abs(signedArea(loop)) <= EPSILON) return 'has zero area';
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const neighbours = j === i + 1 || (i === 0 && j === n - 1);
      const [a1, a2] = sides[i]!;
      const [b1, b2] = sides[j]!;
      if (neighbours) {
        // Adjacent edges share one vertex; neither's far end may lie on the other (folding back).
        const otherA = j === i + 1 ? a1 : a2;
        const otherB = j === i + 1 ? b2 : b1;
        if (onSegment(otherA, b1, b2) || onSegment(otherB, a1, a2)) {
          return `edges ${i} and ${j} overlap`;
        }
      } else if (segmentsTouch(a1, a2, b1, b2)) {
        return `edges ${i} and ${j} touch or cross`;
      }
    }
  }
  return undefined;
}

/** Strict point-in-polygon: false on the boundary. */
export function pointStrictlyInside(point: Vector2, loop: readonly Vector2[]): boolean {
  let inside = false;
  for (const [a, b] of edges(loop)) {
    if (onSegment(point, a, b)) return false;
    if (a.y > point.y !== b.y > point.y) {
      const x = a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (x > point.x) inside = !inside;
    }
  }
  return inside;
}

function boundariesTouch(a: readonly Vector2[], b: readonly Vector2[]): boolean {
  const bEdges = edges(b);
  return edges(a).some(([a1, a2]) => bEdges.some(([b1, b2]) => segmentsTouch(a1, a2, b1, b2)));
}

/** Whether simple polygon `inner` lies strictly inside simple polygon `outer` (no shared points). */
export function polygonStrictlyInside(
  inner: readonly Vector2[],
  outer: readonly Vector2[],
): boolean {
  return !boundariesTouch(inner, outer) && pointStrictlyInside(inner[0]!, outer);
}

/** Whether two simple polygons share no point at all (neither touches nor contains the other). */
export function polygonsDisjoint(a: readonly Vector2[], b: readonly Vector2[]): boolean {
  return !boundariesTouch(a, b) && !pointStrictlyInside(a[0]!, b) && !pointStrictlyInside(b[0]!, a);
}
