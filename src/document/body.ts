import { buildCutPrismBrep, cutPrismVolume, type CutPrism, type PrismStep } from '../brep/cut-prism.js';
import { buildFeatureSolid, type SolidFeature } from '../brep/feature-solid.js';
import { placeBrepRoot } from '../brep/format.js';
import { buildWiresBrep } from '../brep/wire.js';
import { boxCorners, IDENTITY_PLACEMENT, transformPoint, type Placement } from '../math/placement.js';
import { segmentEnd, segmentStart, simplePathProblem, type PathSegment } from '../math/path.js';
import { simplePolygonProblem } from '../math/polygon.js';
import { loopArea, loopBounds, loopsDisjoint, loopStrictlyInside, type ProfileLoop } from '../math/profile.js';
import type { Vector2 } from '../math/vector2.js';
import type { Vector3 } from '../math/vector3.js';
import {
  isSketchArc,
  isSketchCircle,
  SKETCH_ORIGIN_REF,
  type SketchConstraint,
  type SketchGeometry,
} from '../sketch/types.js';
import type { PropertyField } from '../xml/property.js';
import { isExpressionName } from './expression-names.js';
import { STANDARD_PLANE_PLACEMENTS, type OriginNames, type StandardPlaneName } from './origin.js';
import type { DocumentContext, FreeCADObject, ObjectBuilder } from './types.js';

export interface NewSketchOptions {
  readonly name?: string;
  readonly label?: string;
  /** Distance to shift the sketch along its plane's normal (FreeCAD's attachment offset, Z). E.g.
   * a sketch on `XY_Plane` with `offset: 5` lies at z = 5, on top of a 5 mm pad. Default 0. */
  readonly offset?: number;
  /** Put the sketch on the top face of this pad (the name `pad()` returned), instead of giving an
   * `offset`. The offset is written as a FreeCAD expression, so when the pad's length is edited in
   * FreeCAD, the sketch moves with it. The pad must be sketched on the same plane. */
  readonly onTopOf?: string;
}

export interface PadOptions {
  readonly name?: string;
  readonly label?: string;
  readonly length: number;
}

/** Pass exactly one of `length` and `throughAll`. */
export interface PocketOptions {
  readonly name?: string;
  readonly label?: string;
  /** Cut depth, measured from the sketch plane against its normal (into the material below a
   * sketch that sits on top of the pad). */
  readonly length?: number;
  /** Cut all the way through the solid from the sketch plane against its normal (FreeCAD's
   * `ThroughAll` type). */
  readonly throughAll?: boolean;
}

/**
 * A sketch being built up inside a `Body`, mirroring how you'd draw one in FreeCAD: add circles
 * (`addCircle`) and straight edges (`addLine`, or the `addRectangle` convenience, which also emits the constraints a human
 * drawing + constraining the same rectangle would end up with — see `SketchConstraint`'s doc
 * comment, src/sketch/types.ts, for how those were grounded in a real file rather than guessed).
 *
 * Current scope (docs/implementation-strategy.md): one or more closed loops, each either a full
 * circle (`addCircle`) or a simple loop drawn as consecutive `addLine`/`addArc` calls (each starts
 * where the previous one ended, and a loop ends when it returns to the loop's first point —
 * `addSlot`/`addRoundedRectangle` draw whole loops). Open sketches aren't supported. What the loops mean depends on the consumer: for
 * `Body.pad()` the largest is the outline and the others are holes; for `Body.pocket()` each is
 * a cut.
 */
export class Sketch implements ObjectBuilder {
  private readonly geometry: SketchGeometry[] = [];
  private readonly constraints: SketchConstraint[] = [];

  /** Where the sketch sits: its plane's placement shifted by `offset` along the plane normal. */
  readonly placement: Placement;

