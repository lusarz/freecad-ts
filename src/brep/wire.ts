import type { Placement } from '../math/placement.js';
import type { Vector3 } from '../math/vector3.js';
import { formatLocationEntry, real15 } from './format.js';

/**
 * Builds the OCCT ASCII BRep text for a closed planar polygon as a loose `Wire` — no `Face`, no
 * `Surface`, matching exactly what a real `Sketcher::SketchObject`'s `Shape` property contains
 * (confirmed by reading `Sketch.Shape.brp` out of `docs/samples/Test.FCStd` directly — see
 * docs/geometry-and-brep.md): a sketch's shape is just its edge/vertex geometry, with no face —
 * it's the *consumer* of the sketch (e.g. a `PartDesign::Pad`) that interprets the closed loop as
 * a profile and builds an actual face/solid from it.
 *
 * `points` are in the sketch's own LOCAL (unplaced) frame — e.g. `{x, y, z: 0}` for a 2D sketch —
 * exactly like `box.ts`: geometry stays local, and the object's `Placement` (the attached plane's
 * placement, for a sketch) is applied via a single `Locations` entry.
 */
export function buildWireBrep(points: readonly Vector3[], placement: Placement): string {
  const n = points.length;
  if (n < 2) {
    throw new RangeError(`A wire needs at least 2 points (got ${n})`);
  }

  const builder = new WireBuilder();
  const vertexIds = points.map((p) => builder.addVertex(p));

  const edgeIds = points.map((p, i) => {
    const next = points[(i + 1) % n]!;
    const vec = { x: next.x - p.x, y: next.y - p.y, z: next.z - p.z };
    const len = Math.sqrt(vec.x * vec.x + vec.y * vec.y + vec.z * vec.z);
    if (!(len > 0)) {
      throw new RangeError(`Wire has a zero-length segment at point ${i}`);
    }
    const dir = { x: vec.x / len, y: vec.y / len, z: vec.z / len };
    return builder.addEdge(p, dir, len, vertexIds[i]!, vertexIds[(i + 1) % n]!);
  });

  const wireId = builder.addWire(edgeIds);
  return builder.render(wireId, placement);
}

/** Minimal version of `PrismBuilder` (see `prism.ts`) for a loose wire: no surfaces, no pcurves,
 * just vertices + 3D-line edges + one closed wire. */
class WireBuilder {
  private readonly curves: string[] = [];
  private readonly tshapes: string[] = [];

  addVertex(point: Vector3): number {
    this.tshapes.push(
      `Ve\n0.000000100000000\n${real15(point.x)} ${real15(point.y)} ${real15(point.z)}\n0 0\n\n0101101\n*`,
    );
    return this.tshapes.length;
  }

  addEdge(
    point: Vector3,
    dir: Vector3,
    len: number,
    startVertex: number,
    endVertex: number,
  ): number {
    this.curves.push(
      `1 ${real15(point.x)} ${real15(point.y)} ${real15(point.z)} ${real15(dir.x)} ${real15(dir.y)} ${real15(dir.z)} `,
    );
    this.tshapes.push(
      `Ed\n ${real15(1e-7)} 1 1 0\n1  ${this.curves.length} 0 ${real15(0)} ${real15(len)}\n0\n\n0101000\n` +
        `-${this.position(endVertex)} 0 +${this.position(startVertex)} 0 *`,
    );
    return this.tshapes.length;
  }

  addWire(edges: readonly number[]): number {
    const refs = edges.map((e) => `+${this.position(e)} 0`).join(' ');
    this.tshapes.push(`Wi\n\n0101100\n${refs} *`);
    return this.tshapes.length;
  }

  /** See `PrismBuilder.position`'s doc comment (prism.ts) — same backward-counting convention. */
  private position(writeOrderIndex: number): number {
    return this.tshapes.length - writeOrderIndex + 1;
  }

  render(rootWire: number, placement: Placement): string {
    const lines = [
      '\nCASCADE Topology V1, (c) Matra-Datavision',
      'Locations 1',
      formatLocationEntry(placement).trimEnd(),
      'Curve2ds 0',
      `Curves ${this.curves.length}`,
      ...this.curves,
      'Polygon3D 0',
      'PolygonOnTriangulations 0',
      'Surfaces 0',
      'Triangulations 0',
      '',
      `TShapes ${this.tshapes.length}`,
      ...this.tshapes,
      '',
      `+${this.position(rootWire)} 1`,
    ];
    return lines.join('\n');
  }
}
