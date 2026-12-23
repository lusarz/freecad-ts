import type { Vector2 } from './vector2.js';

/**
 * A closed sketch path made of straight lines and circular arcs, in traversal order: each
 * segment starts where the previous one ended, and the last ends where the first starts.
 *
 * An arc runs around `center` from angle `from` to angle `to` (radians, measured from +X):
 * counter-clockwise when `to > from`, clockwise when `to < from`, never a full turn
 * (0 < |to - from| < 2pi).
 *
 * Like `polygon.ts`, every relation here is strict — touching counts as intersecting — because the
 * solid writers can't represent shared or tangent boundaries.
 */
export type PathSegment =
  | { readonly kind: 'line'; readonly start: Vector2; readonly end: Vector2 }
  | {
      readonly kind: 'arc';
      readonly center: Vector2;
      readonly radius: number;
      readonly from: number;
      readonly to: number;
    };

const EPSILON = 1e-9;
const TWO_PI = 2 * Math.PI;

export function arcPoint(center: Vector2, radius: number, angle: number): Vector2 {
  return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
}

export function segmentStart(s: PathSegment): Vector2 {
  return s.kind === 'line' ? s.start : arcPoint(s.center, s.radius, s.from);
}

export function segmentEnd(s: PathSegment): Vector2 {
  return s.kind === 'line' ? s.end : arcPoint(s.center, s.radius, s.to);
}

export function reverseSegment(s: PathSegment): PathSegment {
  return s.kind === 'line' ? { kind: 'line', start: s.end, end: s.start } : { ...s, from: s.to, to: s.from };
}

/** The same closed path traversed the other way. */
export function reversePath(segments: readonly PathSegment[]): PathSegment[] {
  return [...segments].reverse().map(reverseSegment);
}

/** Signed area (positive counter-clockwise), by Green's theorem: (1/2) closed integral of
 * x dy - y dx. An arc from a to b around c contributes
 * (1/2) [c.x (y_b - y_a) - c.y (x_b - x_a) + r^2 (b - a)]. */
export function pathSignedArea(segments: readonly PathSegment[]): number {
  let twice = 0;
  for (const s of segments) {
    const a = segmentStart(s);
    const b = segmentEnd(s);
    if (s.kind === 'line') twice += a.x * b.y - b.x * a.y;
    else {
      twice += s.center.x * (b.y - a.y) - s.center.y * (b.x - a.x) + s.radius * s.radius * (s.to - s.from);
    }
  }
  return twice / 2;
}

/** Whether `angle` lies on the arc (within a small tolerance at its ends). */
function onArcAngle(s: Extract<PathSegment, { kind: 'arc' }>, angle: number): boolean {
  const sweep = s.to - s.from;
  const tolerance = EPSILON / Math.max(s.radius, EPSILON);
  let delta = sweep > 0 ? angle - s.from : s.from - angle;
  delta = ((delta % TWO_PI) + TWO_PI) % TWO_PI;
  if (delta > TWO_PI - tolerance) delta -= TWO_PI;
  return delta >= -tolerance && delta <= Math.abs(sweep) + tolerance;
}

function onLine(p: Vector2, a: Vector2, b: Vector2): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const cross = (p.x - a.x) * dy - (p.y - a.y) * dx;
  if (Math.abs(cross) > EPSILON * Math.max(1, len)) return false;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len);
  return t >= -EPSILON / len && t <= 1 + EPSILON / len;
}

/** Points where the circle of arc `s` meets the infinite line through a, b (0, 1 or 2). */
function circleLinePoints(center: Vector2, radius: number, a: Vector2, b: Vector2): Vector2[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  // Foot of the perpendicular from the centre.
  const t = (center.x - a.x) * ux + (center.y - a.y) * uy;
  const fx = a.x + t * ux;
  const fy = a.y + t * uy;
  const d = Math.hypot(center.x - fx, center.y - fy);
  if (d > radius + EPSILON) return [];
  const h = Math.sqrt(Math.max(0, radius * radius - d * d));
  if (h <= EPSILON) return [{ x: fx, y: fy }];
  return [
    { x: fx - h * ux, y: fy - h * uy },
    { x: fx + h * ux, y: fy + h * uy },
  ];
}

/** Points where two circles meet (0, 1 or 2); `undefined` when they coincide. */
function circleCirclePoints(c1: Vector2, r1: number, c2: Vector2, r2: number): Vector2[] | undefined {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d <= EPSILON && Math.abs(r1 - r2) <= EPSILON) return undefined;
  if (d > r1 + r2 + EPSILON || d < Math.abs(r1 - r2) - EPSILON || d <= EPSILON) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1.x + (a * dx) / d;
  const my = c1.y + (a * dy) / d;
  if (h <= EPSILON) return [{ x: mx, y: my }];
  return [
    { x: mx + (h * dy) / d, y: my - (h * dx) / d },
    { x: mx - (h * dy) / d, y: my + (h * dx) / d },
  ];
}

function angleOf(center: Vector2, p: Vector2): number {
  return Math.atan2(p.y - center.y, p.x - center.x);
}

function near(a: Vector2, b: Vector2): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= 1e-7;
}

/**
 * The points two segments share, or `'overlap'` when they share a stretch (collinear lines,
 * arcs on one circle). Touching at an end counts.
 */
