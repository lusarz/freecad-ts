import { buildPrismBrep } from '../brep/prism.js';
import { buildWireBrep } from '../brep/wire.js';
import {
  IDENTITY_PLACEMENT,
  transformDirection,
  transformPoint,
  type Placement,
} from '../math/placement.js';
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
}

export interface PadOptions {
  readonly name?: string;
  readonly label?: string;
  readonly length: number;
}

/**
 * A sketch being built up inside a `Body`, mirroring how you'd draw one in FreeCAD: add straight
 * edges (`addLine`, or the `addRectangle` convenience, which also emits the constraints a human
 * drawing + constraining the same rectangle would end up with — see `SketchConstraint`'s doc
 * comment, src/sketch/types.ts, for how those were grounded in a real file rather than guessed).
 *
 * Current scope (docs/implementation-strategy.md): straight edges only, and the sketch must form
 * exactly one simple closed loop (what `Body.pad()` needs) — there's no support yet for
 * disjoint/open sketches, circles/arcs, or sketches used for anything other than padding.
 */
export class Sketch implements ObjectBuilder {
  private readonly geometry: SketchLineSegment[] = [];
  private readonly constraints: SketchConstraint[] = [];

  constructor(
    readonly name: string,
    private readonly label: string,
    readonly placement: Placement,
    private readonly supportPlane: string,
  ) {}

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

  /** Returns the sketch's geometry as one ordered, closed loop of local-frame points — what
   * `Body.pad()` needs. Throws if the geometry isn't exactly one simple closed loop (each line's
   * end must meet the next line's start, in insertion order, and the last must meet the first). */
  getProfileLoop(): readonly Vector2[] {
    if (this.geometry.length === 0) {
      throw new Error(`Sketch "${this.name}" has no geometry to pad`);
    }
    const tolerance = 1e-9;
    const close = (a: Vector2, b: Vector2): boolean =>
      Math.abs(a.x - b.x) < tolerance && Math.abs(a.y - b.y) < tolerance;

    for (let i = 0; i < this.geometry.length; i++) {
      const current = this.geometry[i]!;
      const next = this.geometry[(i + 1) % this.geometry.length]!;
      if (!close(current.end, next.start)) {
        throw new Error(
          `Sketch "${this.name}" is not a single closed loop: segment ${i}'s end doesn't meet ` +
            `segment ${(i + 1) % this.geometry.length}'s start. Body.pad() needs a closed profile.`,
        );
      }
    }
    return this.geometry.map((segment) => segment.start);
  }

  render(): FreeCADObject {
    const shapeFilename = `${this.name}.Shape.brp`;
    const brep = buildWireBrep(
      this.geometry.map((segment) => ({ x: segment.start.x, y: segment.start.y, z: 0 })),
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
        value: { kind: 'App::PropertyPlacement', value: IDENTITY_PLACEMENT },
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
 * Current scope (docs/implementation-strategy.md): exactly one `Sketch` + one `pad()` call per
 * Body. Chaining a second feature onto the first (the normal PartDesign workflow of pad → sketch
 * → pad → ...) would need to boolean-fuse each new feature's solid with the previous one, which
 * isn't implemented — calling `pad()` twice throws rather than silently writing a file whose
 * `Tip` shape doesn't actually include the earlier feature.
 */
export class Body implements ObjectBuilder {
  private readonly groupMembers: string[] = [];
  private tipName: string | undefined;
  private tipShapeBrep: string | undefined;
  private padded = false;

  constructor(
    private readonly context: DocumentContext,
    readonly name: string,
    private readonly originNames: OriginNames,
    private readonly label: string,
  ) {
    context.registerObject(this);
  }

  /** Starts a new sketch attached to one of this Body's standard planes (`'XY_Plane'`,
   * `'XZ_Plane'`, or `'YZ_Plane'`). Add geometry to the returned `Sketch` (e.g. `addRectangle`)
   * before passing it to `pad()`. */
  newSketch(plane: StandardPlaneName, options: NewSketchOptions = {}): Sketch {
    const name = this.context.allocateName(options.name, 'Sketch');
    const supportPlane = this.originNames[plane];
    const sketch = new Sketch(
      name,
      options.label ?? name,
      STANDARD_PLANE_PLACEMENTS[plane],
      supportPlane,
    );
    this.context.registerObject(sketch);
    this.groupMembers.push(name);
    return sketch;
  }

  /** Extrudes `sketch`'s profile by `options.length` along the sketch plane's normal, adding a
   * `PartDesign::Pad` to this Body and making it the Body's new `Tip`. See the class doc comment
   * for why this can only be called once per Body right now. */
  pad(sketch: Sketch, options: PadOptions): string {
    if (this.padded) {
      throw new Error(
        `Body "${this.name}" already has a Pad. Chaining multiple features onto one Body ` +
          "isn't supported yet — see docs/implementation-strategy.md.",
      );
    }
    if (!(options.length > 0)) {
      throw new RangeError(`Pad length must be positive (got ${options.length})`);
    }

    const name = this.context.allocateName(options.name, 'Pad');
    const loop = sketch.getProfileLoop();
    const baseVertices = loop.map((p) =>
      transformPoint(sketch.placement, { x: p.x, y: p.y, z: 0 }),
    );
    const extrude = transformDirection(sketch.placement, { x: 0, y: 0, z: options.length });
    const brep = buildPrismBrep(baseVertices, extrude);
    const shapeFilename = `${name}.Shape.brp`;

    const properties: PropertyField[] = [
      { name: 'Label', value: { kind: 'App::PropertyString', value: options.label ?? name } },
      { name: 'Profile', value: { kind: 'App::PropertyLinkSub', object: sketch.name } },
      { name: 'Length', value: { kind: 'App::PropertyLength', value: options.length } },
      { name: 'Type', value: { kind: 'App::PropertyInteger', value: 0 } },
      { name: 'Midplane', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'Reversed', value: { kind: 'App::PropertyBool', value: false } },
      { name: 'BaseFeature', value: { kind: 'App::PropertyLink', value: '' } },
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: IDENTITY_PLACEMENT } },
      { name: 'Shape', value: { kind: 'Part::PropertyPartShape', file: shapeFilename } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: true } },
    ];

    const padObject: FreeCADObject = {
      type: 'PartDesign::Pad',
      name,
      properties,
      shapeFiles: [{ filename: shapeFilename, content: brep }],
    };
    this.context.registerObject({ name, render: () => padObject });

    this.groupMembers.push(name);
    this.tipName = name;
    this.tipShapeBrep = brep;
    this.padded = true;
    return name;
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
