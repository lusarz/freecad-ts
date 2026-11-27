import { buildCutPrismBrep, type CutPrism, type PrismCut } from '../brep/cut-prism.js';
import { buildWiresBrep } from '../brep/wire.js';
import { IDENTITY_PLACEMENT, transformPoint, type Placement } from '../math/placement.js';
import { signedArea, simplePolygonProblem } from '../math/polygon.js';
import type { Vector2 } from '../math/vector2.js';
import {
  SKETCH_ORIGIN_REF,
  type SketchConstraint,
  type SketchLineSegment,
} from '../sketch/types.js';
import type { PropertyField } from '../xml/property.js';
import { STANDARD_PLANE_PLACEMENTS, type OriginNames, type StandardPlaneName } from './origin.js';
import type { DocumentContext, FreeCADObject, ObjectBuilder } from './types.js';

export interface NewSketchOptions {
  readonly name?: string;
  readonly label?: string;
  /** Distance to shift the sketch along its plane's normal (FreeCAD's attachment offset, Z). E.g.
   * a sketch on `XY_Plane` with `offset: 5` lies at z = 5, on top of a 5 mm pad. Default 0. */
  readonly offset?: number;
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
 * A sketch being built up inside a `Body`, mirroring how you'd draw one in FreeCAD: add straight
 * edges (`addLine`, or the `addRectangle` convenience, which also emits the constraints a human
 * drawing + constraining the same rectangle would end up with — see `SketchConstraint`'s doc
 * comment, src/sketch/types.ts, for how those were grounded in a real file rather than guessed).
 *
 * Current scope (docs/implementation-strategy.md): straight edges only, forming one or more
 * simple closed loops, each drawn as consecutive `addLine` calls (every line starts where the
 * previous one ended, and a loop ends when a line returns to the loop's first point). Open
 * sketches and circles/arcs aren't supported. What the loops mean depends on the consumer: for
 * `Body.pad()` the largest is the outline and the others are holes; for `Body.pocket()` each is
 * a cut.
 */
export class Sketch implements ObjectBuilder {
  private readonly geometry: SketchLineSegment[] = [];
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

  /** Adds a closed rectangular profile and the constraints that fully define it: 4 coincident
   * constraints closing the loop, 1 pinning a corner to the sketch origin, Horizontal/Vertical on
   * each side, a DistanceX fixing the width (bottom edge) and a DistanceY fixing the height (right
   * edge) — see `SketchConstraint`. */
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
    this.constraints.push({
      kind: 'Coincident',
      first: { geometry: base, pos: 1 },
      second: SKETCH_ORIGIN_REF,
    });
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

  /** Returns the sketch's closed loops, each as ordered local-frame points (one per line's start).
   * Lines are grouped in insertion order: each must start where the previous one ended, and a
   * loop closes when a line ends at the loop's first point. Throws if the geometry doesn't split
   * into simple closed loops that way. */
  getProfileLoops(): readonly (readonly Vector2[])[] {
    if (this.geometry.length === 0) {
      throw new Error(`Sketch "${this.name}" has no geometry`);
    }
    const tolerance = 1e-9;
    const close = (a: Vector2, b: Vector2): boolean =>
      Math.abs(a.x - b.x) < tolerance && Math.abs(a.y - b.y) < tolerance;

    const loops: Vector2[][] = [];
    let current: Vector2[] = [];
    this.geometry.forEach((segment, i) => {
      const previous = this.geometry[i - 1];
      if (current.length > 0 && previous && !close(previous.end, segment.start)) {
        throw new Error(
          `Sketch "${this.name}" is not made of closed loops: segment ${i - 1}'s end doesn't ` +
            `meet segment ${i}'s start (or the loop before segment ${i} isn't closed).`,
        );
      }
      current.push(segment.start);
      if (close(segment.end, current[0]!)) {
        loops.push(current);
        current = [];
      }
    });
    if (current.length > 0) {
      throw new Error(
        `Sketch "${this.name}" is not made of closed loops: the last loop doesn't return to its ` +
          'first point.',
      );
    }
    loops.forEach((loop, i) => {
      const problem = simplePolygonProblem(loop);
      if (problem) throw new Error(`Sketch "${this.name}" loop ${i} isn't simple: it ${problem}`);
    });
    return loops;
  }

  render(): FreeCADObject {
    const shapeFilename = `${this.name}.Shape.brp`;
    const brep = buildWiresBrep(
      this.getProfileLoops().map((loop) => loop.map((p) => ({ x: p.x, y: p.y, z: 0 }))),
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
 * Current scope (docs/implementation-strategy.md): one `pad()` first, then any number of
 * `pocket()`s, each feature building on the previous one (`BaseFeature`) and becoming the new
 * `Tip`. FreeCAD never recomputes on open, so each feature's resulting solid is written here,
 * without a boolean kernel; that only works for the shapes `CutPrism` (src/brep/cut-prism.ts)
 * can build directly:
 * - every pocket sketch is on the same standard plane as the pad's (any offset), so all cuts run
 *   along the pad's axis;
 * - each pocket loop lies strictly inside the pad's outline and shares no point with any other
 *   cut (a pad's inner loops, earlier pockets, or the same sketch's other loops);
 * - each cut reaches the solid's top or bottom face (a hole or a recess, never an enclosed void).
 * Anything else throws instead of writing a file whose stored shape is wrong.
 */
export class Body implements ObjectBuilder {
  private readonly groupMembers: string[] = [];
  private tipName: string | undefined;
  private tipShapeBrep: string | undefined;
  /** The current solid (pad plus pockets so far), in the pad sketch plane's frame. */
  private solid: (CutPrism & { readonly plane: StandardPlaneName }) | undefined;

  constructor(
    private readonly context: DocumentContext,
    readonly name: string,
    private readonly originNames: OriginNames,
    private readonly label: string,
  ) {
    context.registerObject(this);
  }

  /** Starts a new sketch attached to one of this Body's standard planes (`'XY_Plane'`,
   * `'XZ_Plane'`, or `'YZ_Plane'`), optionally shifted along the plane's normal (`offset`). Add
   * geometry to the returned `Sketch` (e.g. `addRectangle`) before passing it to `pad()` or
   * `pocket()`. */
  newSketch(plane: StandardPlaneName, options: NewSketchOptions = {}): Sketch {
    const offset = options.offset ?? 0;
    if (!Number.isFinite(offset)) {
      throw new RangeError(`Sketch offset must be a finite number (got ${offset})`);
    }
    const name = this.context.allocateName(options.name, 'Sketch');
    const sketch = new Sketch(name, options.label ?? name, plane, this.originNames[plane], offset);
    this.context.registerObject(sketch);
    this.groupMembers.push(name);
    return sketch;
  }

  /** Extrudes `sketch`'s profile by `options.length` along the sketch plane's normal, adding a
   * `PartDesign::Pad` to this Body and making it the Body's new `Tip`. The sketch's largest loop
   * is the outline; any other loops must lie strictly inside it, not touching each other, and
   * become through-holes. The pad must be the Body's first feature. */
  pad(sketch: Sketch, options: PadOptions): string {
    if (this.solid) {
      throw new Error(
        `Body "${this.name}" already has a Pad. Only one Pad per Body is supported, as its ` +
          'first feature; add cuts with pocket() — see docs/implementation-strategy.md.',
      );
    }
    this.checkOwnSketch(sketch);
    if (!(options.length > 0)) {
      throw new RangeError(`Pad length must be positive (got ${options.length})`);
    }

    const loops = sketch.getProfileLoops();
    const outerIndex = loops.reduce(
      (best, loop, i) =>
        Math.abs(signedArea(loop)) > Math.abs(signedArea(loops[best]!)) ? i : best,
      0,
    );
    const solid = {
      plane: sketch.plane,
      frame: STANDARD_PLANE_PLACEMENTS[sketch.plane],
      outer: loops[outerIndex]!,
      bottom: sketch.offset,
      top: sketch.offset + options.length,
      cuts: loops
        .filter((_, i) => i !== outerIndex)
        .map((loop) => ({ loop, from: -Infinity, to: Infinity })),
    };
    const brep = this.buildSolid(solid, `Can't pad sketch "${sketch.name}"`);

    const name = this.context.allocateName(options.name, 'Pad');
    this.addFeature(name, 'PartDesign::Pad', brep, [
      { name: 'Label', value: { kind: 'App::PropertyString', value: options.label ?? name } },
      { name: 'Profile', value: { kind: 'App::PropertyLinkSub', object: sketch.name } },
      { name: 'Length', value: { kind: 'App::PropertyLength', value: options.length } },
      { name: 'Type', value: { kind: 'App::PropertyEnumeration', value: 0 } }, // Length
      { name: 'Midplane', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'Reversed', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'BaseFeature', value: { kind: 'App::PropertyLink', value: '' } },
    ]);
    this.solid = solid;
    return name;
  }

  /** Cuts `sketch`'s loops out of the Body's solid, from the sketch plane against its normal —
   * `length` deep, or `throughAll` — adding a `PartDesign::Pocket` that builds on the current
   * `Tip` and becomes the new one. See the class doc comment for which pockets are supported. */
  pocket(sketch: Sketch, options: PocketOptions): string {
    if (!this.solid) {
      throw new Error(`Body "${this.name}" has nothing to pocket yet: pad() a sketch first`);
    }
    this.checkOwnSketch(sketch);
    if (sketch.plane !== this.solid.plane) {
      throw new Error(
        `Can't pocket sketch "${sketch.name}" on ${sketch.plane}: pockets must be sketched on ` +
          `the same plane as the Body's pad (${this.solid.plane}), at any offset`,
      );
    }
    const throughAll = options.throughAll === true;
    if (throughAll === (options.length !== undefined)) {
      throw new Error('Pass exactly one of pocket length and throughAll');
    }
    if (!throughAll && !(options.length! > 0)) {
      throw new RangeError(`Pocket length must be positive (got ${options.length})`);
    }

    const to = sketch.offset;
    const from = throughAll ? -Infinity : to - options.length!;
    const cuts: PrismCut[] = sketch.getProfileLoops().map((loop) => ({ loop, from, to }));
    const solid = { ...this.solid, cuts: [...this.solid.cuts, ...cuts] };
    const brep = this.buildSolid(solid, `Can't pocket sketch "${sketch.name}"`);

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
    this.solid = solid;
    return name;
  }

  private checkOwnSketch(sketch: Sketch): void {
    if (!this.groupMembers.includes(sketch.name)) {
      throw new Error(`Sketch "${sketch.name}" doesn't belong to Body "${this.name}"`);
    }
  }

  private buildSolid(solid: CutPrism, context: string): string {
    try {
      return buildCutPrismBrep(solid);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new RangeError(`${context}: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }

  /** Registers a feature object (its Shape is the Body's solid after it) and makes it the Tip.
   * Only the Tip is visible, as in FreeCAD, so Visibility is decided at render time. */
  private addFeature(
    name: string,
    type: string,
    brep: string,
    properties: readonly PropertyField[],
  ): void {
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
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: IDENTITY_PLACEMENT } },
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
          ? [{ filename: shapeFilename, content: this.tipShapeBrep }]
          : [],
    };
  }
}
