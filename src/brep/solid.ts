import { add, cross, dot, length, normalize, scale, subtract, type Vector3 } from '../math/vector3.js';
import { real15, real17, TShapeTable } from './format.js';

/**
 * A face's underlying surface. Its natural normal must point OUT of the solid: every face is
 * written forward, and so is the shell (see `buildSolidBrep`).
 *
 * - `plane`: through `origin`, outward `normal`; parameters (u, v) along `xDir` and
 *   `normal x xDir`.
 * - `cylinder`: axis through `origin` along `axis`, parameters u = angle from `xDir`, v = distance
 *   along `axis`. With `normalTowardAxis: false` the frame is direct (y = axis x xDir) and the
 *   natural normal points away from the axis — a round pad's outside. With `true` it's indirect
 *   (y = xDir x axis) and the normal points at the axis — a round hole's wall. Real FreeCAD writes
 *   indirect cylinder frames too (`Pad001.Shape.brp` of a padded circle, FreeCAD 1.1.4).
 */
export type SolidSurface =
  | {
      readonly kind: 'plane';
      readonly origin: Vector3;
      readonly normal: Vector3;
      readonly xDir: Vector3;
    }
  | {
      readonly kind: 'cylinder';
      readonly origin: Vector3;
      readonly axis: Vector3;
      readonly xDir: Vector3;
      readonly radius: number;
      readonly normalTowardAxis: boolean;
    };

/**
 * An edge. A `line` runs from vertex `start` to vertex `end`. A `circle` is closed, starting and
 * ending at `vertex` (which must be `center + radius * xDir`), parameterized like OCCT's `gp_Ax2`
 * circle: `center + radius * (cos t * xDir + sin t * (axis x xDir))`, t in [0, 2pi]. An `arc` is
 * part of such a circle, t in [`from`, `to`] (`from < to`), from vertex `start` (at `from`) to
 * vertex `end` (at `to`) — written like a real FreeCAD 1.1.4 rounded corner: the full circle curve
 * with a parameter range.
 */
export type SolidEdge =
  | { readonly kind: 'line'; readonly start: number; readonly end: number }
  | {
      readonly kind: 'circle';
      readonly vertex: number;
      readonly center: Vector3;
      readonly axis: Vector3;
      readonly xDir: Vector3;
      readonly radius: number;
    }
  | {
      readonly kind: 'arc';
      readonly start: number;
      readonly end: number;
      readonly from: number;
      readonly to: number;
      readonly center: Vector3;
      readonly axis: Vector3;
      readonly xDir: Vector3;
      readonly radius: number;
    };

/** An edge in a wire, forward = along the edge's own direction. */
export interface SolidEdgeUse {
  readonly edge: number;
  readonly forward: boolean;
}

/** A face: a surface and its wires (outer first, then holes), each a closed chain of edges. */
export interface SolidFace {
  readonly surface: SolidSurface;
  readonly wires: readonly (readonly SolidEdgeUse[])[];
}

const TOLERANCE = 1e-7;
const TWO_PI = 2 * Math.PI;

/**
 * Builds the OCCT ASCII BRep text for a closed solid bounded by planes and cylinders, with line
 * and full-circle edges: one `Solid` of one `Shell`. The caller gives explicit topology, with
 * every wire oriented so the face's material is on its left seen from the outward normal (outer
 * wires counter-clockwise, holes clockwise; on a cylinder, counter-clockwise in (u, v)).
 *
 * Extends the record grammar `polyhedron.ts` was derived with, using what a real FreeCAD 1.1.4
 * padded circle and plate-with-hole showed (docs/geometry-and-brep.md, "Circles"):
 * - circle curves (type 2: centre, axis, x, y, radius) and cylinder surfaces (type 2: origin,
 *   axis, x, y, radius);
 * - a cylinder's wall is one face bounded by its two circles and a *seam*: a line edge along the
 *   cylinder at u = 0, used twice by that face (once each way) and carrying two pcurves in one
 *   `3  c1 c2CN surface location first last` record — the first for its forward use, at u = 2pi,
 *   the second for its reversed use, at u = 0 (for a seam running towards +v);
 * - circles get a pcurve on the cylinder (the line v = height); like real FreeCAD, no pcurves are
 *   written for circles on planes, OCCT computes those. Line edges on planes keep theirs.
 * Unlike real FreeCAD, nothing is shared through `Locations` and nothing is written reversed
 * except edges in wires.
 *
 * Checked before writing (throws otherwise): every edge is used exactly twice, once each way (a
 * closed, consistently oriented shell); every edge lies on the surfaces of the faces using it,
 * with the circle/cylinder parameterizations agreeing; a line on a cylinder is a seam.
 */