  constructor(
    readonly name: string,
    private readonly label: string,
    /** The standard plane this sketch is attached to. */
    readonly plane: StandardPlaneName,
    private readonly supportPlane: string,
    /** Distance from the plane along its normal (the attachment offset's Z). */
    readonly offset: number = 0,
    /** FreeCAD expression that recomputes `offset` when the model is edited, if it has one. */
    private readonly offsetExpression?: string,
  ) {
    const planePlacement = STANDARD_PLANE_PLACEMENTS[plane];
    this.placement = {
      position: transformPoint(planePlacement, { x: 0, y: 0, z: offset }),
      rotation: planePlacement.rotation,
    };
  }

  /** Adds a single straight edge. Prefer `addRectangle` when it fits — it also emits matching
   * constraints; a bare `addLine` adds geometry only (no constraints), which still produces a
   * perfectly valid (if "unconstrained") sketch. */
  addLine(start: Vector2, end: Vector2): this {
    this.geometry.push({ start, end });
    return this;
  }

  /** Adds a full circle — a closed loop on its own, so add it between line loops, not in the middle
   * of one. Adds geometry only (no constraints), like `addLine`. */
  addCircle(center: Vector2, radius: number): this {
    if (!(radius > 0) || !Number.isFinite(radius)) {
      throw new RangeError(`Circle radius must be positive (got ${radius})`);
    }
    this.geometry.push({ center, radius });
    return this;
  }

  /** Adds a circular arc from `startDegrees` to `endDegrees` (measured from +X), drawn
   * counter-clockwise when the end angle is larger, clockwise when it's smaller (less than a full
   * turn either way). Like a line, it joins a loop: it must start where the previous line or arc
   * ended. Adds geometry only (no constraints). */
  addArc(center: Vector2, radius: number, startDegrees: number, endDegrees: number): this {
    if (!(radius > 0) || !Number.isFinite(radius)) {
      throw new RangeError(`Arc radius must be positive (got ${radius})`);
    }
    const sweep = Math.abs(endDegrees - startDegrees);
    if (!(sweep > 0 && sweep < 360) || !Number.isFinite(startDegrees)) {
      throw new RangeError(`An arc must turn by more than 0 and less than 360 degrees (got ${sweep})`);
    }
    const toRadians = (d: number): number => (d * Math.PI) / 180;
    this.geometry.push({
      center,
      radius,
      from: toRadians(startDegrees),
      to: toRadians(endDegrees),
    });
    return this;
  }

