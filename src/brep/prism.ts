import type { Vector3 } from '../math/vector3.js';
import { real15, real17 } from './format.js';

/**
 * Builds the complete OCCT ASCII BRep text for a general right prism: an N-sided planar polygon
 * (`baseVertices`, N >= 3, straight edges only — see docs/implementation-strategy.md's sketch
 * scoping decision) extruded by a fixed 3D vector (`extrude`).
 *
 * Unlike `box.ts` (literally templated off a real FreeCAD file), this is derived from first
 * principles using the same record grammar that templating `box.ts` and reading
 * `Sketch.Shape.brp`/`Pad.Shape.brp` taught us (see docs/geometry-and-brep.md) — there is no real
 * file to template for an arbitrary N-sided prism, so this generalizes that grammar directly
 * instead. It deliberately picks a *simpler* orientation convention than real FreeCAD output:
 * every face's stored plane normal is its true outward direction and every `Shell`/`Face`
 * reference uses forward (`+`) orientation — real FreeCAD's own box BRep instead stores some
 * plane normals inward and compensates with `-` references at the `Shell` level (also valid,
 * just a style choice, not a format requirement). Verified in `tests/brep/prism.test.ts` by
 * checking face-normal consistency and outward-pointing-ness numerically, since there's no real
 * file to byte-diff against for the general case.
 *
 * `baseVertices` are used AS GIVEN — already in whatever final coordinate frame the solid should
 * end up in (e.g. body-space for a `PartDesign::Pad`, which always bakes its sketch plane's
 * placement directly into its geometry rather than via a BRep `Location` — see
 * docs/geometry-and-brep.md on why Pad differs from Box here). This function always emits a
 * single identity `Locations` entry; callers that need a `Locations`-based placement (the way
 * `box.ts` does) should transform their input points themselves instead.
 */
export function buildPrismBrep(baseVertices: readonly Vector3[], extrude: Vector3): string {
  const n = baseVertices.length;
  if (n < 3) {
    throw new RangeError(`A prism's base polygon needs at least 3 vertices (got ${n})`);
  }
  const extrudeLen = length(extrude);
  if (!(extrudeLen > 0)) {
    throw new RangeError('The extrusion vector must have a positive length');
  }
  const extrudeDir = scale(extrude, 1 / extrudeLen);
  const top = baseVertices.map((v) => add(v, extrude));

  const edgeDirs = baseVertices.map((v, i) => {
    const next = baseVertices[(i + 1) % n]!;
    const vec = subtract(next, v);
    const len = length(vec);
    if (!(len > 0)) {
      throw new RangeError(`Base polygon has a zero-length edge at vertex ${i}`);
    }
    return { vec, len, dir: scale(vec, 1 / len) };
  });

  const builder = new PrismBuilder();

  // --- Surfaces: n side planes + bottom cap + top cap ---
  const sideSurfaces = baseVertices.map((v, i) => {
    const normal = normalize(cross(edgeDirs[i]!.dir, extrudeDir));
    return builder.addPlane(v, normal, edgeDirs[i]!.dir, extrudeDir);
  });
  const capUDir = edgeDirs[0]!.dir;
  const bottomNormal = scale(extrudeDir, -1);
  const bottomSurface = builder.addPlane(
    baseVertices[0]!,
    bottomNormal,
    capUDir,
    cross(bottomNormal, capUDir),
  );
  const topSurface = builder.addPlane(top[0]!, extrudeDir, capUDir, cross(extrudeDir, capUDir));

  // --- Vertices ---
  const bottomVertexIds = baseVertices.map((v) => builder.addVertex(v));
  const topVertexIds = top.map((v) => builder.addVertex(v));

  // --- Edges (curve + pcurves computed generically via plane projection) ---
  const bottomEdgeIds = baseVertices.map((v, i) =>
    builder.addEdge({
      point: v,
      dir: edgeDirs[i]!.dir,
      len: edgeDirs[i]!.len,
      startVertex: bottomVertexIds[i]!,
      endVertex: bottomVertexIds[(i + 1) % n]!,
      faces: [sideSurfaces[i]!, bottomSurface],
    }),
  );
  const topEdgeIds = top.map((v, i) =>
    builder.addEdge({
      point: v,
      dir: edgeDirs[i]!.dir,
      len: edgeDirs[i]!.len,
      startVertex: topVertexIds[i]!,
      endVertex: topVertexIds[(i + 1) % n]!,
      faces: [sideSurfaces[i]!, topSurface],
    }),
  );
  const verticalEdgeIds = baseVertices.map((v, i) =>
    builder.addEdge({
      point: v,
      dir: extrudeDir,
      len: extrudeLen,
      startVertex: bottomVertexIds[i]!,
      endVertex: topVertexIds[i]!,
      faces: [sideSurfaces[i]!, sideSurfaces[(i - 1 + n) % n]!],
    }),
  );

  // --- Side wires + faces ---
  const sideFaceIds = baseVertices.map((_, i) => {
    const wire = builder.addWire([
      { edge: bottomEdgeIds[i]!, forward: true },
      { edge: verticalEdgeIds[(i + 1) % n]!, forward: true },
      { edge: topEdgeIds[i]!, forward: false },
      { edge: verticalEdgeIds[i]!, forward: false },
    ]);
    return builder.addFace(sideSurfaces[i]!, wire);
  });

  // --- Bottom cap (reverse traversal — see module doc comment) ---
  const bottomWire = builder.addWire(
    [...bottomEdgeIds].reverse().map((edge) => ({ edge, forward: false })),
  );
  const bottomFaceId = builder.addFace(bottomSurface, bottomWire);

  // --- Top cap (forward traversal) ---
  const topWire = builder.addWire(topEdgeIds.map((edge) => ({ edge, forward: true })));
  const topFaceId = builder.addFace(topSurface, topWire);

  const shellId = builder.addShell([...sideFaceIds, bottomFaceId, topFaceId]);
  const solidId = builder.addSolid(shellId);

  return builder.render(solidId);
}