export function buildSolidBrep(
  vertices: readonly Vector3[],
  edges: readonly SolidEdge[],
  faces: readonly SolidFace[],
): string {
  checkVertexIndices(vertices, edges);
  const uses = edgeUses(edges, faces);
  const builder = new SolidBrepBuilder();
  const surfaces = faces.map((face) => builder.addSurface(face.surface));

  // --- Vertices, in first-use order ---
  const vertexIds = new Map<number, number>();
  const vertexId = (v: number): number => {
    let id = vertexIds.get(v);
    if (id === undefined) {
      id = builder.addVertex(vertices[v]!);
      vertexIds.set(v, id);
    }
    return id;
  };

  // --- Edges with their pcurves ---
  const context: EdgeContext = { builder, vertices, surfaces, uses, uRange: cylinderURanges(edges, faces), vertexId };
  const edgeIds = edges.map((edge, e) =>
    edge.kind === 'line' ? writeLineEdge(context, edge, e) : writeCurvedEdge(context, edge, e),
  );

  const faceIds = faces.map((face, f) =>
    builder.addFace(
      surfaces[f]!,
      face.wires.map((wire) =>
        builder.addWire(wire.map((use) => ({ edge: edgeIds[use.edge]!, forward: use.forward }))),
      ),
    ),
  );
  return builder.render(builder.addSolid(builder.addShell(faceIds)));
}

/** Every edge's vertices must exist (checked first: the edge checks read their points). */
function checkVertexIndices(vertices: readonly Vector3[], edges: readonly SolidEdge[]): void {
  edges.forEach((edge, e) => {
    for (const v of edge.kind === 'circle' ? [edge.vertex] : [edge.start, edge.end]) {
      if (!vertices[v]) throw new RangeError(`Edge ${e} uses missing vertex ${v}`);
    }
  });
}

/** Who uses an edge: which face, and which way. */
interface EdgeUseBy {
  readonly face: number;
  readonly forward: boolean;
}

/** Each edge's uses, checking it is used exactly twice, in opposite directions. */
function edgeUses(edges: readonly SolidEdge[], faces: readonly SolidFace[]): EdgeUseBy[][] {
  const uses = edges.map(() => [] as EdgeUseBy[]);
  faces.forEach((face, f) => {
    for (const wire of face.wires) {
      for (const use of wire) {
        const list = uses[use.edge];
        if (!list) throw new RangeError(`Face ${f} uses missing edge ${use.edge}`);
        list.push({ face: f, forward: use.forward });
      }
    }
  });
  uses.forEach((list, e) => {
    if (list.length !== 2 || list[0]!.forward === list[1]!.forward) {
      throw new RangeError(
        `Edge ${e} must be used exactly twice, once in each direction (it is used ` +
          `${list.map((u) => `${u.forward ? '+' : '-'} by face ${u.face}`).join(', ') || 'never'})`,
      );
    }
  });
  return uses;
}