  /** Adds a slot (a stadium: two half-circles joined by straight sides) around the segment from
   * `from` to `to`, `radius` wide on each side — e.g. an adjustment slot for a screw. A closed
   * loop of 2 lines and 2 arcs. */
  addSlot(from: Vector2, to: Vector2, radius: number): this {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0) || !(radius > 0)) {
      throw new RangeError('A slot needs two distinct centres and a positive radius');
    }
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const nx = (-dy / len) * radius;
    const ny = (dx / len) * radius;
    // Counter-clockwise: right side forward, round the far end, left side back, round the near end.
    this.addLine({ x: from.x - nx, y: from.y - ny }, { x: to.x - nx, y: to.y - ny });
    this.addArc(to, radius, angle - 90, angle + 90);
    this.addLine({ x: to.x + nx, y: to.y + ny }, { x: from.x + nx, y: from.y + ny });
    this.addArc(from, radius, angle + 90, angle + 270);
    return this;
  }

  /** Adds a rectangle with its corners rounded to `radius` (less than half of each side): 4
   * lines and 4 quarter arcs. Adds geometry only (no constraints). */
  addRoundedRectangle(x: number, y: number, width: number, height: number, radius: number): this {
    if (!(width > 0) || !(height > 0) || !(radius > 0) || 2 * radius >= Math.min(width, height)) {
      throw new RangeError(
        `Rounded rectangle needs positive sizes and a radius under half the shorter side ` +
          `(got ${width}x${height}, r ${radius})`,
      );
    }
    const [r, x1, y1] = [radius, x + width, y + height];
    this.addLine({ x: x + r, y }, { x: x1 - r, y });
    this.addArc({ x: x1 - r, y: y + r }, r, -90, 0);
    this.addLine({ x: x1, y: y + r }, { x: x1, y: y1 - r });
    this.addArc({ x: x1 - r, y: y1 - r }, r, 0, 90);
    this.addLine({ x: x1 - r, y: y1 }, { x: x + r, y: y1 });
    this.addArc({ x: x + r, y: y1 - r }, r, 90, 180);
    this.addLine({ x, y: y1 - r }, { x, y: y + r });
    this.addArc({ x: x + r, y: y + r }, r, 180, 270);
    return this;
  }

  /** Adds a closed rectangular profile and the constraints that define its shape: 4 coincident
   * constraints closing the loop, Horizontal/Vertical on each side, a DistanceX fixing the width
   * (bottom edge) and a DistanceY fixing the height (right edge) — see `SketchConstraint`. Only a
   * rectangle with its corner at (0, 0) also gets a Coincident pinning that corner to the sketch
   * origin (fully constrained); elsewhere its position is left free, so FreeCAD keeps it put. */
  addRectangle(x: number, y: number, width: number, height: number): this {
    if (!(width > 0) || !(height > 0)) {
      throw new RangeError(`Rectangle width/height must be positive (got ${width}x${height})`);
    }
    const base = this.geometry.length;
    const corners: readonly Vector2[] = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    for (let i = 0; i < 4; i++) {
      this.addLine(corners[i]!, corners[(i + 1) % 4]!);
    }
    for (let i = 0; i < 4; i++) {
      this.constraints.push({
        kind: 'Coincident',
        first: { geometry: base + i, pos: 2 },
        second: { geometry: base + ((i + 1) % 4), pos: 1 },
      });
    }
    // Pin the corner to the origin only if it is the origin: FreeCAD's solver moves the rectangle
    // to satisfy a constraint, so a rectangle at (x, y) used to jump to (0, 0) on recompute.
    if (x === 0 && y === 0) {
      this.constraints.push({
        kind: 'Coincident',
        first: { geometry: base, pos: 1 },
        second: SKETCH_ORIGIN_REF,
      });
    }
    this.constraints.push({ kind: 'Horizontal', geometry: base });
    this.constraints.push({ kind: 'Horizontal', geometry: base + 2 });
    this.constraints.push({ kind: 'Vertical', geometry: base + 1 });
    this.constraints.push({ kind: 'Vertical', geometry: base + 3 });
    this.constraints.push({
      kind: 'DistanceX',
      first: { geometry: base, pos: 1 },
      second: { geometry: base, pos: 2 },
      value: width,
    });
    this.constraints.push({
      kind: 'DistanceY',
      first: { geometry: base + 1, pos: 1 },
      second: { geometry: base + 1, pos: 2 },
      value: height,
    });
    return this;
  }

  /** Returns the sketch's geometry as one ordered, closed loop of local-frame points. Throws
   * unless the sketch is exactly one simple closed loop (see `getProfileLoops`). */
  getProfileLoop(): readonly Vector2[] {
    const loops = this.getProfileLoops();
    if (loops.length !== 1) {
      throw new Error(`Sketch "${this.name}" has ${loops.length} loops, expected exactly one`);
    }
    return loops[0]!;
  }

  /** Returns the sketch's polygon loops, each as ordered local-frame points (one per line's
   * start). Throws if the sketch has a circle (use `getLoops`) or isn't made of closed loops. */
  getProfileLoops(): readonly (readonly Vector2[])[] {
    return this.getLoops().map((loop) => {
      if (loop.kind !== 'polygon') {
        throw new Error(`Sketch "${this.name}" has a circle; use getLoops()`);
      }
      return loop.points;
    });
  }

  /** Returns the sketch's closed loops in insertion order: each circle on its own, and polygons
   * from consecutive lines — each line must start where the previous one ended, and a polygon
   * closes when a line ends at its first point. Throws if the geometry doesn't split into simple
   * closed loops that way. */
  getLoops(): readonly ProfileLoop[] {
    if (this.geometry.length === 0) {
      throw new Error(`Sketch "${this.name}" has no geometry`);
    }
    const tolerance = 1e-9;
    const close = (a: Vector2, b: Vector2): boolean =>
      Math.abs(a.x - b.x) < tolerance && Math.abs(a.y - b.y) < tolerance;
    const notClosed = (i: number): Error =>
      new Error(
        `Sketch "${this.name}" is not made of closed loops: the loop before geometry ${i} ` +
          "isn't closed, or a line or arc doesn't start where the previous one ended.",
      );

    const loops: ProfileLoop[] = [];
    let current: PathSegment[] = [];
    this.geometry.forEach((element, i) => {
      if (isSketchCircle(element)) {
        if (current.length > 0) throw notClosed(i);
        loops.push({ kind: 'circle', center: element.center, radius: element.radius });
        return;
      }
      const segment: PathSegment = isSketchArc(element)
        ? { kind: 'arc', ...element }
        : { kind: 'line', start: element.start, end: element.end };
      if (current.length > 0 && !close(segmentEnd(current.at(-1)!), segmentStart(segment))) {
        throw notClosed(i);
      }
      current.push(segment);
      if (close(segmentEnd(segment), segmentStart(current[0]!))) {
        // All lines: a polygon (the original, simpler representation); otherwise a path.
        loops.push(
          current.every((s) => s.kind === 'line')
            ? { kind: 'polygon', points: current.map(segmentStart) }
            : { kind: 'path', segments: current },
        );
        current = [];
      }
    });
    if (current.length > 0) throw notClosed(this.geometry.length);
    loops.forEach((loop, i) => {
      const problem =
        loop.kind === 'polygon'
          ? simplePolygonProblem(loop.points)
          : loop.kind === 'path'
            ? simplePathProblem(loop.segments)
            : undefined;
      if (problem) throw new Error(`Sketch "${this.name}" loop ${i} isn't simple: it ${problem}`);
    });
    return loops;
  }

  render(): FreeCADObject {
    const shapeFilename = `${this.name}.Shape.brp`;
    const brep = buildWiresBrep(
      this.getLoops().map((loop) =>
        loop.kind === 'circle'
          ? { center: { x: loop.center.x, y: loop.center.y, z: 0 }, radius: loop.radius }
          : loop.kind === 'polygon'
            ? loop.points.map((p) => ({ x: p.x, y: p.y, z: 0 }))
            : { segments: loop.segments },
      ),
      this.placement,
    );

    const properties: PropertyField[] = [
      { name: 'Label', value: { kind: 'App::PropertyString', value: this.label } },
      {
        name: 'AttachmentSupport',
        value: { kind: 'App::PropertyLinkSub', object: this.supportPlane },
      },
      { name: 'Support', value: { kind: 'App::PropertyLinkSub', object: this.supportPlane } },
      // FlatFace attachment, matching what attaching a sketch to a plane produces in a real
      // file — our own `Placement` (below) is what actually positions the sketch either way;
      // this just keeps the attachment-editor metadata consistent with it.
      { name: 'MapMode', value: { kind: 'App::PropertyInteger', value: 5 } },
      {
        name: 'AttachmentOffset',
        value: {
          kind: 'App::PropertyPlacement',
          value: {
            position: { x: 0, y: 0, z: this.offset },
            rotation: IDENTITY_PLACEMENT.rotation,
          },
        },
      },
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: this.placement } },
      { name: 'Geometry', value: { kind: 'Part::PropertyGeometryList', value: this.geometry } },
      {
        name: 'Constraints',
        value: { kind: 'Sketcher::PropertyConstraintList', value: this.constraints },
      },
      { name: 'Shape', value: { kind: 'Part::PropertyPartShape', file: shapeFilename } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: false } },
    ];
    if (this.offsetExpression !== undefined) {
      properties.push({
        name: 'ExpressionEngine',
        value: {
          kind: 'App::PropertyExpressionEngine',
          value: new Map([['.AttachmentOffset.Base.z', this.offsetExpression]]),
        },
      });
    }

    return {
      type: 'Sketcher::SketchObject',
      name: this.name,
      properties,
      shapeFiles: [{ filename: shapeFilename, content: brep }],
    };
  }
}

