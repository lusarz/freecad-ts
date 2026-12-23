import { arcPoint, segmentContacts, segmentEnd, segmentStart, type PathSegment } from '../../math/path.js';
import type { Vector2 } from '../../math/vector2.js';
import { TOL, TWO_PI } from './shared.js';

/** 2D helpers: bounding boxes, distances, and clipping lines and circles to sketch regions. */

export interface Box2 {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export function uniqueSorted(values: readonly number[], tol: number, period?: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) if (out.length === 0 || v - out.at(-1)! > tol) out.push(v);
  if (period !== undefined && out.length > 1 && out[0]! + period - out.at(-1)! <= tol) out.pop();
  return out;
}

export function loopBox(segments: readonly PathSegment[]): Box2 {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of segments) {
    const pts =
      s.kind === 'line'
        ? [s.start, s.end]
        : [
            { x: s.center.x - s.radius, y: s.center.y - s.radius },
            { x: s.center.x + s.radius, y: s.center.y + s.radius },
          ];
    for (const p of pts) {
      [minX, minY, maxX, maxY] = [Math.min(minX, p.x), Math.min(minY, p.y), Math.max(maxX, p.x), Math.max(maxY, p.y)];
    }
  }
  return { minX, minY, maxX, maxY };
}

export function segmentBox(s: PathSegment): Box2 {
  return loopBox([s]);
}

/** The smallest box holding all of `boxes` (at least one). */
export function unionBox(boxes: readonly Box2[]): Box2 {
  return boxes.reduce((b, c) => ({
    minX: Math.min(b.minX, c.minX),
    minY: Math.min(b.minY, c.minY),
    maxX: Math.max(b.maxX, c.maxX),
    maxY: Math.max(b.maxY, c.maxY),
  }));
}

export function angleInRange(angle: number, from: number, to: number, slack: number): boolean {
  if (to - from >= TWO_PI - 1e-12) return true;
  let a = angle;
  while (a < from - slack) a += TWO_PI;
  while (a > from + TWO_PI - slack) a -= TWO_PI;
  return a <= to + slack;
}

export function distanceToSegment(s: PathSegment, p: Vector2): number {
  if (s.kind === 'line') {
    const dx = s.end.x - s.start.x;
    const dy = s.end.y - s.start.y;
    const len2 = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / len2));
    return Math.hypot(p.x - s.start.x - t * dx, p.y - s.start.y - t * dy);
  }
  const angle = Math.atan2(p.y - s.center.y, p.x - s.center.x);
  const [from, to] = [Math.min(s.from, s.to), Math.max(s.from, s.to)];
  if (angleInRange(angle, from, to, 0)) return Math.abs(Math.hypot(p.x - s.center.x, p.y - s.center.y) - s.radius);
  const a = segmentStart(s);
  const b = segmentEnd(s);
  return Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y));
}

export function circleCircle(c1: Vector2, r1: number, c2: Vector2, r2: number): Vector2[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d <= TOL || d > r1 + r2 + TOL || d < Math.abs(r1 - r2) - TOL) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1.x + (a * dx) / d;
  const my = c1.y + (a * dy) / d;
  if (h <= TOL) return [{ x: mx, y: my }];
  return [
    { x: mx + (h * dy) / d, y: my - (h * dx) / d },
    { x: mx - (h * dy) / d, y: my + (h * dx) / d },
  ];
}

/** The parameter intervals of the line p + t d (|d| = 1) inside `box` (Liang-Barsky). */
export function clipLineToBox(p: Vector2, d: Vector2, box: Box2): [number, number][] {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [q, dq, a, b] of [
    [p.x, d.x, box.minX, box.maxX],
    [p.y, d.y, box.minY, box.maxY],
  ] as const) {
    if (Math.abs(dq) < 1e-12) {
      if (q < a - TOL || q > b + TOL) return [];
      continue;
    }
    const t0 = (a - q) / dq;
    const t1 = (b - q) / dq;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
  }
  return hi - lo > TOL ? [[lo, hi]] : [];
}

