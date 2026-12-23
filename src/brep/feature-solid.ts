import { buildArrangement, segmentLength, segmentMidpoint, type Arrangement } from '../math/arrangement.js';
import { arcPoint, pointStrictlyInsidePath, type PathSegment } from '../math/path.js';
import type { Placement } from '../math/placement.js';
import { loopSegments, type ProfileLoop } from '../math/profile.js';
import type { Vector2 } from '../math/vector2.js';
import { add, cross, dot, length, normalize, scale, subtract, type Vector3 } from '../math/vector3.js';
import { assemble } from './feature-solid/assemble.js';
import {
  angleInRange,
  circleCircle,
  clipCircleToLoops,
  clipLineToBox,
  clipLineToLoops,
  distanceToSegment,
  loopBox,
  segmentBox,
  unionBox,
  uniqueSorted,
  type Box2,
} from './feature-solid/clip.js';
import { CylinderGrid, cylinderGridFaces, type CellSide, type CylinderFrame } from './feature-solid/cylinder-faces.js';
import { canonical, frameOf, perpendicular, toGlobal, toLocal, type Frame } from './feature-solid/frame.js';
import {
  planeBoundaryFaces,
  planeCoordinates,
  planePoint,
  type BoundaryEdge,
  type PlaneFrame,
} from './feature-solid/plane-faces.js';
import { TOL, TWO_PI, type Curve3, type ResultFace } from './feature-solid/shared.js';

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

/** Distance of the probe points from a piece (along it and off its surface). */
const PROBE = 1e-5;
const PARALLEL = 1e-9;

interface Feature {
  readonly index: number;
  readonly frame: Frame;
  readonly loops: readonly (readonly PathSegment[])[];
  readonly boxes: readonly Box2[];
  readonly lo: number;
  readonly hi: number;
  /** The height range the feature's faces are built over (infinite sides clamped). */
  readonly gLo: number;
  readonly gHi: number;
  readonly kind: 'add' | 'cut';
}

interface PlaneSurface extends PlaneFrame {
  readonly kind: 'plane';
  readonly faces: number[];
}
interface CylinderSurface extends CylinderFrame {
  readonly kind: 'cylinder';
  readonly faces: number[];
}
type Surface = PlaneSurface | CylinderSurface;

/** Where other faces cross a cylinder: angles of lines along it, heights of circles round it. */
interface Breaks {
  readonly thetas: number[];
  readonly heights: number[];
}

/** Height along a cylinder's axis. */
function heightOn(s: CylinderFrame, p: Vector3): number {
  return dot(subtract(p, s.c), s.a);
}