/**
 * A `PartDesign::Body` handle — created via `FreeCADDocument.addBody()`, which also auto-creates
 * its `App::Origin` and standard datum planes, mirroring FreeCAD's own behaviour.
 *
 * Current scope (docs/implementation-strategy.md): a first `pad()` (the base), then any number of
 * `pocket()`s and further `pad()`s (bosses) in any order, each feature building on the previous
 * one (`BaseFeature`) and becoming the new `Tip`. Sketches may be on any standard plane, at any
 * offset, so features can run along X, Y or Z; their loops may cross the solid's outline (an open
 * notch, a boss sticking out) and overlap earlier features. FreeCAD never recomputes on open, so
 * each feature's resulting solid is written here, without a boolean kernel:
 * - while everything stays on the base pad's plane with loops strictly nested or apart,
 *   `CutPrism` (src/brep/cut-prism.ts) builds it, as before;
 * - otherwise `buildFeatureSolid` (src/brep/feature-solid.ts) does, which needs every place two
 *   feature surfaces meet to be a line or a circle: a round wall may be crossed square-on (a bore
 *   through a flat face) or along its axis, but not at an angle (a radial hole into a round
 *   wall), which throws.
 * Either way the result must be one solid with no enclosed void, nothing touching only along an
 * edge, and every feature must change it; each sketch's loops must be apart or strictly nested
 * (a loop inside another is a hole in it, as in FreeCAD). Anything else throws instead of writing
 * a file whose stored shape is wrong.
 */