/** The parameter intervals of the line p + t d (|d| = 1) in a closed region bounded by `loops`. */
export function clipLineToLoops(
  p: Vector2,
  d: Vector2,
  loops: readonly (readonly PathSegment[])[],
  contains: (x: number, y: number) => boolean,
): [number, number][] {
  const box = unionBox(loops.map(loopBox));
  const range = clipLineToBox(p, d, {
    minX: box.minX - 1,
    maxX: box.maxX + 1,
    minY: box.minY - 1,
    maxY: box.maxY + 1,
  });
  if (range.length === 0) return [];
  const [tMin, tMax] = range[0]!;
  const ray: PathSegment = {
    kind: 'line',
    start: { x: p.x + tMin * d.x, y: p.y + tMin * d.y },
    end: { x: p.x + tMax * d.x, y: p.y + tMax * d.y },
  };
  const param = (q: Vector2): number => (q.x - p.x) * d.x + (q.y - p.y) * d.y;
  const ts = [tMin, tMax];
  for (const loop of loops) {
    for (const s of loop) {
      const contacts = segmentContacts(ray, s);
      if (contacts === 'overlap') ts.push(param(segmentStart(s)), param(segmentEnd(s)));
      else for (const q of contacts) ts.push(param(q));
    }
  }
  const sorted = uniqueSorted(
    ts.filter((t) => t >= tMin - TOL && t <= tMax + TOL),
    TOL,
  );
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < sorted.length; k++) {
    const [a, b] = [sorted[k]!, sorted[k + 1]!];
    const m = (a + b) / 2;
    if (!contains(p.x + m * d.x, p.y + m * d.y)) continue;
    const last = out.at(-1);
    if (last && Math.abs(last[1] - a) <= TOL) last[1] = b;
    else out.push([a, b]);
  }
  return out;
}

/** The angle intervals [a0, a1] (a0 < a1, a full turn when a1 - a0 = 2pi) of a circle inside a
 * closed region bounded by `loops`. */
export function clipCircleToLoops(
  c: Vector2,
  r: number,
  loops: readonly (readonly PathSegment[])[],
  contains: (x: number, y: number) => boolean,
): [number, number][] {
  const circle: PathSegment = { kind: 'arc', center: c, radius: r, from: 0, to: TWO_PI };
  const angleOf = (q: Vector2): number => ((Math.atan2(q.y - c.y, q.x - c.x) % TWO_PI) + TWO_PI) % TWO_PI;
  const angles: number[] = [];
  for (const loop of loops) {
    for (const s of loop) {
      const contacts = segmentContacts(circle, s);
      if (contacts === 'overlap') {
        for (const q of [segmentStart(s), segmentEnd(s)]) angles.push(angleOf(q));
      } else for (const q of contacts) angles.push(angleOf(q));
    }
  }
  const sorted = uniqueSorted(angles, TOL / r, TWO_PI);
  if (sorted.length === 0) {
    const q = arcPoint(c, r, 0);
    return contains(q.x, q.y) ? [[0, TWO_PI]] : [];
  }
  const out: [number, number][] = [];
  sorted.forEach((a, k) => {
    const b = k + 1 < sorted.length ? sorted[k + 1]! : sorted[0]! + TWO_PI;
    const q = arcPoint(c, r, (a + b) / 2);
    if (!contains(q.x, q.y)) return;
    const last = out.at(-1);
    if (last && Math.abs(last[1] - a) <= TOL / r) last[1] = b;
    else out.push([a, b]);
  });
  // Join the last interval with the first across 2pi.
  if (out.length > 1 && Math.abs(out.at(-1)![1] - TWO_PI - out[0]![0]) <= TOL / r) {
    out[0]![0] = out.at(-1)![0] - TWO_PI;
    out.pop();
  }
  if (out.length === 1 && out[0]![1] - out[0]![0] >= TWO_PI - TOL / r) return [[0, TWO_PI]];
  return out;
}