/** Each cylinder face's u-range, from its circle/arc edges (whose parameter is u there). */
function cylinderURanges(edges: readonly SolidEdge[], faces: readonly SolidFace[]): { lo: number; hi: number }[] {
  return faces.map((face) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const wire of face.wires) {
      for (const use of wire) {
        const edge = edges[use.edge]!;
        if (edge.kind === 'circle') [lo, hi] = [Math.min(lo, 0), Math.max(hi, TWO_PI)];
        if (edge.kind === 'arc') [lo, hi] = [Math.min(lo, edge.from), Math.max(hi, edge.to)];
      }
    }
    return { lo, hi };
  });
}

/** What writing one edge needs. */
interface EdgeContext {
  readonly builder: SolidBrepBuilder;
  readonly vertices: readonly Vector3[];
  readonly surfaces: readonly SurfaceRef[];
  readonly uses: readonly (readonly EdgeUseBy[])[];
  readonly uRange: readonly { lo: number; hi: number }[];
  readonly vertexId: (v: number) => number;
}

/** The faces using edge e, each once. */
function facesUsing(context: EdgeContext, e: number): number[] {
  return [...new Set(context.uses[e]!.map((u) => u.face))];
}

/** A line edge with a pcurve on each of its faces: on a plane, or along a cylinder (a ruling, or
 * a seam when the face uses it twice). */
function writeLineEdge(context: EdgeContext, edge: Extract<SolidEdge, { kind: 'line' }>, e: number): number {
  const { builder, vertices, surfaces, uses } = context;
  const start = vertices[edge.start]!;
  const vec = subtract(vertices[edge.end]!, start);
  const len = length(vec);
  if (!(len > 0)) throw new RangeError(`Edge ${e} has zero length`);
  const dir = scale(vec, 1 / len);
  const pcurves = facesUsing(context, e).flatMap((f) => {
    const surface = surfaces[f]!;
    if (surface.kind === 'plane') {
      checkOnPlane(start, surface, `Edge ${e}`);
      checkOnPlane(vertices[edge.end]!, surface, `Edge ${e}`);
      return [builder.planeLinePcurve(start, dir, len, surface)];
    }
    const usesHere = uses[e]!.filter((u) => u.face === f).length;
    return [
      usesHere === 2
        ? builder.seamPcurves(start, dir, len, surface, `Edge ${e}`)
        : builder.rulingPcurve(start, dir, len, surface, context.uRange[f]!, `Edge ${e}`),
    ];
  });
  return builder.addLineEdge(start, dir, len, context.vertexId(edge.start), context.vertexId(edge.end), pcurves);
}

/** A circle or arc edge, checked against its vertices and faces; pcurves only on cylinders. */
function writeCurvedEdge(
  context: EdgeContext,
  edge: Extract<SolidEdge, { kind: 'circle' | 'arc' }>,
  e: number,
): number {
  const { builder, vertices, surfaces } = context;
  const axis = normalize(edge.axis);
  const xDir = normalize(edge.xDir);
  const yDir = cross(axis, xDir);
  const at = (t: number): Vector3 =>
    add(edge.center, scale(add(scale(xDir, Math.cos(t)), scale(yDir, Math.sin(t))), edge.radius));
  const [first, last, startVertex, endVertex] =
    edge.kind === 'arc' ? [edge.from, edge.to, edge.start, edge.end] : [0, TWO_PI, edge.vertex, edge.vertex];
  if (edge.kind === 'arc' && !(edge.to - edge.from > 0 && edge.to - edge.from < TWO_PI)) {
    throw new RangeError(`Edge ${e}: an arc needs 0 < to - from < 2pi`);
  }
  if (
    length(subtract(vertices[startVertex]!, at(first))) > TOLERANCE ||
    length(subtract(vertices[endVertex]!, at(last))) > TOLERANCE
  ) {
    throw new RangeError(`Edge ${e}: its vertices aren't the curve's points at its ends`);
  }
  const pcurves = facesUsing(context, e).flatMap((f) => {
    const surface = surfaces[f]!;
    if (surface.kind === 'plane') {
      checkOnPlane(edge.center, surface, `Edge ${e}`);
      if (Math.abs(Math.abs(dot(axis, surface.normal)) - 1) > TOLERANCE) {
        throw new RangeError(`Edge ${e}: circle isn't parallel to face ${f}'s plane`);
      }
      return []; // OCCT computes pcurves on planes; real FreeCAD doesn't store these either
    }
    return [builder.circleOnCylinderPcurve(edge.center, xDir, yDir, edge.radius, [first, last], surface, `Edge ${e}`)];
  });
  return builder.addCircleEdge(
    edge.center,
    axis,
    xDir,
    yDir,
    edge.radius,
    [first, last],
    context.vertexId(startVertex),
    context.vertexId(endVertex),
    pcurves,
  );
}

