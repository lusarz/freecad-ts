import {
  buildArrangement,
  cycleArea,
  MERGE_DISTANCE,
  reverseEdge,
  segmentLength,
  segmentMidpoint,
  traceCycles,
  type DirectedEdge,
} from '../math/arrangement.js';
import {
  arcPoint,
  pointStrictlyInsidePath,
  segmentContacts,
  segmentEnd,
  segmentStart,
  type PathSegment,
} from '../math/path.js';
import { transformDirection, transformPoint, type Placement } from '../math/placement.js';
import { loopSegments, type ProfileLoop } from '../math/profile.js';
import type { Vector2 } from '../math/vector2.js';
import { add, cross, dot, length, normalize, scale, subtract, type Vector3 } from '../math/vector3.js';
import { buildSolidBrep, type SolidEdge, type SolidEdgeUse, type SolidFace } from './solid.js';

/**
 * One PartDesign feature, as a solid it adds or removes: the region of `loops` (even-odd: a loop
 * inside another is a hole in it, as FreeCAD makes faces from nested wires) in its sketch
 * plane's frame, extruded between heights `from` and `to` along the frame's local +Z. A Pocket's
 * `ThroughAll` side is infinite. The first feature must be a finite `'add'` (the base Pad).
 */
export interface SolidFeature {
  /** The sketch plane's placement (without the sketch offset): heights run along its local +Z. */
  readonly frame: Placement;
  readonly loops: readonly ProfileLoop[];
  readonly from: number;
  readonly to: number;
  readonly kind: 'add' | 'cut';
}

export interface FeatureSolid {
  readonly brep: string;
  readonly volume: number;
}

/**
 * Builds the solid that a sequence of features leaves (each applied to the result of the ones
 * before it), without a boolean kernel: features may run along different axes, touch, overlap
 * and cross each other's outlines, as long as every place two of their surfaces meet is a line
 * or a circle (see docs/geometry-and-brep.md, "Features on several planes").
 *
 * Method (boundary evaluation): the solid's boundary lies on the features' own faces. Every
 * distinct plane and cylinder carrying such a face is split along everything that crosses it —
 * on a plane, a 2D arrangement of the lines and circles where the other faces meet it; on a
 * cylinder (whose crossings can only be circles around it and lines along it), a grid of angles
 * and heights. Each piece is kept if the solid (evaluated point by point from the feature list)
 * has material on exactly one side of it, facing away from the material. Kept pieces next to
 * each other on one surface merge into one face; edges are matched between faces, split where
 * another face's vertex lies on them and rejoined where nothing meets them, then written by
 * `buildSolidBrep`, which re-checks that the shell is closed and consistently oriented.
 *
 * Throws (RangeError) when the result isn't one solid without voids, when two surfaces would
 * meet along a curve other than a line or circle (an ellipse or a cylinder-cylinder curve), or
 * when it would be non-manifold (two parts of the solid touching along an edge).
 */
export function buildFeatureSolid(features: readonly SolidFeature[]): FeatureSolid {
  const model = new Model(features);
  return model.build();
}

const TOL = MERGE_DISTANCE;
/** Distance of the probe points from a piece (along it and off its surface). */
const PROBE = 1e-5;
const TWO_PI = 2 * Math.PI;
const PARALLEL = 1e-9;

interface Frame {
  readonly o: Vector3;
  readonly ex: Vector3;
  readonly ey: Vector3;
  readonly ez: Vector3;
}

function snap(v: Vector3): Vector3 {
  const s = (c: number): number => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c);
  return { x: s(v.x), y: s(v.y), z: s(v.z) };
}

function frameOf(p: Placement): Frame {
  return {
    o: transformPoint(p, { x: 0, y: 0, z: 0 }),
    ex: snap(transformDirection(p, { x: 1, y: 0, z: 0 })),
    ey: snap(transformDirection(p, { x: 0, y: 1, z: 0 })),
    ez: snap(transformDirection(p, { x: 0, y: 0, z: 1 })),
  };
}

function toGlobal(f: Frame, x: number, y: number, z: number): Vector3 {
  return add(f.o, add(scale(f.ex, x), add(scale(f.ey, y), scale(f.ez, z))));
}

function toLocal(f: Frame, p: Vector3): Vector3 {
  const r = subtract(p, f.o);
  return { x: dot(r, f.ex), y: dot(r, f.ey), z: dot(r, f.ez) };
}

/** The direction with its first significant component positive. */
function canonical(v: Vector3): Vector3 {
  const first = [v.x, v.y, v.z].find((c) => Math.abs(c) > 1e-9) ?? 1;
  return first < 0 ? scale(v, -1) : v;
}

/** A unit vector perpendicular to `n`. */
function perpendicular(n: Vector3): Vector3 {
  const helper = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return normalize(cross(helper, n));
}

interface Feature {
  readonly index: number;
  readonly frame: Frame;
  readonly loops: readonly (readonly PathSegment[])[];
  readonly boxes: readonly { minX: number; minY: number; maxX: number; maxY: number }[];
  readonly lo: number;
  readonly hi: number;
  /** The height range the feature's faces are built over (infinite sides clamped). */
  readonly gLo: number;
  readonly gHi: number;
  readonly kind: 'add' | 'cut';
}

interface PlaneSurface {
  readonly kind: 'plane';
  readonly n: Vector3;
  readonly d: number;
  readonly o: Vector3;
  readonly u: Vector3;
  readonly v: Vector3;
  readonly faces: number[];
}
interface CylinderSurface {
  readonly kind: 'cylinder';
  readonly a: Vector3;
  readonly c: Vector3;
  readonly r: number;
  readonly x: Vector3;
  readonly y: Vector3;
  readonly faces: number[];
}
type Surface = PlaneSurface | CylinderSurface;

/** A face of one feature's prism: a cap (the region at height z), a flat wall (sketch line a-b)
 * or a round wall (sketch arc, counter-clockwise from..to, or a full circle). */
type FeatureFace =
  | { readonly kind: 'cap'; readonly feature: number; readonly surface: number; readonly z: number }
  | {
      readonly kind: 'wall';
      readonly feature: number;
      readonly surface: number;
      readonly a: Vector2;
      readonly b: Vector2;
    }
  | {
      readonly kind: 'round';
      readonly feature: number;
      readonly surface: number;
      readonly center: Vector2;
      readonly radius: number;
      readonly from: number;
      readonly to: number;
    };

/** A piece of curve in space: a line, or an arc running counter-clockwise about `axis` from p0
 * by `sweep` (a full circle when sweep = 2pi, p0 = p1). */
type Curve3 =
  | { readonly kind: 'line'; readonly p0: Vector3; readonly p1: Vector3 }
  | {
      readonly kind: 'arc';
      readonly center: Vector3;
      readonly axis: Vector3;
      readonly radius: number;
      readonly p0: Vector3;
      readonly p1: Vector3;
      readonly sweep: number;
    };

/** A face of the result, before edges are shared: its surface and wires of curves in order. */
interface ResultFace {
  readonly surface: SolidFace['surface'];
  readonly wires: Curve3[][];
  /** Its share of the volume integral (1/3) * integral of x . n dA. */
  readonly volume: number;
}

class Model {
  private readonly features: Feature[];
  private readonly surfaces: Surface[] = [];
  private readonly faces: FeatureFace[] = [];
  /** Lines where a round wall touches another surface tangentially (see `checkTangents`). */
  private readonly tangents: {
    surfaces: [number, number];
    line: Extract<Curve3, { kind: 'line' }>;
    features: number[];
  }[] = [];