/** Angle round a cylinder's axis, from its x direction. */
function angleOn(s: CylinderFrame, p: Vector3): number {
  const r = subtract(p, s.c);
  return Math.atan2(dot(r, s.y), dot(r, s.x));
}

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
        intervals = clipLineToBox(
          { x: s0, y: local.z },
          { x: ds, y: ld.z },
          { minX: 0, minY: f.gLo, maxX: len, maxY: f.gHi },
        );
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

  /** Adds where feature face `face` crosses cylinder surface `s` to `breaks` (for its grid). */
  private cylinderBreaks(s: CylinderSurface, face: FeatureFace, breaks: Breaks): void {
    if (face.kind === 'round') {
      this.roundBreaks(s, face, breaks);
      return;
    }
    const t = this.surfaces[face.surface] as PlaneSurface;
    const axisDot = dot(t.n, s.a);
    if (Math.abs(Math.abs(axisDot) - 1) < PARALLEL) this.circleBreaks(s, t, axisDot, face, breaks);
    else if (Math.abs(axisDot) < PARALLEL) this.lineBreaks(s, t, face, breaks);
    // At an angle: an ellipse if they meet at all.
    else this.checkFlatMeetsRounds(s, face);
  }

  /** A round wall on a parallel cylinder: lines along both where their sections meet. */
  private roundBreaks(s: CylinderSurface, face: Extract<FeatureFace, { kind: 'round' }>, breaks: Breaks): void {
    const f = this.features[face.feature]!;
    const fr = f.frame;
    if (length(cross(s.a, fr.ez)) >= PARALLEL) {
      this.checkRoundsMeet(s, face);
      return;
    }
    const rel = subtract(toGlobal(fr, face.center.x, face.center.y, 0), s.c);
    const c2 = { x: dot(rel, s.x), y: dot(rel, s.y) };
    const dist = Math.hypot(c2.x, c2.y);
    const tangent = Math.abs(dist - s.r - face.radius) < TOL || Math.abs(dist - Math.abs(s.r - face.radius)) < TOL;
    for (const q of circleCircle({ x: 0, y: 0 }, s.r, c2, face.radius)) {
      const p = add(s.c, add(scale(s.x, q.x), scale(s.y, q.y)));
      const l = toLocal(fr, p);
      if (!angleInRange(Math.atan2(l.y - face.center.y, l.x - face.center.x), face.from, face.to, TOL / face.radius))
        continue;
      addLineBreak(s, breaks, toGlobal(fr, l.x, l.y, 0), fr.ez, [[f.gLo, f.gHi]], angleOn(s, p));
      if (tangent) {
        this.tangents.push({
          surfaces: [this.surfaces.indexOf(s), face.surface],
          line: { kind: 'line', p0: toGlobal(fr, l.x, l.y, f.gLo), p1: toGlobal(fr, l.x, l.y, f.gHi) },
          features: [face.feature],
        });
      }
    }
  }

  /** A flat face square to the cylinder: a circle round it, where the face's plane crosses it. */
  private circleBreaks(
    s: CylinderSurface,
    t: PlaneSurface,
    axisDot: number,
    face: Extract<FeatureFace, { kind: 'cap' | 'wall' }>,
    breaks: Breaks,
  ): void {
    const region = this.faceRegion(face);
    const center = add(s.c, scale(s.a, (t.d - dot(t.n, s.c)) / axisDot));
    const c2 = region.project(center);
    const arcs = clipCircleToLoops(c2, s.r, region.loops, region.contains);
    if (arcs.length === 0) return;
    breaks.heights.push(heightOn(s, center));
    for (const [a0, a1] of arcs) {
      if (a1 - a0 >= TWO_PI - 1e-12) continue;
      for (const a of [a0, a1]) breaks.thetas.push(angleOn(s, region.lift(arcPoint(c2, s.r, a))));
    }
  }

  /** A flat face parallel to the cylinder's axis: lines along it, where the face's plane cuts it. */
  private lineBreaks(
    s: CylinderSurface,
    t: PlaneSurface,
    face: Extract<FeatureFace, { kind: 'cap' | 'wall' }>,
    breaks: Breaks,
  ): void {
    const region = this.faceRegion(face);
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
          : clipLineToBox(p2, d2, region.box);
      addLineBreak(s, breaks, p, s.a, intervals, theta);
    }
  }

  /** Throws if a flat face at an angle to the cylinder's axis meets one of its round walls (an
   * ellipse). */
  private checkFlatMeetsRounds(s: CylinderSurface, face: Extract<FeatureFace, { kind: 'cap' | 'wall' }>): void {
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
    box: Box2;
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
        box: unionBox(f.boxes),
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

  /** The result's faces on plane surface `si`: its arrangement of everything crossing it, with
   * the pieces kept that have material on one side only. */
  private planeFaces(si: number): ResultFace[] {
    const s = this.surfaces[si] as PlaneSurface;
    const { vertices, edges } = buildArrangement(this.planeCrossings(si, s));
    return planeBoundaryFaces(s, vertices, this.classifyEdges(s, edges));
  }

  /** Where the other feature faces cross plane surface `si`, in its own 2D coordinates. */
  private planeCrossings(si: number, s: PlaneSurface): PathSegment[] {
    const curves: PathSegment[] = [];
    const to2 = (p: Vector3): Vector2 => planeCoordinates(s, p);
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
    return curves;
  }

  /**
   * Which side of each arrangement edge the material is on, seen along the plane's normal; edges
   * with the same on both sides are dropped. Each side is probed well inside its piece — from the
   * edge's midpoint, half way to the nearest other edge — not right next to the edge: next to a
   * line where a cylinder touches the plane (a slot's straight side) the cylinder is only ~d^2/2r
   * off the plane, so a probe there misreads.
   */
  private classifyEdges(s: PlaneSurface, edges: Arrangement['edges']): BoundaryEdge[] {
    const boxes = edges.map((e) => segmentBox(e.segment));
    const boundary: BoundaryEdge[] = [];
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
      const sideL = this.probe(planePoint(s, { x: point.x + depth * left.x, y: point.y + depth * left.y }), s.n, depth);
      const sideR = this.probe(planePoint(s, { x: point.x - depth * left.x, y: point.y - depth * left.y }), s.n, depth);
      if (sideL === sideR) return;
      if (sideL !== 0 && sideR !== 0) throw this.nonManifold();
      boundary.push({ edge, left: sideL, right: sideR });
    });
    return boundary;
  }

  /** The result's faces on cylinder surface `si`: its grid of everything crossing it, each cell
   * probed for which side its material is on. */
  private cylinderFaces(si: number): ResultFace[] {
    const grid = this.cylinderGrid(si);
    return cylinderGridFaces(grid, this.gridState(grid));
  }

  /** The grid on cylinder surface `si`: its own faces' ends, and where the other faces cross it. */
  private cylinderGrid(si: number): CylinderGrid {
    const s = this.surfaces[si] as CylinderSurface;
    const breaks: Breaks = { thetas: [], heights: [] };
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const g of s.faces) {
      const face = this.faces[g]! as Extract<FeatureFace, { kind: 'round' }>;
      const f = this.features[face.feature]!;
      for (const z of [f.gLo, f.gHi]) {
        const v = heightOn(s, toGlobal(f.frame, face.center.x, face.center.y, z));
        breaks.heights.push(v);
        vMin = Math.min(vMin, v);
        vMax = Math.max(vMax, v);
      }
      if (face.to - face.from < TWO_PI - 1e-12) {
        for (const a of [face.from, face.to]) {
          const q = arcPoint(face.center, face.radius, a);
          breaks.thetas.push(angleOn(s, toGlobal(f.frame, q.x, q.y, 0)));
        }
      }
    }
    this.faces.forEach((face, g) => {
      if (face.surface !== si) this.cylinderBreaks(s, this.faces[g]!, breaks);
    });
    const cols = uniqueSorted(
      breaks.thetas.map((t) => ((t % TWO_PI) + TWO_PI) % TWO_PI),
      TOL / s.r,
      TWO_PI,
    );
    if (cols.length === 0) cols.push(0);
    const rows = uniqueSorted(
      breaks.heights.filter((v) => v >= vMin - TOL && v <= vMax + TOL),
      TOL,
    );
    return new CylinderGrid(s, cols, rows);
  }

  /** Each grid cell's side, probed at its centre: material inside the cylinder is "behind" its
   * outward radial normal. */
  private gridState(grid: CylinderGrid): CellSide[][] {
    const { s, rows } = grid;
    const state: CellSide[][] = [];
    for (let k = 0; k < grid.C; k++) {
      const column: CellSide[] = [];
      const theta = (grid.colStart(k) + grid.colEnd(k)) / 2;
      for (let j = 0; j < grid.R; j++) {
        const p = grid.at(theta, (rows[j]! + rows[j + 1]!) / 2);
        const depth = Math.min((s.r * (grid.colEnd(k) - grid.colStart(k))) / 2, (rows[j + 1]! - rows[j]!) / 2);
        column.push(this.probe(p, grid.radial(theta), depth));
      }
      state.push(column);
    }
    return state;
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

/** Adds a line along the cylinder at angle theta (when the face crosses it at all), and the
 * heights where its pieces p + t dir (t in intervals) start and end. */
function addLineBreak(
  s: CylinderFrame,
  breaks: Breaks,
  p: Vector3,
  dir: Vector3,
  intervals: readonly [number, number][],
  theta: number,
): void {
  if (intervals.length === 0) return;
  breaks.thetas.push(theta);
  for (const [t0, t1] of intervals) {
    breaks.heights.push(heightOn(s, add(p, scale(dir, t0))), heightOn(s, add(p, scale(dir, t1))));
  }
}