interface Built {
  readonly brep: string;
  readonly prism: (CutPrism & { readonly plane: StandardPlaneName }) | undefined;
  readonly volume: number;
}

export class Body implements ObjectBuilder {
  private readonly groupMembers: string[] = [];
  private tipName: string | undefined;
  private tipShapeBrep: string | undefined;
  /** Every feature so far, in order (what `buildFeatureSolid` builds). */
  private features: readonly SolidFeature[] = [];
  /** The same solid as a `CutPrism` in the base sketch plane's frame, while it still is one. */
  private prism: (CutPrism & { readonly plane: StandardPlaneName }) | undefined;
  /** Each pad's sketch and length, by the pad's name (what `onTopOf` refers to). */
  private readonly pads = new Map<string, { readonly sketch: Sketch; readonly length: number }>();
  /** The current solid's volume (every feature must change it). */
  private volume = 0;

  constructor(
    private readonly context: DocumentContext,
    readonly name: string,
    private readonly originNames: OriginNames,
    private readonly label: string,
    /** Where the whole Body sits in the document. Everything inside it — origin, datum planes,
     * sketches, features and their shapes — stays in body-local coordinates; only the Body's own
     * `Placement` and its `Shape`'s root location carry this (as in a real FreeCAD 1.1.4 file). */
    readonly placement: Placement = IDENTITY_PLACEMENT,
  ) {
    const q = placement.rotation;
    const norm = Math.hypot(q.x, q.y, q.z, q.w);
    if (Math.abs(norm - 1) > 1e-9) {
      throw new RangeError(
        `Body placement rotation must be a unit quaternion (|q| = ${norm}); build it with ` + 'rotationFromAxisAngle()',
      );
    }
    for (const v of [placement.position.x, placement.position.y, placement.position.z]) {
      if (!Number.isFinite(v)) throw new RangeError('Body placement position must be finite');
    }
    context.registerObject(this);
  }

  /** Starts a new sketch attached to one of this Body's standard planes (`'XY_Plane'`,
   * `'XZ_Plane'`, or `'YZ_Plane'`), optionally shifted along the plane's normal (`offset`) or
   * placed on a pad's top face, following it when the pad is edited (`onTopOf`). Add geometry to
   * the returned `Sketch` (e.g. `addRectangle`) before passing it to `pad()` or `pocket()`. */
  newSketch(plane: StandardPlaneName, options: NewSketchOptions = {}): Sketch {
    const { offset, expression } = this.sketchOffset(plane, options);
    if (!Number.isFinite(offset)) {
      throw new RangeError(`Sketch offset must be a finite number (got ${offset})`);
    }
    const name = this.context.allocateName(options.name, 'Sketch');
    const sketch = new Sketch(name, options.label ?? name, plane, this.originNames[plane], offset, expression);
    this.context.registerObject(sketch);
    this.groupMembers.push(name);
    return sketch;
  }