  constructor(input: readonly SolidFeature[]) {
    if (input.length === 0 || input[0]!.kind !== 'add') throw new RangeError('The first feature must add material');
    input.forEach((f, i) => {
      if (!(f.to - f.from > TOL)) throw new RangeError(`Feature ${i}: its height range must be positive`);
      if (f.kind === 'add' && !(Number.isFinite(f.from) && Number.isFinite(f.to))) {
        throw new RangeError(`Feature ${i}: a pad needs a finite height range`);
      }
      if (f.loops.length === 0) throw new RangeError(`Feature ${i} has no profile`);
    });
    // Bounds of all material, to clamp infinite cuts to.
    const corners: Vector3[] = [];
    for (const f of input) {
      if (f.kind !== 'add') continue;
      const frame = frameOf(f.frame);
      for (const loop of f.loops) {
        const b = loopBox(loopSegments(loop));
        for (const x of [b.minX, b.maxX])
          for (const y of [b.minY, b.maxY]) for (const z of [f.from, f.to]) corners.push(toGlobal(frame, x, y, z));
      }
    }
    const span = corners.reduce((m, p) => Math.max(m, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)), 0);
    const margin = 1 + span * 0.01;
    this.features = input.map((f, index) => {
      const frame = frameOf(f.frame);
      const loops = f.loops.map((l) => loopSegments(l));
      const heights = corners.map((p) => toLocal(frame, p).z);
      const gLo = Number.isFinite(f.from) ? f.from : Math.min(f.to, ...heights) - margin;
      const gHi = Number.isFinite(f.to) ? f.to : Math.max(f.from, ...heights) + margin;
      return { index, frame, loops, boxes: loops.map(loopBox), lo: f.from, hi: f.to, gLo, gHi, kind: f.kind };
    });
    for (const f of this.features) this.addFeatureFaces(f, input[f.index]!.loops);
  }

  // --- The solid, point by point ---

  private inRegion(f: Feature, x: number, y: number): boolean {
    let count = 0;
    f.loops.forEach((segments, k) => {
      const b = f.boxes[k]!;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return;
      if (pointStrictlyInsidePath({ x, y }, segments)) count++;
    });
    return count % 2 === 1;
  }

  private inRegionClosed(f: Feature, x: number, y: number, tol: number): boolean {
    if (f.loops.some((segments) => segments.some((s) => distanceToSegment(s, { x, y }) <= tol))) return true;
    return this.inRegion(f, x, y);
  }

  /** Whether `p` is inside the solid (meaningless on its boundary). */
  inside(p: Vector3): boolean {
    let material = false;
    for (const f of this.features) {
      if ((f.kind === 'add') === material) continue;
      const q = toLocal(f.frame, p);
      if (q.z > f.lo && q.z < f.hi && this.inRegion(f, q.x, q.y)) material = f.kind === 'add';
    }
    return material;
  }

  // --- Surfaces and feature faces ---

  private planeSurface(normal: Vector3, point: Vector3): number {
    const n = canonical(normalize(normal));
    const d = dot(n, point);
    const found = this.surfaces.findIndex(
      (s) => s.kind === 'plane' && length(subtract(s.n, n)) < PARALLEL && Math.abs(s.d - d) < TOL,
    );
    if (found >= 0) return found;
    const u = perpendicular(n);
    return this.surfaces.push({ kind: 'plane', n, d, o: scale(n, d), u, v: cross(n, u), faces: [] }) - 1;
  }

  private cylinderSurface(axis: Vector3, point: Vector3, r: number): number {
    const a = canonical(normalize(axis));
    const c = subtract(point, scale(a, dot(a, point)));
    const found = this.surfaces.findIndex(
      (s) =>
        s.kind === 'cylinder' &&
        length(subtract(s.a, a)) < PARALLEL &&
        length(subtract(s.c, c)) < TOL &&
        Math.abs(s.r - r) < TOL,
    );
    if (found >= 0) return found;
    const x = perpendicular(a);
    return this.surfaces.push({ kind: 'cylinder', a, c, r, x, y: cross(a, x), faces: [] }) - 1;
  }

  private addFace(face: FeatureFace): void {
    this.surfaces[face.surface]!.faces.push(this.faces.push(face) - 1);
  }

  private addFeatureFaces(f: Feature, loops: readonly ProfileLoop[]): void {
    const { frame } = f;
    for (const z of [f.lo, f.hi]) {
      if (Number.isFinite(z)) {
        this.addFace({
          kind: 'cap',
          feature: f.index,
          surface: this.planeSurface(frame.ez, toGlobal(frame, 0, 0, z)),
          z,
        });
      }
    }
    loops.forEach((loop) => {
      if (loop.kind === 'circle') {
        const { center, radius } = loop;
        this.addFace({
          kind: 'round',
          feature: f.index,
          surface: this.cylinderSurface(frame.ez, toGlobal(frame, center.x, center.y, 0), radius),
          center,
          radius,
          from: 0,
          to: TWO_PI,
        });
        return;
      }
      for (const s of loopSegments(loop)) {
        if (s.kind === 'line') {
          const len = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
          if (len <= TOL) continue;
          const normal = add(
            scale(frame.ex, (s.end.y - s.start.y) / len),
            scale(frame.ey, (s.start.x - s.end.x) / len),
          );
          this.addFace({
            kind: 'wall',
            feature: f.index,
            surface: this.planeSurface(normal, toGlobal(frame, s.start.x, s.start.y, 0)),
            a: s.start,
            b: s.end,
          });
        } else {
          this.addFace({
            kind: 'round',
            feature: f.index,
            surface: this.cylinderSurface(frame.ez, toGlobal(frame, s.center.x, s.center.y, 0), s.radius),
            center: s.center,
            radius: s.radius,
            from: Math.min(s.from, s.to),
            to: Math.max(s.from, s.to),
          });
        }
      }
    });
  }

  /** Whether point `p` (near the face's surface) lies on the face, boundary included. */
  private faceContains(face: FeatureFace, p: Vector3, tol = 1e-6): boolean {
    const f = this.features[face.feature]!;
    const q = toLocal(f.frame, p);
    if (face.kind === 'cap') return Math.abs(q.z - face.z) <= tol && this.inRegionClosed(f, q.x, q.y, tol);
    if (q.z < f.gLo - tol || q.z > f.gHi + tol) return false;
    if (face.kind === 'wall') {
      return distanceToSegment({ kind: 'line', start: face.a, end: face.b }, q) <= tol;
    }
    return (
      distanceToSegment({ kind: 'arc', center: face.center, radius: face.radius, from: face.from, to: face.to }, q) <=
      tol
    );
  }

  // --- Intersections ---

  /** The curves along which feature face `F` crosses plane surface `S`. */
  private planeCurves(s: PlaneSurface, face: FeatureFace): Curve3[] {
    const f = this.features[face.feature]!;
    const fr = f.frame;
    if (face.kind === 'cap' || face.kind === 'wall') {
      const t = this.surfaces[face.surface] as PlaneSurface;
      const along = cross(s.n, t.n);
      if (length(along) < PARALLEL) return [];
      const dir = normalize(along);
      const k = dot(s.n, t.n);
      const point = scale(add(scale(s.n, s.d - t.d * k), scale(t.n, t.d - s.d * k)), 1 / (1 - k * k));
      const local = toLocal(fr, point);
      const ld = { x: dot(dir, fr.ex), y: dot(dir, fr.ey), z: dot(dir, fr.ez) };
      let intervals: [number, number][];
      if (face.kind === 'cap') {
        intervals = clipLineToLoops({ x: local.x, y: local.y }, { x: ld.x, y: ld.y }, f.loops, (x, y) =>
          this.inRegionClosed(f, x, y, 1e-6),
        );
      } else {
        const len = Math.hypot(face.b.x - face.a.x, face.b.y - face.a.y);
        const ux = (face.b.x - face.a.x) / len;
        const uy = (face.b.y - face.a.y) / len;
        const s0 = (local.x - face.a.x) * ux + (local.y - face.a.y) * uy;
        const ds = ld.x * ux + ld.y * uy;
        intervals = clipLineToBox(s0, local.z, ds, ld.z, 0, len, f.gLo, f.gHi);
      }
      return intervals.map(([t0, t1]) => ({
        kind: 'line',
        p0: add(point, scale(dir, t0)),
        p1: add(point, scale(dir, t1)),
      }));
    }
    // A round wall.
    const axisDot = dot(s.n, fr.ez);
    if (Math.abs(Math.abs(axisDot) - 1) < PARALLEL) {
      const z = (s.d - dot(s.n, toGlobal(fr, face.center.x, face.center.y, 0))) / axisDot;
      if (z < f.gLo - TOL || z > f.gHi + TOL) return [];
      const at = (angle: number): Vector3 => {
        const p = arcPoint(face.center, face.radius, angle);
        return toGlobal(fr, p.x, p.y, z);
      };
      return [
        {
          kind: 'arc',
          center: toGlobal(fr, face.center.x, face.center.y, z),
          axis: fr.ez,
          radius: face.radius,
          p0: at(face.from),
          p1: at(face.to),
          sweep: face.to - face.from,
        },
      ];
    }
    if (Math.abs(axisDot) < PARALLEL) {
      const { points, tangent } = this.linesOnRound(face, s.n, s.d);
      return points.map((q) => {
        const line: Curve3 = { kind: 'line', p0: toGlobal(fr, q.x, q.y, f.gLo), p1: toGlobal(fr, q.x, q.y, f.gHi) };
        if (tangent)
          this.tangents.push({ surfaces: [this.surfaces.indexOf(s), face.surface], line, features: [face.feature] });
        return line;
      });
    }
    this.checkPlaneMeetsRound(s, face);
    return [];
  }

  /** Sketch points where the plane n . p = d (parallel to the round wall's axis) meets it. */
  private linesOnRound(
    face: Extract<FeatureFace, { kind: 'round' }>,
    n: Vector3,
    d: number,
  ): { points: Vector2[]; tangent: boolean } {
    const fr = this.features[face.feature]!.frame;
    const nx = dot(n, fr.ex);
    const ny = dot(n, fr.ey);
    const nl = Math.hypot(nx, ny);
    const [ux, uy] = [nx / nl, ny / nl];
    const dl = (d - dot(n, fr.o)) / nl;
    const delta = ux * face.center.x + uy * face.center.y - dl;
    if (Math.abs(delta) > face.radius + TOL) return { points: [], tangent: false };
    const foot = { x: face.center.x - delta * ux, y: face.center.y - delta * uy };
    const h = Math.sqrt(Math.max(0, face.radius * face.radius - delta * delta));
    const points =
      h < TOL
        ? [foot]
        : [
            { x: foot.x - h * uy, y: foot.y + h * ux },
            { x: foot.x + h * uy, y: foot.y - h * ux },
          ];
    return {
      points: points.filter((p) =>
        angleInRange(Math.atan2(p.y - face.center.y, p.x - face.center.x), face.from, face.to, TOL / face.radius),
      ),
      tangent: h < TOL,
    };
  }

  /** Throws if a plane at an angle to a round wall's axis actually meets it (an ellipse). */
  private checkPlaneMeetsRound(s: PlaneSurface, round: Extract<FeatureFace, { kind: 'round' }>): void {
    const f = this.features[round.feature]!;
    const fr = f.frame;
    const axisDot = dot(s.n, fr.ez);
    const steps = 720;
    for (let k = 0; k <= steps; k++) {
      const angle = round.from + ((round.to - round.from) * k) / steps;
      const q = arcPoint(round.center, round.radius, angle);
      const z = (s.d - dot(s.n, toGlobal(fr, q.x, q.y, 0))) / axisDot;
      if (z < f.gLo || z > f.gHi) continue;
      const p = toGlobal(fr, q.x, q.y, z);
      if (s.faces.some((g) => this.faceContains(this.faces[g]!, p))) throw this.curvedIntersection(round, s.faces);
    }
  }

  private curvedIntersection(round: FeatureFace, others: readonly number[]): RangeError {
    const features = new Set([round.feature, ...others.map((g) => this.faces[g]!.feature)]);
    return new RangeError(
      `features ${[...features].sort((a, b) => a - b).join(' and ')} meet along a curve that is neither a line ` +
        'nor a circle (a round wall crossed at an angle by a flat face or by another round wall), which ' +
        "this library can't write without a geometry kernel",
    );
  }

  /** Where feature face `F` crosses cylinder surface `S`: angles of lines along it, heights of
   * circles around it (as breaks for its grid). */
  // eslint-disable-next-line complexity, max-lines-per-function -- refactoring backlog: split into smaller functions
  private cylinderBreaks(s: CylinderSurface, face: FeatureFace, thetas: number[], heights: number[]): void {
    const f = this.features[face.feature]!;
    const fr = f.frame;
    const height = (p: Vector3): number => dot(subtract(p, s.c), s.a);
    const angle = (p: Vector3): number => {
      const r = subtract(p, s.c);
      return Math.atan2(dot(r, s.y), dot(r, s.x));
    };
    const along = (p: Vector3, dir: Vector3, intervals: [number, number][], theta: number): void => {
      if (intervals.length === 0) return;
      thetas.push(theta);
      for (const [t0, t1] of intervals) heights.push(height(add(p, scale(dir, t0))), height(add(p, scale(dir, t1))));
    };
    if (face.kind === 'round') {
      const axisCross = length(cross(s.a, fr.ez));
      if (axisCross < PARALLEL) {
        // Parallel cylinders: lines where their sections meet.
        const rel = subtract(toGlobal(fr, face.center.x, face.center.y, 0), s.c);
        const c2 = { x: dot(rel, s.x), y: dot(rel, s.y) };
        const dist = Math.hypot(c2.x, c2.y);
        const tangent = Math.abs(dist - s.r - face.radius) < TOL || Math.abs(dist - Math.abs(s.r - face.radius)) < TOL;
        for (const q of circleCircle({ x: 0, y: 0 }, s.r, c2, face.radius)) {
          const p = add(s.c, add(scale(s.x, q.x), scale(s.y, q.y)));
          const l = toLocal(fr, p);
          if (
            !angleInRange(Math.atan2(l.y - face.center.y, l.x - face.center.x), face.from, face.to, TOL / face.radius)
          )
            continue;
          along(toGlobal(fr, l.x, l.y, 0), fr.ez, [[f.gLo, f.gHi]], angle(p));
          if (tangent) {
            this.tangents.push({
              surfaces: [this.surfaces.indexOf(s), face.surface],
              line: { kind: 'line', p0: toGlobal(fr, l.x, l.y, f.gLo), p1: toGlobal(fr, l.x, l.y, f.gHi) },
              features: [face.feature],
            });
          }
        }
        return;
      }
      this.checkRoundsMeet(s, face);
      return;
    }
    const t = this.surfaces[face.surface] as PlaneSurface;
    const axisDot = dot(t.n, s.a);
    // The face's own 2D frame: sketch coordinates for a cap, (along the wall, height) for a wall.
    const region = this.faceRegion(face);
    if (Math.abs(Math.abs(axisDot) - 1) < PARALLEL) {
      // A circle around the cylinder, where the face's plane crosses it.
      const center = add(s.c, scale(s.a, (t.d - dot(t.n, s.c)) / axisDot));
      const c2 = region.project(center);
      const arcs = clipCircleToLoops(c2, s.r, region.loops, region.contains);
      if (arcs.length === 0) return;
      heights.push(height(center));
      for (const [a0, a1] of arcs) {
        if (a1 - a0 >= TWO_PI - 1e-12) continue;
        for (const a of [a0, a1]) thetas.push(angle(region.lift(arcPoint(c2, s.r, a))));
      }
      return;
    }
    if (Math.abs(axisDot) < PARALLEL) {
      // Lines along the cylinder, where the face's plane cuts it.
      const delta = dot(t.n, s.c) - t.d;
      if (Math.abs(delta) > s.r + TOL) return;
      const A = dot(s.x, t.n);
      const B = dot(s.y, t.n);
      const phi = Math.atan2(B, A);
      const ratio = Math.max(-1, Math.min(1, -delta / s.r));
      const spread = Math.acos(ratio);
      // Tangent (one line) when the plane is a radius away from the axis.
      const thetaList = Math.abs(Math.abs(delta) - s.r) < TOL ? [phi + spread] : [phi + spread, phi - spread];
      for (const theta of thetaList) {
        const p = add(s.c, scale(add(scale(s.x, Math.cos(theta)), scale(s.y, Math.sin(theta))), s.r));
        const p2 = region.project(p);
        const d2 = region.projectDirection(s.a);
        const intervals =
          face.kind === 'cap'
            ? clipLineToLoops(p2, d2, region.loops, region.contains)
            : clipLineToBox(p2.x, p2.y, d2.x, d2.y, region.box.minX, region.box.maxX, region.box.minY, region.box.maxY);
        along(p, s.a, intervals, theta);
      }
      return;
    }
    // At an angle: an ellipse if they meet at all.
    for (const g of s.faces) {
      const round = this.faces[g]!;
      if (round.kind !== 'round') continue;
      const plane = this.surfaces[face.surface] as PlaneSurface;
      const rf = this.features[round.feature]!;
      const steps = 720;
      for (let k = 0; k <= steps; k++) {
        const a = round.from + ((round.to - round.from) * k) / steps;
        const q = arcPoint(round.center, round.radius, a);
        const z = (plane.d - dot(plane.n, toGlobal(rf.frame, q.x, q.y, 0))) / dot(plane.n, rf.frame.ez);
        if (z < rf.gLo || z > rf.gHi) continue;
        if (this.faceContains(face, toGlobal(rf.frame, q.x, q.y, z)))
          throw this.curvedIntersection(round, [this.faces.indexOf(face)]);
      }
    }
  }

  /** A flat feature face's own 2D frame and region (a cap: the sketch; a wall: along x height). */
  private faceRegion(face: Extract<FeatureFace, { kind: 'cap' | 'wall' }>): {
    project: (p: Vector3) => Vector2;
    projectDirection: (d: Vector3) => Vector2;
    lift: (q: Vector2) => Vector3;
    loops: readonly (readonly PathSegment[])[];
    contains: (x: number, y: number) => boolean;
    box: { minX: number; minY: number; maxX: number; maxY: number };
  } {
    const f = this.features[face.feature]!;
    const fr = f.frame;
    if (face.kind === 'cap') {
      return {
        project: (p) => {
          const l = toLocal(fr, p);
          return { x: l.x, y: l.y };
        },
        projectDirection: (d) => ({ x: dot(d, fr.ex), y: dot(d, fr.ey) }),
        lift: (q) => toGlobal(fr, q.x, q.y, face.z),
        loops: f.loops,
        contains: (x, y) => this.inRegionClosed(f, x, y, 1e-6),
        box: f.boxes.reduce((b, c) => ({
          minX: Math.min(b.minX, c.minX),
          minY: Math.min(b.minY, c.minY),
          maxX: Math.max(b.maxX, c.maxX),
          maxY: Math.max(b.maxY, c.maxY),
        })),
      };
    }
    const len = Math.hypot(face.b.x - face.a.x, face.b.y - face.a.y);
    const ux = (face.b.x - face.a.x) / len;
    const uy = (face.b.y - face.a.y) / len;
    const box = { minX: 0, minY: f.gLo, maxX: len, maxY: f.gHi };
    const rect: PathSegment[] = [
      { kind: 'line', start: { x: 0, y: f.gLo }, end: { x: len, y: f.gLo } },
      { kind: 'line', start: { x: len, y: f.gLo }, end: { x: len, y: f.gHi } },
      { kind: 'line', start: { x: len, y: f.gHi }, end: { x: 0, y: f.gHi } },
      { kind: 'line', start: { x: 0, y: f.gHi }, end: { x: 0, y: f.gLo } },
    ];
    const slack = 1e-6;
    return {
      project: (p) => {
        const l = toLocal(fr, p);
        return { x: (l.x - face.a.x) * ux + (l.y - face.a.y) * uy, y: l.z };
      },
      projectDirection: (d) => ({ x: dot(d, fr.ex) * ux + dot(d, fr.ey) * uy, y: dot(d, fr.ez) }),
      lift: (q) => toGlobal(fr, face.a.x + q.x * ux, face.a.y + q.x * uy, q.y),
      loops: [rect],
      contains: (x, y) => x >= -slack && x <= len + slack && y >= f.gLo - slack && y <= f.gHi + slack,
      box,
    };
  }

  /** Throws if two round walls on non-parallel axes actually meet. */
  private checkRoundsMeet(s: CylinderSurface, other: Extract<FeatureFace, { kind: 'round' }>): void {
    const t = this.surfaces[other.surface] as CylinderSurface;
    for (const g of s.faces) {
      const own = this.faces[g]!;
      if (own.kind !== 'round') continue;
      const f = this.features[own.feature]!;
      const steps = 720;
      for (let k = 0; k <= steps; k++) {
        const a = own.from + ((own.to - own.from) * k) / steps;
        const q = arcPoint(own.center, own.radius, a);
        const base = toGlobal(f.frame, q.x, q.y, 0);
        // Points base + z ez on cylinder t: |w - (w.a)a|^2 = r^2 with w = base + z ez - c.
        const w0 = subtract(base, t.c);
        const p0 = subtract(w0, scale(t.a, dot(w0, t.a)));
        const e = subtract(f.frame.ez, scale(t.a, dot(f.frame.ez, t.a)));
        const A = dot(e, e);
        const B = 2 * dot(p0, e);
        const C = dot(p0, p0) - t.r * t.r;
        const disc = B * B - 4 * A * C;
        if (A < 1e-12 || disc < 0) continue;
        for (const z of [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)]) {
          if (z < f.gLo || z > f.gHi) continue;
          if (this.faceContains(other, add(base, scale(f.frame.ez, z))))
            throw this.curvedIntersection(own, [this.faces.indexOf(other)]);
        }
      }
    }
  }

  // --- Faces of the result ---

  /** Which side of a surface (normal n) has material at `p`, a point `depth` away from anything
   * else crossing the surface: 1 behind (outward normal n), -1 in front, 0 neither or both. The
   * offset off the surface stays well under how far a surface tangent to this one can be at that
   * distance (d^2 / 2r, for radii up to 50), and over the 1e-7 the region tests treat as on a
   * loop. */
  private probe(p: Vector3, n: Vector3, depth: number): -1 | 0 | 1 {
    const off = Math.max(2e-7, Math.min(PROBE, (depth * depth) / 100));
    const above = this.inside(add(p, scale(n, off)));
    const below = this.inside(subtract(p, scale(n, off)));
    return above === below ? 0 : below ? 1 : -1;
  }

  // eslint-disable-next-line max-lines-per-function -- refactoring backlog: split into smaller functions
  private planeFaces(si: number): ResultFace[] {
    const s = this.surfaces[si] as PlaneSurface;
    const curves: PathSegment[] = [];
    const to2 = (p: Vector3): Vector2 => {
      const r = subtract(p, s.o);
      return { x: dot(r, s.u), y: dot(r, s.v) };
    };
    const to3 = (q: Vector2): Vector3 => add(s.o, add(scale(s.u, q.x), scale(s.v, q.y)));
    this.faces.forEach((face) => {
      if (face.surface === si) return;
      for (const c of this.planeCurves(s, face)) {
        if (c.kind === 'line') {
          curves.push({ kind: 'line', start: to2(c.p0), end: to2(c.p1) });
          continue;
        }
        const center = to2(c.center);
        const sign = dot(c.axis, s.n) > 0 ? 1 : -1;
        const a0 = Math.atan2(to2(c.p0).y - center.y, to2(c.p0).x - center.x);
        curves.push({ kind: 'arc', center, radius: c.radius, from: a0, to: a0 + sign * c.sweep });
      }
    });
    const { vertices, edges } = buildArrangement(curves);

    // Which side of each edge the material is on, seen along the plane's normal. Each side is
    // probed well inside its piece — from the edge's midpoint, half way to the nearest other edge
    // — not right next to the edge: next to a line where a cylinder touches the plane (a slot's
    // straight side) the cylinder is only ~d^2/2r off the plane, so a probe there misreads.
    const boxes = edges.map((e) => segmentBox(e.segment));
    const boundary: { edge: DirectedEdge; left: -1 | 0 | 1; right: -1 | 0 | 1 }[] = [];
    edges.forEach((edge, i) => {
      const { point, tangent } = segmentMidpoint(edge.segment);
      let nearest = 1;
      edges.forEach((other, k) => {
        if (k === i) return;
        const b = boxes[k]!;
        const dx = Math.max(b.minX - point.x, 0, point.x - b.maxX);
        const dy = Math.max(b.minY - point.y, 0, point.y - b.maxY);
        if (Math.hypot(dx, dy) >= nearest) return;
        nearest = Math.min(nearest, distanceToSegment(other.segment, point));
      });
      const depth = Math.min(nearest / 2, segmentLength(edge.segment));
      const left = { x: -tangent.y, y: tangent.x };
      const sideL = this.probe(to3({ x: point.x + depth * left.x, y: point.y + depth * left.y }), s.n, depth);
      const sideR = this.probe(to3({ x: point.x - depth * left.x, y: point.y - depth * left.y }), s.n, depth);
      if (sideL === sideR) return;
      if (sideL !== 0 && sideR !== 0) throw this.nonManifold();
      boundary.push({ edge, left: sideL, right: sideR });
    });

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
      const toCurve = (e: DirectedEdge): Curve3 => {
        const seg = e.segment;
        if (seg.kind === 'line') return { kind: 'line', p0: to3(seg.start), p1: to3(seg.end) };
        return {
          kind: 'arc',
          center: to3(seg.center),
          axis: seg.to > seg.from ? s.n : scale(s.n, -1),
          radius: seg.radius,
          p0: to3(segmentStart(seg)),
          p1: to3(segmentEnd(seg)),
          sweep: Math.abs(seg.to - seg.from),
        };
      };
      for (const o of outers) {
        const wires = [o, ...holes.get(o)!];
        const area = wires.reduce((sum, w) => sum + cycleArea(cycles[w]!), 0);
        result.push({
          surface: { kind: 'plane', origin: s.o, normal: scale(s.n, side), xDir: s.u },
          wires: wires.map((w) => cycles[w]!.map(toCurve)),
          volume: (s.d * area) / 3,
        });
      }
    }
    return result;
  }

  // eslint-disable-next-line complexity, max-lines-per-function -- refactoring backlog: split into smaller functions
  private cylinderFaces(si: number): ResultFace[] {
    const s = this.surfaces[si] as CylinderSurface;
    const thetas: number[] = [];
    const heights: number[] = [];
    let vMin = Infinity;
    let vMax = -Infinity;
    const angleOf = (p: Vector3): number => {
      const r = subtract(p, s.c);
      return Math.atan2(dot(r, s.y), dot(r, s.x));
    };
    for (const g of s.faces) {
      const face = this.faces[g]! as Extract<FeatureFace, { kind: 'round' }>;
      const f = this.features[face.feature]!;
      for (const z of [f.gLo, f.gHi]) {
        const v = dot(subtract(toGlobal(f.frame, face.center.x, face.center.y, z), s.c), s.a);
        heights.push(v);
        vMin = Math.min(vMin, v);
        vMax = Math.max(vMax, v);
      }
      if (face.to - face.from < TWO_PI - 1e-12) {
        for (const a of [face.from, face.to]) {
          const q = arcPoint(face.center, face.radius, a);
          thetas.push(angleOf(toGlobal(f.frame, q.x, q.y, 0)));
        }
      }
    }
    this.faces.forEach((face, g) => {
      if (face.surface !== si) this.cylinderBreaks(s, this.faces[g]!, thetas, heights);
    });
    const angTol = TOL / s.r;
    const cols = uniqueSorted(
      thetas.map((t) => ((t % TWO_PI) + TWO_PI) % TWO_PI),
      angTol,
      TWO_PI,
    );
    if (cols.length === 0) cols.push(0);
    const rows = uniqueSorted(
      heights.filter((v) => v >= vMin - TOL && v <= vMax + TOL),
      TOL,
    );
    const C = cols.length;
    const R = rows.length - 1;
    const colStart = (k: number): number => cols[k]!;
    const colEnd = (k: number): number => (k + 1 < C ? cols[k + 1]! : cols[0]! + TWO_PI);
    const radial = (theta: number): Vector3 => add(scale(s.x, Math.cos(theta)), scale(s.y, Math.sin(theta)));
    const at = (theta: number, v: number): Vector3 => add(s.c, add(scale(s.a, v), scale(radial(theta), s.r)));

    // State of each cell: +1 material inside the cylinder (faces away from the axis), -1 outside.
    const state: (-1 | 0 | 1)[][] = [];
    for (let k = 0; k < C; k++) {
      const column: (-1 | 0 | 1)[] = [];
      const theta = (colStart(k) + colEnd(k)) / 2;
      for (let j = 0; j < R; j++) {
        const p = at(theta, (rows[j]! + rows[j + 1]!) / 2);
        const depth = Math.min((s.r * (colEnd(k) - colStart(k))) / 2, (rows[j + 1]! - rows[j]!) / 2);
        // Material inside the cylinder is "behind" its outward radial normal.
        column.push(this.probe(p, radial(theta), depth));
      }
      state.push(column);
    }

    const result: ResultFace[] = [];
    const seen = state.map((col) => col.map(() => false));
    for (let k0 = 0; k0 < C; k0++) {
      for (let j0 = 0; j0 < R; j0++) {
        const side = state[k0]![j0]!;
        if (side === 0 || seen[k0]![j0]) continue;
        // The component: same-side cells joined across shared sides (all the way round).
        const cells = new Set<string>();
        const stack: [number, number][] = [[k0, j0]];
        seen[k0]![j0] = true;
        while (stack.length > 0) {
          const [k, j] = stack.pop()!;
          cells.add(`${k},${j}`);
          for (const [nk, nj] of [
            [(k + 1) % C, j],
            [(k - 1 + C) % C, j],
            [k, j + 1],
            [k, j - 1],
          ] as const) {
            if (nj < 0 || nj >= R || seen[nk]![nj] || state[nk]![nj] !== side) continue;
            seen[nk]![nj] = true;
            stack.push([nk, nj]);
          }
        }
        const has = (k: number, j: number): boolean => cells.has(`${((k % C) + C) % C},${j}`);
        // Unroll it into a strip of angle A in [0, 2pi] from angle theta0: from a column boundary
        // it doesn't cross; or, when it wraps all the way round, from a seam through the middle
        // of a column whose cells form one run of rows (so the seam is one edge).
        const unrolled: { k: number; t0: number; t1: number }[] = [];
        const crossed = (b: number): boolean => {
          for (let j = 0; j < R; j++) if (has(b - 1, j) && has(b, j)) return true;
          return false;
        };
        for (let b = 0; b < C && unrolled.length === 0; b++) {
          if (C > 1 && !crossed(b)) {
            for (let U = 0; U < C; U++)
              unrolled.push({ k: (b + U) % C, t0: colStart((b + U) % C), t1: colEnd((b + U) % C) });
          }
        }
        if (unrolled.length === 0) {
          for (let k = 0; k < C && unrolled.length === 0; k++) {
            const run: number[] = [];
            for (let j = 0; j < R; j++) if (has(k, j)) run.push(j);
            if (run.length === 0 || run.at(-1)! - run[0]! !== run.length - 1) continue;
            const mid = (colStart(k) + colEnd(k)) / 2;
            unrolled.push({ k, t0: mid, t1: colEnd(k) });
            for (let U = 1; U < C; U++)
              unrolled.push({ k: (k + U) % C, t0: colStart((k + U) % C), t1: colEnd((k + U) % C) });
            unrolled.push({ k, t0: colStart(k), t1: mid });
          }
          if (unrolled.length === 0) {
            throw new RangeError(
              'a round face would wrap round its axis with openings in every column; ' +
                "this library can't write that face",
            );
          }
        }
        const NU = unrolled.length;
        const theta0 = unrolled[0]!.t0;
        const startAs = [0];
        for (const col of unrolled) startAs.push(startAs.at(-1)! + (col.t1 - col.t0));
        startAs[NU] = TWO_PI;
        // Face parameter u = A on a face looking away from the axis, 2pi - A on one looking at it
        // (an indirect cylinder).
        const uOf = (A: number): number => (side > 0 ? A : TWO_PI - A);
        const thetaOf = (u: number): number => theta0 + (side > 0 ? u : TWO_PI - u);
        const pool = new Map<string, number>();
        const vertices: Vector2[] = [];
        const vertex = (U: number, j: number): number => {
          const key = `${U},${j}`;
          let id = pool.get(key);
          if (id === undefined) {
            id = vertices.push({ x: uOf(startAs[U]!), y: rows[j]! }) - 1;
            pool.set(key, id);
          }
          return id;
        };
        const directed: DirectedEdge[] = [];
        const line = (a: number, b: number): DirectedEdge => ({
          start: a,
          end: b,
          segment: { kind: 'line', start: vertices[a]!, end: vertices[b]! },
        });
        const inUnrolled = (U: number, j: number): boolean =>
          U >= 0 && U < NU && j >= 0 && j < R && has(unrolled[U]!.k, j);
        let volume = 0;
        for (let U = 0; U < NU; U++) {
          for (let j = 0; j < R; j++) {
            if (!inUnrolled(U, j)) continue;
            // Corners in (u, v): low/high u are columns U / U + 1 (swapped on an indirect face).
            const [uLo, uHi] = side > 0 ? [U, U + 1] : [U + 1, U];
            const [nLo, nHi] = side > 0 ? [U - 1, U + 1] : [U + 1, U - 1];
            if (!inUnrolled(U, j - 1)) directed.push(line(vertex(uLo, j), vertex(uHi, j)));
            if (!inUnrolled(nHi, j)) directed.push(line(vertex(uHi, j), vertex(uHi, j + 1)));
            if (!inUnrolled(U, j + 1)) directed.push(line(vertex(uHi, j + 1), vertex(uLo, j + 1)));
            if (!inUnrolled(nLo, j)) directed.push(line(vertex(uLo, j + 1), vertex(uLo, j)));
            const { t0, t1 } = unrolled[U]!;
            const dv = rows[j + 1]! - rows[j]!;
            const e = subtract(scale(s.x, Math.sin(t1) - Math.sin(t0)), scale(s.y, Math.cos(t1) - Math.cos(t0)));
            volume += (side * s.r * dv * (s.r * (t1 - t0) + dot(s.c, e))) / 3;
          }
        }
        const cycles = traceCycles(vertices, directed, 'cw');
        const outers = cycles.filter((c) => cycleArea(c) > 0);
        if (outers.length !== 1) throw new Error('Internal error: a round face with several outer boundaries');
        const toCurve = (e: DirectedEdge): Curve3 => {
          const seg = e.segment as Extract<PathSegment, { kind: 'line' }>;
          if (Math.abs(seg.start.y - seg.end.y) < 1e-15) {
            const v = seg.start.y;
            const th0 = thetaOf(seg.start.x);
            const th1 = thetaOf(seg.end.x);
            return {
              kind: 'arc',
              center: add(s.c, scale(s.a, v)),
              axis: th1 > th0 ? s.a : scale(s.a, -1),
              radius: s.r,
              p0: at(th0, v),
              p1: at(th1, v),
              sweep: Math.abs(th1 - th0),
            };
          }
          const th = thetaOf(seg.start.x);
          return { kind: 'line', p0: at(th, seg.start.y), p1: at(th, seg.end.y) };
        };
        result.push({
          surface: {
            kind: 'cylinder',
            origin: s.c,
            axis: s.a,
            xDir: radial(theta0),
            radius: s.r,
            normalTowardAxis: side < 0,
          },
          wires: [outers[0]!, ...cycles.filter((c) => cycleArea(c) <= 0)].map((c) => mergeStraight(c).map(toCurve)),
          volume,
        });
      }
    }
    return result;
  }

  private nonManifold(): RangeError {
    return new RangeError(
      'two parts of the solid would touch only along an edge (or material would meet empty space ' +
        "at a single line), which a valid solid can't have",
    );
  }

  build(): FeatureSolid {
    const faces: ResultFace[] = [];
    this.surfaces.forEach((s, i) => faces.push(...(s.kind === 'plane' ? this.planeFaces(i) : this.cylinderFaces(i))));
    if (faces.length === 0) throw new RangeError('nothing would be left of the solid');
    this.checkTangents();
    return assemble(faces);
  }

  /**
   * Throws where a round wall grazes another surface along a line in the middle of the solid's
   * boundary on either of them, instead of along an edge where faces end (a slot's straight side
   * running into its round end is fine). E.g. a round pocket tangent to the outline, or two round
   * pockets touching: the material between is zero thick along the line, and the faces would touch
   * there without sharing an edge — not a valid solid.
   */
  private checkTangents(): void {
    const reach = 1e-2;
    for (const { surfaces, line, features } of this.tangents) {
      const dir = normalize(subtract(line.p1, line.p0));
      for (let k = 0; k < 9; k++) {
        const p = add(line.p0, scale(subtract(line.p1, line.p0), (k + 0.5) / 9));
        const sides = surfaces.map((si): [number, number] => {
          const s = this.surfaces[si]!;
          if (s.kind === 'plane') {
            const w = normalize(cross(s.n, dir));
            return [
              this.probe(add(p, scale(w, reach)), s.n, reach),
              this.probe(subtract(p, scale(w, reach)), s.n, reach),
            ];
          }
          const rel = subtract(p, s.c);
          const v = dot(rel, s.a);
          const rho = normalize(subtract(rel, scale(s.a, v)));
          const tau = cross(s.a, rho);
          const turn = reach / s.r;
          const side = (sign: number): number => {
            const radial = add(scale(rho, Math.cos(turn)), scale(tau, sign * Math.sin(turn)));
            return this.probe(add(s.c, add(scale(s.a, v), scale(radial, s.r))), radial, reach);
          };
          return [side(1), side(-1)];
        });
        // Bad when the boundary lies on both surfaces here and runs on across the line on one.
        const onBoundary = sides.every(([l, r]) => l !== 0 || r !== 0);
        const runsOn = sides.some(([l, r]) => l === r && l !== 0);
        if (onBoundary && runsOn) {
          const others = this.surfaces[surfaces[0]]!.faces.map((g) => this.faces[g]!.feature);
          const all = [...new Set([...features, ...others])].sort((x, y) => x - y);
          throw new RangeError(
            `a round wall would touch another face tangentially (features ${all.join(', ')}), leaving ` +
              'material of zero thickness along a line; move them apart or let them overlap',
          );
        }
      }
    }
  }
}