interface PlaneRef {
  readonly kind: 'plane';
  readonly index: number;
  readonly origin: Vector3;
  readonly normal: Vector3;
  readonly uDir: Vector3;
  readonly vDir: Vector3;
}
interface CylinderRef {
  readonly kind: 'cylinder';
  readonly index: number;
  readonly origin: Vector3;
  readonly axis: Vector3;
  readonly xDir: Vector3;
  readonly yDir: Vector3;
  readonly radius: number;
}
type SurfaceRef = PlaneRef | CylinderRef;

function checkOnPlane(point: Vector3, plane: PlaneRef, what: string): void {
  const distance = dot(subtract(point, plane.origin), plane.normal);
  if (Math.abs(distance) > TOLERANCE) {
    throw new RangeError(`${what} is ${distance} off its face's plane`);
  }
}

/** Accumulates `.brp` records and renders the final text. */
class SolidBrepBuilder {
  private readonly curve2ds: string[] = [];
  private readonly curves: string[] = [];
  private readonly surfaces: string[] = [];
  private readonly tshapes = new TShapeTable();

  addSurface(surface: SolidSurface): SurfaceRef {
    if (surface.kind === 'plane') {
      const normal = normalize(surface.normal);
      const uDir = normalize(surface.xDir);
      if (Math.abs(dot(normal, uDir)) > TOLERANCE) {
        throw new RangeError("A plane's xDir must be perpendicular to its normal");
      }
      const vDir = cross(normal, uDir);
      this.surfaces.push(`1 ${p3(surface.origin)} ${p3(normal)} ${p3(uDir)} ${p3(vDir)} `);
      return {
        kind: 'plane',
        index: this.surfaces.length,
        origin: surface.origin,
        normal,
        uDir,
        vDir,
      };
    }
    const axis = normalize(surface.axis);
    const xDir = normalize(surface.xDir);
    if (Math.abs(dot(axis, xDir)) > TOLERANCE) {
      throw new RangeError("A cylinder's xDir must be perpendicular to its axis");
    }
    if (!(surface.radius > 0)) throw new RangeError('A cylinder needs a positive radius');
    const yDir = surface.normalTowardAxis ? cross(xDir, axis) : cross(axis, xDir);
    this.surfaces.push(`2 ${p3(surface.origin)} ${p3(axis)} ${p3(xDir)} ${p3(yDir)} ${real15(surface.radius)}`);
    return {
      kind: 'cylinder',
      index: this.surfaces.length,
      origin: surface.origin,
      axis,
      xDir,
      yDir,
      radius: surface.radius,
    };
  }

  addVertex(point: Vector3): number {
    return this.tshapes.add(() => `Ve\n${real15(TOLERANCE)}\n${p3(point)}\n0 0\n\n0101101\n*`);
  }

  private curve2d(u: number, v: number, du: number, dv: number): number {
    this.curve2ds.push(`1 ${real17(u)} ${real17(v)} ${real17(du)} ${real17(dv)} `);
    return this.curve2ds.length;
  }