  /** A new sketch's offset; for `onTopOf`, also the expression FreeCAD recomputes it with. */
  private sketchOffset(
    plane: StandardPlaneName,
    { offset, onTopOf }: NewSketchOptions,
  ): { readonly offset: number; readonly expression?: string } {
    if (onTopOf === undefined) return { offset: offset ?? 0 };
    if (offset !== undefined) throw new Error('Pass at most one of sketch offset and onTopOf');
    const pad = this.pads.get(onTopOf);
    if (!pad) throw new Error(`Body "${this.name}" has no pad "${onTopOf}" to put a sketch on`);
    const { sketch, length } = pad;
    if (sketch.plane !== plane) {
      throw new Error(`Can't put a sketch on ${plane} on top of "${onTopOf}": that pad is on ${sketch.plane}`);
    }
    for (const name of [sketch.name, onTopOf]) {
      if (!isExpressionName(name)) {
        throw new Error(
          `onTopOf can't refer to "${name}" in a FreeCAD expression: use only letters, digits and _ in ` +
            'its name, and not a unit or constant such as mm or pi',
        );
      }
    }
    // The pad starts at its own sketch, which may itself be offset (or on top of another pad).
    return {
      offset: sketch.offset + length,
      expression: `${sketch.name}.AttachmentOffset.Base.z + ${onTopOf}.Length`,
    };
  }

  /** Extrudes `sketch`'s profile by `options.length` along the sketch plane's normal, adding a
   * `PartDesign::Pad` to this Body and making it the Body's new `Tip`.
   *
   * The first pad is the base: the sketch's largest loop is the outline; any other loops must lie
   * strictly inside it, not touching each other, and become through-holes. A later pad adds
   * material (a boss): each loop is extruded from the sketch's offset and fused on — sketch it on
   * the solid's surface (e.g. `onTopOf` the base pad) or inside it; see the class doc
   * comment for the rules. */
  pad(sketch: Sketch, options: PadOptions): string {
    this.checkOwnSketch(sketch);
    if (!(options.length > 0)) {
      throw new RangeError(`Pad length must be positive (got ${options.length})`);
    }
    const loops = this.sketchLoops(sketch, 'pad');
    const feature: SolidFeature = {
      frame: STANDARD_PLANE_PLACEMENTS[sketch.plane],
      loops,
      from: sketch.offset,
      to: sketch.offset + options.length,
      kind: 'add',
    };
    let prism: (CutPrism & { readonly plane: StandardPlaneName }) | undefined;
    if (this.features.length === 0) {
      const outerIndex = loops.reduce((best, loop, i) => (loopArea(loop) > loopArea(loops[best]!) ? i : best), 0);
      prism = {
        plane: sketch.plane,
        frame: STANDARD_PLANE_PLACEMENTS[sketch.plane],
        outer: loops[outerIndex]!,
        bottom: feature.from,
        top: feature.to,
        steps: loops.filter((_, i) => i !== outerIndex).map((loop) => ({ loop, from: -Infinity, to: Infinity })),
      };
    } else {
      prism = this.prismWith(sketch, loops, (loop) => ({ loop, from: feature.from, to: feature.to, kind: 'add' }));
    }
    const built = this.buildSolid(feature, prism, `Can't pad sketch "${sketch.name}"`);
    const name = this.addPadFeature(sketch, options, built.brep, this.tipName ?? '');
    this.pads.set(name, { sketch, length: options.length });
    this.commit(feature, built);
    return name;
  }

  private addPadFeature(sketch: Sketch, options: PadOptions, brep: string, base: string): string {
    const name = this.context.allocateName(options.name, 'Pad');
    this.addFeature(name, 'PartDesign::Pad', brep, [
      { name: 'Label', value: { kind: 'App::PropertyString', value: options.label ?? name } },
      { name: 'Profile', value: { kind: 'App::PropertyLinkSub', object: sketch.name } },
      { name: 'Length', value: { kind: 'App::PropertyLength', value: options.length } },
      { name: 'Type', value: { kind: 'App::PropertyEnumeration', value: 0 } }, // Length
      { name: 'Midplane', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'Reversed', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'BaseFeature', value: { kind: 'App::PropertyLink', value: base } },
    ]);
    return name;
  }