/** Joins consecutive straight grid edges of a cycle that run the same way (fewer vertices to
 * match up later; arcs at one height are joined the same way since they're lines in (u, v)). */
function mergeStraight(cycle: readonly DirectedEdge[]): DirectedEdge[] {
  const out: DirectedEdge[] = [];
  const dir = (e: DirectedEdge): [number, number] => {
    const s = e.segment as Extract<PathSegment, { kind: 'line' }>;
    return [Math.sign(Math.round((s.end.x - s.start.x) * 1e12)), Math.sign(Math.round((s.end.y - s.start.y) * 1e12))];
  };
  for (const e of cycle) {
    const last = out.at(-1);
    if (last && dir(last)[0] === dir(e)[0] && dir(last)[1] === dir(e)[1]) {
      const a = last.segment as Extract<PathSegment, { kind: 'line' }>;
      const b = e.segment as Extract<PathSegment, { kind: 'line' }>;
      out[out.length - 1] = { start: last.start, end: e.end, segment: { kind: 'line', start: a.start, end: b.end } };
    } else out.push(e);
  }
  // The first and last may join too.
  if (out.length > 1) {
    const first = out[0]!;
    const last = out.at(-1)!;
    if (dir(first)[0] === dir(last)[0] && dir(first)[1] === dir(last)[1]) {
      const a = last.segment as Extract<PathSegment, { kind: 'line' }>;
      const b = first.segment as Extract<PathSegment, { kind: 'line' }>;
      out[0] = { start: last.start, end: first.end, segment: { kind: 'line', start: a.start, end: b.end } };
      out.pop();
    }
  }
  return out;
}