// ---- small vector helpers (kept local — this is the only module that needs 3D cross/dot/etc.) ----

function add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function subtract(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function scale(a: Vector3, s: number): Vector3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function cross(a: Vector3, b: Vector3): Vector3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function length(a: Vector3): number {
  return Math.sqrt(dot(a, a));
}
function normalize(a: Vector3): Vector3 {
  return scale(a, 1 / length(a));
}

interface PlaneRef {
  readonly index: number;
  readonly point: Vector3;
  readonly uDir: Vector3;
  readonly vDir: Vector3;
}

interface EdgeSpec {
  readonly point: Vector3;
  readonly dir: Vector3;
  readonly len: number;
  readonly startVertex: number;
  readonly endVertex: number;
  readonly faces: readonly [PlaneRef, PlaneRef];
}

interface WireEdgeRef {
  readonly edge: number;
  readonly forward: boolean;
}

/** Accumulates `.brp` records (curves/surfaces/geometry/topology) and renders the final text.
 * Internal to prism.ts — see `buildPrismBrep`'s doc comment for the overall approach. */
class PrismBuilder {
  private readonly curve2ds: string[] = [];
  private readonly curves: string[] = [];
  private readonly surfaces: string[] = [];
  private readonly tshapes: string[] = [];

  addPlane(point: Vector3, normal: Vector3, uDir: Vector3, vDir: Vector3): PlaneRef {
    this.surfaces.push(`1 ${point3(point)} ${dir3(normal)} ${dir3(uDir)} ${dir3(vDir)} `);
    return { index: this.surfaces.length, point, uDir, vDir };
  }

  addVertex(point: Vector3): number {
    this.tshapes.push(`Ve\n0.000000100000000\n${vertexPoint3(point)}\n0 0\n\n0101101\n*`);
    return this.tshapes.length;
  }

  /** Adds a 3D line curve + its edge record (with pcurve representations on both bordering
   * faces, computed generically by projecting onto each face's (point, uDir, vDir) basis — see
   * the module doc comment). Returns the edge's TShape position (1-based, write order). */
  addEdge(spec: EdgeSpec): number {
    this.curves.push(`1 ${point3(spec.point)} ${dir3(spec.dir)} `);
    const curveIndex = this.curves.length;

    const pcurveLines = spec.faces.map((face) => {
      const [u0, v0] = projectPoint(spec.point, face);
      const [du, dv] = projectDirection(spec.dir, face);
      this.curve2ds.push(`1 ${real17(u0)} ${real17(v0)} ${real17(du)} ${real17(dv)} `);
      return `2  ${this.curve2ds.length} ${face.index} 0 ${real15(0)} ${real15(spec.len)}`;
    });

    this.tshapes.push(
      `Ed\n ${real15(1e-7)} 1 1 0\n` +
        `1  ${curveIndex} 0 ${real15(0)} ${real15(spec.len)}\n` +
        `${pcurveLines.join('\n')}\n0\n\n0101000\n` +
        `-${this.position(spec.endVertex)} 0 +${this.position(spec.startVertex)} 0 *`,
    );
    return this.tshapes.length;
  }

  addWire(edges: readonly WireEdgeRef[]): number {
    const refs = edges.map((e) => `${e.forward ? '+' : '-'}${this.position(e.edge)} 0`).join(' ');
    this.tshapes.push(`Wi\n\n0101100\n${refs} *`);
    return this.tshapes.length;
  }

  addFace(surface: PlaneRef, wire: number): number {
    this.tshapes.push(
      `Fa\n0  ${real15(1e-7)} ${surface.index} 0\n\n0101000\n+${this.position(wire)} 0 *`,
    );
    return this.tshapes.length;
  }

  addShell(faces: readonly number[]): number {
    const refs = faces.map((f) => `+${this.position(f)} 0`).join(' ');
    this.tshapes.push(`Sh\n\n0101100\n${refs} *`);
    return this.tshapes.length;
  }

  addSolid(shell: number): number {
    this.tshapes.push(`So\n\n1100000\n+${this.position(shell)} 0 *`);
    return this.tshapes.length;
  }

  /** Converts a 1-based write-order position into the backward-counting index the `.brp` format
   * actually uses once the final record count is known — see docs/geometry-and-brep.md /
   * box-template.ts's doc comment for how this convention was discovered. */
  private position(writeOrderIndex: number): number {
    return this.tshapes.length - writeOrderIndex + 1;
  }

  render(rootSolid: number): string {
    const lines = [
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
      `TShapes ${this.tshapes.length}`,
      ...this.tshapes,
      '',
      `+${this.position(rootSolid)} 1`,
    ];
    return lines.join('\n');
  }
}

function point3(p: Vector3): string {
  return `${real15(p.x)} ${real15(p.y)} ${real15(p.z)}`;
}
function vertexPoint3(p: Vector3): string {
  return `${real15(p.x)} ${real15(p.y)} ${real15(p.z)}`;
}
function dir3(p: Vector3): string {
  return `${real15(p.x)} ${real15(p.y)} ${real15(p.z)}`;
}

function projectPoint(point: Vector3, plane: PlaneRef): readonly [number, number] {
  const rel = subtract(point, plane.point);
  return [dot(rel, plane.uDir), dot(rel, plane.vDir)];
}
function projectDirection(direction: Vector3, plane: PlaneRef): readonly [number, number] {
  return [dot(direction, plane.uDir), dot(direction, plane.vDir)];
}