export function segmentContacts(s: PathSegment, t: PathSegment): Vector2[] | 'overlap' {
  if (s.kind === 'line' && t.kind === 'line') {
    const { start: a1, end: a2 } = s;
    const { start: b1, end: b2 } = t;
    const d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x);
    const lenProduct = Math.hypot(a2.x - a1.x, a2.y - a1.y) * Math.hypot(b2.x - b1.x, b2.y - b1.y);
    if (Math.abs(d) <= EPSILON * lenProduct) {
      // Parallel: overlapping when collinear and sharing more than a point.
      const shared = [a1, a2].filter((p) => onLine(p, b1, b2));
      shared.push(...[b1, b2].filter((p) => onLine(p, a1, a2)));
      const distinct = shared.filter((p, i) => shared.findIndex((q) => near(p, q)) === i);
      return distinct.length >= 2 ? 'overlap' : distinct;
    }
    const u = ((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d;
    const p = { x: a1.x + u * (a2.x - a1.x), y: a1.y + u * (a2.y - a1.y) };
    return onLine(p, a1, a2) && onLine(p, b1, b2) ? [p] : [];
  }
  if (s.kind === 'arc' && t.kind === 'arc') {
    const points = circleCirclePoints(s.center, s.radius, t.center, t.radius);
    if (points === undefined) {
      // Same circle: overlapping if the angular ranges share more than an end point.
      const ends = [segmentStart(t), segmentEnd(t)].filter((p) => onArcAngle(s, angleOf(s.center, p)));
      ends.push(...[segmentStart(s), segmentEnd(s)].filter((p) => onArcAngle(t, angleOf(t.center, p))));
      const distinct = ends.filter((p, i) => ends.findIndex((q) => near(p, q)) === i);
      if (distinct.length >= 2) return 'overlap';
      // Two distinct shared end points can't happen without overlap; one is a touch.
      return distinct;
    }
    return points.filter((p) => onArcAngle(s, angleOf(s.center, p)) && onArcAngle(t, angleOf(t.center, p)));
  }
  const [arc, line] = s.kind === 'arc' ? [s, t] : [t, s];
  if (arc.kind !== 'arc' || line.kind !== 'line') return [];
  return circleLinePoints(arc.center, arc.radius, line.start, line.end).filter(
    (p) => onArcAngle(arc, angleOf(arc.center, p)) && onLine(p, line.start, line.end),
  );
}

/**
 * Why `segments` isn't a simple closed path (each segment's end meets the next's start, no
 * zero-length segment, arcs less than a full turn, no segment touching any other except its
 * neighbours at their shared point, non-zero area), or `undefined` if it is.
 */
export function simplePathProblem(segments: readonly PathSegment[]): string | undefined {
  const n = segments.length;
  if (n < 2) return `has ${n} segment(s), needs at least 2`;
  for (let i = 0; i < n; i++) {
    const problem = segmentProblem(segments, i);
    if (problem) return problem;
  }
  if (Math.abs(pathSignedArea(segments)) <= EPSILON) return 'has zero area';
  return contactProblem(segments);
}

/** Why segment i isn't a proper piece of a closed path: zero-length, a full-turn arc, or not
 * ending where the next one starts. */
function segmentProblem(segments: readonly PathSegment[], i: number): string | undefined {
  const s = segments[i]!;
  const next = (i + 1) % segments.length;
  if (s.kind === 'arc') {
    const sweep = Math.abs(s.to - s.from);
    if (!(s.radius > EPSILON)) return `segment ${i} has a non-positive radius`;
    if (!(sweep * s.radius > EPSILON) || sweep >= TWO_PI - EPSILON) {
      return `segment ${i} is an arc of zero length or a full turn`;
    }
  } else if (near(s.start, s.end)) return `segment ${i} has zero length`;
  if (!near(segmentEnd(s), segmentStart(segments[next]!))) {
    return `segment ${i} doesn't end where segment ${next} starts`;
  }
  return undefined;
}

/** Why two segments meet other than as neighbours at their shared point, if they do. */
function contactProblem(segments: readonly PathSegment[]): string | undefined {
  const n = segments.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const contacts = segmentContacts(segments[i]!, segments[j]!);
      if (contacts === 'overlap') return `segments ${i} and ${j} overlap`;
      // Neighbours may share their common point (and only it).
      const allowed: Vector2[] = [];
      if (j === i + 1) allowed.push(segmentStart(segments[j]!));
      if (i === 0 && j === n - 1) allowed.push(segmentStart(segments[0]!));
      if (contacts.some((p) => !allowed.some((q) => near(p, q)))) {
        return `segments ${i} and ${j} touch or cross`;
      }
    }
  }
  return undefined;
}

/** Whether any segment of `a` touches any segment of `b`. */
export function pathsTouch(a: readonly PathSegment[], b: readonly PathSegment[]): boolean {
  return a.some((s) =>
    b.some((t) => {
      const contacts = segmentContacts(s, t);
      return contacts === 'overlap' || contacts.length > 0;
    }),
  );
}

/**
 * Strict point-in-path test (false on the boundary), by counting crossings of a ray from `p` in a
 * fixed, deliberately irrational direction (so it practically never grazes a vertex or a tangent).
 */
export function pointStrictlyInsidePath(p: Vector2, segments: readonly PathSegment[]): boolean {
  const far = 1e7;
  const ray: PathSegment = {
    kind: 'line',
    start: p,
    end: { x: p.x + far * Math.cos(1), y: p.y + far * Math.sin(1) },
  };
  let crossings = 0;
  for (const s of segments) {
    const contacts = segmentContacts(ray, s);
    if (contacts === 'overlap') return false;
    for (const c of contacts) {
      if (near(c, p)) return false; // on the boundary
      crossings++;
    }
  }
  return crossings % 2 === 1;
}