  /** A line's pcurve on a plane: its projection onto the plane's (u, v) basis. */
  planeLinePcurve(point: Vector3, dir: Vector3, len: number, plane: PlaneRef): string {
    const rel = subtract(point, plane.origin);
    const c = this.curve2d(dot(rel, plane.uDir), dot(rel, plane.vDir), dot(dir, plane.uDir), dot(dir, plane.vDir));
    return `2  ${c} ${plane.index} 0 ${real15(0)} ${real15(len)}`;
  }

  /** A seam's two pcurves (u = 2pi for its forward use, u = 0 for its reversed use, when it runs
   * towards +v; swapped when it runs towards -v). */
  seamPcurves(point: Vector3, dir: Vector3, len: number, cylinder: CylinderRef, what: string): string {
    const along = dot(dir, cylinder.axis);
    if (Math.abs(Math.abs(along) - 1) > TOLERANCE) {
      throw new RangeError(`${what} lies on a cylinder but isn't parallel to its axis`);
    }
    const rel = subtract(point, cylinder.origin);
    const v = dot(rel, cylinder.axis);
    const radial = subtract(rel, scale(cylinder.axis, v));
    if (length(subtract(radial, scale(cylinder.xDir, cylinder.radius))) > TOLERANCE) {
      throw new RangeError(`${what} isn't the cylinder's seam (at u = 0 on its surface)`);
    }
    const [forwardU, reversedU] = along > 0 ? [TWO_PI, 0] : [0, TWO_PI];
    const c1 = this.curve2d(forwardU, v, 0, along);
    const c2 = this.curve2d(reversedU, v, 0, along);
    return `3  ${c1} ${c2}CN ${cylinder.index} 0 ${real15(0)} ${real15(len)}`;
  }

  /** A circle's pcurve on a coaxial cylinder: the line v = height, u = the circle's parameter. */
  circleOnCylinderPcurve(
    center: Vector3,
    xDir: Vector3,
    yDir: Vector3,
    radius: number,
    range: readonly [number, number],
    cylinder: CylinderRef,
    what: string,
  ): string {
    const rel = subtract(center, cylinder.origin);
    const v = dot(rel, cylinder.axis);
    if (
      length(subtract(rel, scale(cylinder.axis, v))) > TOLERANCE ||
      Math.abs(radius - cylinder.radius) > TOLERANCE ||
      length(subtract(xDir, cylinder.xDir)) > TOLERANCE ||
      length(subtract(yDir, cylinder.yDir)) > TOLERANCE
    ) {
      throw new RangeError(`${what}: circle doesn't match its cylinder (same axis, radius, x and y directions needed)`);
    }
    const c = this.curve2d(0, v, 1, 0);
    return `2  ${c} ${cylinder.index} 0 ${real15(range[0])} ${real15(range[1])}`;
  }

  /** A line along a cylinder that bounds a partial cylinder face (not a seam): the pcurve
   * u = its angle, brought into the face's u-range, v running along the axis. */
  rulingPcurve(
    point: Vector3,
    dir: Vector3,
    len: number,
    cylinder: CylinderRef,
    range: { lo: number; hi: number },
    what: string,
  ): string {
    const along = dot(dir, cylinder.axis);
    if (Math.abs(Math.abs(along) - 1) > TOLERANCE) {
      throw new RangeError(`${what} lies on a cylinder but isn't parallel to its axis`);
    }
    const rel = subtract(point, cylinder.origin);
    const v = dot(rel, cylinder.axis);
    const radial = subtract(rel, scale(cylinder.axis, v));
    if (Math.abs(length(radial) - cylinder.radius) > TOLERANCE) {
      throw new RangeError(`${what} isn't on its cylinder`);
    }
    let u = Math.atan2(dot(radial, cylinder.yDir), dot(radial, cylinder.xDir));
    const slack = TOLERANCE / cylinder.radius;
    while (u < range.lo - slack) u += TWO_PI;
    while (u > range.hi + slack) u -= TWO_PI;
    if (u < range.lo - slack) {
      throw new RangeError(`${what} lies outside its cylinder face's angular range`);
    }
    const c = this.curve2d(u, v, 0, along);
    return `2  ${c} ${cylinder.index} 0 ${real15(0)} ${real15(len)}`;
  }