function uniqueSorted(values: readonly number[], tol: number, period?: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) if (out.length === 0 || v - out.at(-1)! > tol) out.push(v);
  if (period !== undefined && out.length > 1 && out[0]! + period - out.at(-1)! <= tol) out.pop();
  return out;
}

function loopBox(segments: readonly PathSegment[]): { minX: number; minY: number; maxX: number; maxY: number } {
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

function segmentBox(s: PathSegment): { minX: number; minY: number; maxX: number; maxY: number } {
  return loopBox([s]);
}

function angleInRange(angle: number, from: number, to: number, slack: number): boolean {
  if (to - from >= TWO_PI - 1e-12) return true;
  let a = angle;
  while (a < from - slack) a += TWO_PI;
  while (a > from + TWO_PI - slack) a -= TWO_PI;
  return a <= to + slack;
}

function distanceToSegment(s: PathSegment, p: Vector2): number {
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

function circleCircle(c1: Vector2, r1: number, c2: Vector2, r2: number): Vector2[] {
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

/** The parameter intervals of the line p + t d (|d| = 1) inside the rectangle
 * [x0, x1] x [y0, y1] (Liang-Barsky). */
function clipLineToBox(
  px: number,
  py: number,
  dx: number,
  dy: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): [number, number][] {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [p, d, a, b] of [
    [px, dx, x0, x1],
    [py, dy, y0, y1],
  ] as const) {
    if (Math.abs(d) < 1e-12) {
      if (p < a - TOL || p > b + TOL) return [];
      continue;
    }
    const t0 = (a - p) / d;
    const t1 = (b - p) / d;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
  }
  return hi - lo > TOL ? [[lo, hi]] : [];
}

/** The parameter intervals of the line p + t d (|d| = 1) in a closed region bounded by `loops`. */
function clipLineToLoops(
  p: Vector2,
  d: Vector2,
  loops: readonly (readonly PathSegment[])[],
  contains: (x: number, y: number) => boolean,
): [number, number][] {
  const box = loops.map(loopBox).reduce((b, c) => ({
    minX: Math.min(b.minX, c.minX),
    minY: Math.min(b.minY, c.minY),
    maxX: Math.max(b.maxX, c.maxX),
    maxY: Math.max(b.maxY, c.maxY),
  }));
  const range = clipLineToBox(p.x, p.y, d.x, d.y, box.minX - 1, box.maxX + 1, box.minY - 1, box.maxY + 1);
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
function clipCircleToLoops(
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

// --- Sharing edges between faces, and writing the BRep ---

interface Edge3 {
  kind: 'line' | 'arc';
  start: number;
  end: number;
  /** Arcs: centre, unit axis (counter-clockwise from start to end about it), radius, sweep. */
  center?: Vector3;
  axis?: Vector3;
  radius?: number;
  sweep?: number;
}

/** Turns per-face wires of curves into a shared-edge shell and writes it. */
// eslint-disable-next-line max-lines-per-function -- refactoring backlog: split into smaller functions
function assemble(faces: readonly ResultFace[]): FeatureSolid {
  // Vertices.
  const points: Vector3[] = [];
  const vertexOf = (p: Vector3): number => {
    const found = points.findIndex((q) => length(subtract(p, q)) <= TOL * 10);
    return found >= 0 ? found : points.push(p) - 1;
  };
  for (const face of faces) for (const wire of face.wires) for (const c of wire) [c.p0, c.p1].forEach(vertexOf);

  // Split every curve at the vertices lying inside it, so both faces along an edge agree.
  const arcAngle = (c: Extract<Curve3, { kind: 'arc' }>, p: Vector3): number => {
    const e1 = normalize(subtract(c.p0, c.center));
    const e2 = cross(c.axis, e1);
    const r = subtract(p, c.center);
    let a = Math.atan2(dot(r, e2), dot(r, e1));
    if (a < 0) a += TWO_PI;
    return a;
  };
  const split = (c: Curve3): Curve3[] => {
    const inner: { t: number; p: Vector3 }[] = [];
    for (const p of points) {
      if (c.kind === 'line') {
        const d = subtract(c.p1, c.p0);
        const len = length(d);
        const t = dot(subtract(p, c.p0), d) / len;
        if (t <= TOL * 10 || t >= len - TOL * 10) continue;
        if (length(subtract(p, add(c.p0, scale(d, t / len)))) > TOL * 10) continue;
        inner.push({ t, p });
      } else {
        const r = subtract(p, c.center);
        if (Math.abs(dot(r, c.axis)) > TOL * 10 || Math.abs(length(r) - c.radius) > TOL * 10) continue;
        const a = arcAngle(c, p);
        if (a * c.radius <= TOL * 10 || a * c.radius >= c.sweep * c.radius - TOL * 10) continue;
        inner.push({ t: a, p });
      }
    }
    if (inner.length === 0) return [c];
    inner.sort((a, b) => a.t - b.t);
    const out: Curve3[] = [];
    let prev = c.p0;
    let prevT = 0;
    for (const { t, p } of [...inner, { t: c.kind === 'arc' ? c.sweep : length(subtract(c.p1, c.p0)), p: c.p1 }]) {
      out.push(c.kind === 'line' ? { kind: 'line', p0: prev, p1: p } : { ...c, p0: prev, p1: p, sweep: t - prevT });
      prev = p;
      prevT = t;
    }
    return out;
  };

  // Edges, matched between faces.
  const edges: Edge3[] = [];
  const byPair = new Map<string, number[]>();
  const midpoint = (e: Edge3): Vector3 => {
    if (e.kind === 'line') return scale(add(points[e.start]!, points[e.end]!), 0.5);
    const e1 = normalize(subtract(points[e.start]!, e.center!));
    const e2 = cross(e.axis!, e1);
    const h = e.sweep! / 2;
    return add(e.center!, scale(add(scale(e1, Math.cos(h)), scale(e2, Math.sin(h))), e.radius!));
  };
  const useOf = (c: Curve3): SolidEdgeUse => {
    const start = vertexOf(c.p0);
    const end = vertexOf(c.p1);
    const candidate: Edge3 =
      c.kind === 'line'
        ? { kind: 'line', start, end }
        : { kind: 'arc', start, end, center: c.center, axis: normalize(c.axis), radius: c.radius, sweep: c.sweep };
    if (candidate.kind === 'line' && start === end) throw new Error('Internal error: zero-length edge');
    const key = `${Math.min(start, end)},${Math.max(start, end)},${c.kind}`;
    const mid = midpoint(candidate);
    for (const i of byPair.get(key) ?? []) {
      const e = edges[i]!;
      if (length(subtract(midpoint(e), mid)) > TOL * 100) continue;
      if (e.kind === 'arc' && start === end && dot(e.axis!, candidate.axis!) < 0) return { edge: i, forward: false };
      return { edge: i, forward: e.start === start };
    }
    const index = edges.push(candidate) - 1;
    byPair.set(key, [...(byPair.get(key) ?? []), index]);
    return { edge: index, forward: true };
  };
  const wires: SolidEdgeUse[][][] = faces.map((face) => face.wires.map((wire) => wire.flatMap(split).map(useOf)));

  // Each edge must border exactly two faces, once each way.
  const usage = edges.map(() => [] as { face: number; forward: boolean }[]);
  wires.forEach((ws, f) => ws.forEach((w) => w.forEach((u) => usage[u.edge]!.push({ face: f, forward: u.forward }))));
  usage.forEach((list) => {
    if (list.length !== 2 || list[0]!.forward === list[1]!.forward) {
      throw new RangeError(
        'two parts of the solid would touch only along an edge or at a line where several faces ' +
          "meet, which a valid solid can't have",
      );
    }
  });

  mergeEdges(points, edges, wires);

  // One connected shell, enclosing material.
  const live = new Set(wires.flatMap((ws) => ws.flatMap((w) => w.map((u) => u.edge))));
  const faceOfEdge = new Map<number, number[]>();
  wires.forEach((ws, f) =>
    ws.forEach((w) => w.forEach((u) => faceOfEdge.set(u.edge, [...(faceOfEdge.get(u.edge) ?? []), f]))),
  );
  const component = faces.map(() => -1);
  let components = 0;
  for (let f0 = 0; f0 < faces.length; f0++) {
    if (component[f0]! >= 0) continue;
    const stack = [f0];
    component[f0] = components;
    while (stack.length > 0) {
      const f = stack.pop()!;
      for (const w of wires[f]!) {
        for (const u of w) {
          for (const g of faceOfEdge.get(u.edge)!) {
            if (component[g]! < 0) {
              component[g] = components;
              stack.push(g);
            }
          }
        }
      }
    }
    components++;
  }
  const volumes = new Array<number>(components).fill(0);
  faces.forEach((face, f) => (volumes[component[f]!]! += face.volume));
  if (components > 1) {
    if (volumes.some((v) => v < 0)) {
      throw new RangeError(
        'it would leave an enclosed void inside the solid; a cut must reach the outside of the material',
      );
    }
    throw new RangeError(
      'it would leave separate pieces of material — e.g. a pad that would float off the solid, or ' +
        "material left standing in a hole — and FreeCAD's PartDesign needs one solid",
    );
  }
  const volume = volumes[0]!;
  if (!(volume > 0)) throw new RangeError('nothing would be left of the solid');

  // SolidEdges, with arcs parameterized in the frame of the cylinder face they lie on.
  const usedEdges = [...live].sort((a, b) => a - b);
  const newIndex = new Map(usedEdges.map((e, i) => [e, i]));
  const flip = new Set<number>();
  const solidEdges: SolidEdge[] = usedEdges.map((ei) => {
    const e = edges[ei]!;
    if (e.kind === 'line') return { kind: 'line', start: e.start, end: e.end };
    const cylinderFace = faceOfEdge
      .get(ei)!
      .map((f) => faces[f]!)
      .find((f) => f.surface.kind === 'cylinder');
    let axis = e.axis!;
    let xDir = normalize(subtract(points[e.start]!, e.center!));
    if (cylinderFace && cylinderFace.surface.kind === 'cylinder') {
      const surf = cylinderFace.surface;
      axis = surf.normalTowardAxis ? scale(normalize(surf.axis), -1) : normalize(surf.axis);
      xDir = normalize(surf.xDir);
    }
    const yDir = cross(axis, xDir);
    const angle = (p: Vector3): number => {
      const r = subtract(p, e.center!);
      let a = Math.atan2(dot(r, yDir), dot(r, xDir));
      if (a < 0) a += TWO_PI;
      if (a > TWO_PI - 1e-9) a -= TWO_PI;
      if (a < 1e-9) a = 0;
      return a;
    };
    const same = dot(axis, e.axis!) > 0;
    if (!same) flip.add(ei);
    const [start, end] = same ? [e.start, e.end] : [e.end, e.start];
    if (start === end) {
      return { kind: 'circle', vertex: start, center: e.center!, axis, xDir, radius: e.radius! };
    }
    const from = angle(points[start]!);
    return {
      kind: 'arc',
      start,
      end,
      from,
      to: from + e.sweep!,
      center: e.center!,
      axis,
      xDir,
      radius: e.radius!,
    };
  });
  const solidFaces: SolidFace[] = faces.map((face, f) => ({
    surface: face.surface,
    wires: wires[f]!.map((w) =>
      w.map((u) => ({ edge: newIndex.get(u.edge)!, forward: flip.has(u.edge) ? !u.forward : u.forward })),
    ),
  }));
  return { brep: buildSolidBrep(points, solidEdges, solidFaces), volume };
}

/**
 * Rejoins edges split at a vertex where nothing else meets: a vertex with exactly two edge ends,
 * on the same line or circle. Done after matching, so both faces along the edges change alike.
 */
// eslint-disable-next-line complexity, max-lines-per-function -- refactoring backlog: split into smaller functions
function mergeEdges(points: readonly Vector3[], edges: Edge3[], wires: SolidEdgeUse[][][]): void {
  const ends = (): Map<number, number[]> => {
    const map = new Map<number, number[]>();
    const live = new Set(wires.flatMap((ws) => ws.flatMap((w) => w.map((u) => u.edge))));
    for (const i of live) {
      const e = edges[i]!;
      for (const v of [e.start, e.end]) map.set(v, [...(map.get(v) ?? []), i]);
    }
    return map;
  };
  const sameCarrier = (a: Edge3, b: Edge3, v: number): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'line') {
      const pa = points[a.start === v ? a.end : a.start]!;
      const pb = points[b.start === v ? b.end : b.start]!;
      const pv = points[v]!;
      const da = normalize(subtract(pa, pv));
      const db = normalize(subtract(pb, pv));
      return dot(da, db) < -1 + 1e-12;
    }
    return (
      length(subtract(a.center!, b.center!)) <= TOL * 10 &&
      Math.abs(a.radius! - b.radius!) <= TOL * 10 &&
      length(cross(a.axis!, b.axis!)) <= 1e-9
    );
  };
  for (;;) {
    let merged = false;
    for (const [v, list] of ends()) {
      if (list.length !== 2 || list[0] === list[1]) continue;
      const [i, j] = list as [number, number];
      const a = edges[i]!;
      const b = edges[j]!;
      if (!sameCarrier(a, b, v)) continue;
      // The merged edge runs from a's far end, through v, to b's far end (a traversed toward v).
      const aToward = a.end === v; // a's own direction runs toward v
      const bAway = b.start === v;
      const far = (e: Edge3): number => (e.start === v ? e.end : e.start);
      let merge: Edge3;
      if (a.kind === 'line') merge = { kind: 'line', start: far(a), end: far(b) };
      else {
        const axisA = aToward ? a.axis! : scale(a.axis!, -1);
        const axisB = bAway ? b.axis! : scale(b.axis!, -1);
        if (dot(axisA, axisB) < 0) continue;
        const sweep = a.sweep! + b.sweep!;
        if (sweep > TWO_PI + 1e-9) continue;
        merge = {
          kind: 'arc',
          start: far(a),
          end: far(b),
          center: a.center!,
          axis: axisA,
          radius: a.radius!,
          sweep: Math.min(sweep, TWO_PI),
        };
      }
      const k = edges.push(merge) - 1;
      const towardV = (u: SolidEdgeUse, e: Edge3): boolean => (u.forward ? e.end === v : e.start === v);
      for (const ws of wires) {
        for (const w of ws) {
          // A seam is used twice in its wire, so keep replacing until no pair is left.
          for (let replaced = true; replaced;) {
            replaced = false;
            const n = w.length;
            for (let p = 0; p < n && !replaced; p++) {
              const u1 = w[p]!;
              const u2 = w[(p + 1) % n]!;
              let replacement: SolidEdgeUse | undefined;
              if (u1.edge === i && u2.edge === j && towardV(u1, a) && !towardV(u2, b))
                replacement = { edge: k, forward: true };
              else if (u1.edge === j && u2.edge === i && towardV(u1, b) && !towardV(u2, a))
                replacement = { edge: k, forward: false };
              if (!replacement) continue;
              if (p + 1 < n) w.splice(p, 2, replacement);
              else {
                w.splice(p, 1, replacement);
                w.splice(0, 1);
              }
              replaced = true;
            }
          }
        }
      }
      merged = true;
      break;
    }
    if (!merged) return;
  }
}