  /** A feature's loops, after checking they're apart or strictly nested (FreeCAD can't make a
   * face from loops that touch or cross). */
  private sketchLoops(sketch: Sketch, what: 'pad' | 'pocket'): readonly ProfileLoop[] {
    const loops = sketch.getLoops();
    loops.forEach((a, i) =>
      loops.forEach((b, j) => {
        if (j > i && !loopsDisjoint(a, b) && !loopStrictlyInside(a, b) && !loopStrictlyInside(b, a)) {
          throw new Error(
            `Can't ${what} sketch "${sketch.name}": its loops ${i} and ${j} touch or cross; loops in ` +
              'one sketch must be apart or one strictly inside the other',
          );
        }
      }),
    );
    return loops;
  }

  /** The current `CutPrism` with this sketch's loops as further steps, if it can still be one:
   * same plane as the base pad, no loop inside another (`CutPrism` checks the rest). */
  private prismWith(
    sketch: Sketch,
    loops: readonly ProfileLoop[],
    step: (loop: ProfileLoop) => PrismStep,
  ): (CutPrism & { readonly plane: StandardPlaneName }) | undefined {
    if (!this.prism || sketch.plane !== this.prism.plane) return undefined;
    if (loops.some((a, i) => loops.some((b, j) => i !== j && loopStrictlyInside(a, b)))) return undefined;
    return { ...this.prism, steps: [...this.prism.steps, ...loops.map(step)] };
  }

  /** Cuts `sketch`'s loops out of the Body's solid, from the sketch plane against its normal —
   * `length` deep, or `throughAll` — adding a `PartDesign::Pocket` that builds on the current
   * `Tip` and becomes the new one. See the class doc comment for which pockets are supported. */
  pocket(sketch: Sketch, options: PocketOptions): string {
    if (this.features.length === 0) {
      throw new Error(`Body "${this.name}" has nothing to pocket yet: pad() a sketch first`);
    }
    this.checkOwnSketch(sketch);
    const throughAll = options.throughAll === true;
    if (throughAll === (options.length !== undefined)) {
      throw new Error('Pass exactly one of pocket length and throughAll');
    }
    if (!throughAll && !(options.length! > 0)) {
      throw new RangeError(`Pocket length must be positive (got ${options.length})`);
    }
    const loops = this.sketchLoops(sketch, 'pocket');

    const to = sketch.offset;
    const from = throughAll ? -Infinity : to - options.length!;
    const feature: SolidFeature = { frame: STANDARD_PLANE_PLACEMENTS[sketch.plane], loops, from, to, kind: 'cut' };
    const prism = this.prismWith(sketch, loops, (loop) => ({ loop, from, to }));
    const built = this.buildSolid(feature, prism, `Can't pocket sketch "${sketch.name}"`);
    const brep = built.brep;

    const name = this.context.allocateName(options.name, 'Pocket');
    this.addFeature(name, 'PartDesign::Pocket', brep, [
      { name: 'Label', value: { kind: 'App::PropertyString', value: options.label ?? name } },
      { name: 'Profile', value: { kind: 'App::PropertyLinkSub', object: sketch.name } },
      ...(throughAll
        ? []
        : [
            {
              name: 'Length',
              value: { kind: 'App::PropertyLength', value: options.length! },
            } as const,
          ]),
      // PartDesign::Pocket's Type list: Length, ThroughAll, UpToFirst, UpToFace, TwoLengths, ...
      { name: 'Type', value: { kind: 'App::PropertyEnumeration', value: throughAll ? 1 : 0 } },
      { name: 'Midplane', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'Reversed', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'BaseFeature', value: { kind: 'App::PropertyLink', value: this.tipName! } },
    ]);
    this.commit(feature, built);
    return name;
  }