  addLineEdge(
    point: Vector3,
    dir: Vector3,
    len: number,
    startVertex: number,
    endVertex: number,
    pcurves: readonly string[],
  ): number {
    this.curves.push(`1 ${p3(point)} ${p3(dir)} `);
    const curve = this.curves.length;
    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(TOLERANCE)} 1 1 0\n1  ${curve} 0 ${real15(0)} ${real15(len)}\n` +
        `${pcurves.map((p) => `${p}\n`).join('')}0\n\n0101000\n` +
        `-${ref(endVertex)} 0 +${ref(startVertex)} 0 *`,
    );
  }

  addCircleEdge(
    center: Vector3,
    axis: Vector3,
    xDir: Vector3,
    yDir: Vector3,
    radius: number,
    range: readonly [number, number],
    startVertex: number,
    endVertex: number,
    pcurves: readonly string[],
  ): number {
    this.curves.push(`2 ${p3(center)} ${p3(axis)} ${p3(xDir)} ${p3(yDir)} ${real15(radius)}`);
    const curve = this.curves.length;
    // A full circle is closed (flags 0101100, one vertex both ways); an arc isn't (0101000).
    const closed = startVertex === endVertex;
    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(TOLERANCE)} 1 1 0\n1  ${curve} 0 ${real15(range[0])} ${real15(range[1])}\n` +
        `${pcurves.map((p) => `${p}\n`).join('')}0\n\n${closed ? '0101100' : '0101000'}\n` +
        (closed ? `+${ref(startVertex)} 0 -${ref(endVertex)} 0 *` : `-${ref(endVertex)} 0 +${ref(startVertex)} 0 *`),
    );
  }

  addWire(edges: readonly { edge: number; forward: boolean }[]): number {
    return this.tshapes.add(
      (ref) => `Wi\n\n0101100\n${edges.map((e) => `${e.forward ? '+' : '-'}${ref(e.edge)} 0`).join(' ')} *`,
    );
  }

  addFace(surface: SurfaceRef, wires: readonly number[]): number {
    return this.tshapes.add(
      (ref) =>
        `Fa\n0  ${real15(TOLERANCE)} ${surface.index} 0\n\n0101000\n` +
        `${wires.map((w) => `+${ref(w)} 0`).join(' ')} *`,
    );
  }

  addShell(faces: readonly number[]): number {
    return this.tshapes.add((ref) => `Sh\n\n0101100\n${faces.map((f) => `+${ref(f)} 0`).join(' ')} *`);
  }

  addSolid(shell: number): number {
    return this.tshapes.add((ref) => `So\n\n1100000\n+${ref(shell)} 0 *`);
  }

  render(rootSolid: number): string {
    return [
      '\nCASCADE Topology V1, (c) Matra-Datavision',
      'Locations 1',
      '1',
      `1.000000000000000 0.000000000000000 0.000000000000000 0.000000000000000 `,
      `0.000000000000000 1.000000000000000 0.000000000000000 0.000000000000000 `,
      `0.000000000000000 0.000000000000000 1.000000000000000 0.000000000000000 `,
      `Curve2ds ${this.curve2ds.length}`,
      ...this.curve2ds,
      `Curves ${this.curves.length}`,
      ...this.curves,
      'Polygon3D 0',
      'PolygonOnTriangulations 0',
      `Surfaces ${this.surfaces.length}`,
      ...this.surfaces,
      'Triangulations 0',
      '',
      `TShapes ${this.tshapes.count}`,
      ...this.tshapes.render(),
      '',
      `+${this.tshapes.ref(rootSolid)} 1`,
    ].join('\n');
  }
}

function p3(p: Vector3): string {
  return `${real15(p.x)} ${real15(p.y)} ${real15(p.z)}`;
}