  private checkOwnSketch(sketch: Sketch): void {
    if (!this.groupMembers.includes(sketch.name)) {
      throw new Error(`Sketch "${sketch.name}" doesn't belong to Body "${this.name}"`);
    }
  }

  /** The solid after `feature`: by `CutPrism` when `prism` is given and it accepts it, else by
   * `buildFeatureSolid`. Doesn't change the Body. */
  private buildSolid(
    feature: SolidFeature,
    prism: (CutPrism & { readonly plane: StandardPlaneName }) | undefined,
    context: string,
  ): Built {
    try {
      if (prism) {
        try {
          return { brep: buildCutPrismBrep(prism), prism, volume: cutPrismVolume(prism) };
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
        }
      }
      const solid = buildFeatureSolid([...this.features, feature]);
      if (this.features.length > 0 && Math.abs(solid.volume - this.volume) <= 1e-7 * Math.max(1, this.volume)) {
        throw new RangeError(
          feature.kind === 'add'
            ? 'it adds nothing: the solid already fills that space'
            : 'it misses the solid: no material left inside its profile there',
        );
      }
      return { brep: solid.brep, prism: undefined, volume: solid.volume };
    } catch (error) {
      if (error instanceof RangeError) {
        throw new RangeError(`${context}: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }

  private commit(feature: SolidFeature, built: Built): void {
    this.features = [...this.features, feature];
    this.prism = built.prism;
    this.volume = built.volume;
  }

  /** Registers a feature object (its Shape is the Body's solid after it) and makes it the Tip.
   * Only the Tip is visible, as in FreeCAD, so Visibility is decided at render time. */
  private addFeature(name: string, type: string, brep: string, properties: readonly PropertyField[]): void {
    const shapeFilename = `${name}.Shape.brp`;
    this.context.registerObject({
      name,
      render: () => ({
        type,
        name,
        properties: [
          ...properties,
          {
            name: 'Placement',
            value: { kind: 'App::PropertyPlacement', value: IDENTITY_PLACEMENT },
          },
          { name: 'Shape', value: { kind: 'Part::PropertyPartShape', file: shapeFilename } },
          {
            name: 'Visibility',
            value: { kind: 'App::PropertyBool', value: this.tipName === name },
          },
        ],
        shapeFiles: [{ filename: shapeFilename, content: brep }],
      }),
    });
    this.groupMembers.push(name);
    this.tipName = name;
    this.tipShapeBrep = brep;
  }

  render(): FreeCADObject {
    const shapeFilename = `${this.name}.Shape.brp`;
    const properties: PropertyField[] = [
      { name: 'Label', value: { kind: 'App::PropertyString', value: this.label } },
      { name: 'Origin', value: { kind: 'App::PropertyLink', value: this.originNames.origin } },
      { name: 'Group', value: { kind: 'App::PropertyLinkList', value: this.groupMembers } },
      { name: 'Tip', value: { kind: 'App::PropertyLink', value: this.tipName ?? '' } },
      { name: 'BaseFeature', value: { kind: 'App::PropertyLink', value: '' } },
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: this.placement } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: true } },
    ];
    if (this.tipShapeBrep !== undefined) {
      properties.push({
        name: 'Shape',
        value: { kind: 'Part::PropertyPartShape', file: shapeFilename },
      });
    }

    return {
      type: 'PartDesign::Body',
      name: this.name,
      properties,
      shapeFiles:
        this.tipShapeBrep !== undefined
          ? [{ filename: shapeFilename, content: placeBrepRoot(this.tipShapeBrep, this.placement) }]
          : [],
      extent: this.extent(),
    };
  }

  /** The corners of every Pad's bounding box. Pockets are ignored: they only remove material, so
   * at worst the box is a little too big. */
  private extent(): Vector3[] {
    return this.features
      .filter((feature) => feature.kind === 'add')
      .flatMap(({ frame, loops, from, to }) =>
        loops.flatMap((loop) => {
          const { min, max } = loopBounds(loop);
          return boxCorners(frame, { ...min, z: from }, { ...max, z: to });
        }),
      )
      .map((point) => transformPoint(this.placement, point));
  }
}
