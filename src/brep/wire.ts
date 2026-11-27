import { segmentStart, type PathSegment } from '../math/path.js';
import type { Placement } from '../math/placement.js';
import type { Vector3 } from '../math/vector3.js';
import { formatLocationEntry, real15, TShapeTable } from './format.js';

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
  return buildWiresBrep([points], placement);
}

/**
 * Like `buildWireBrep`, for a sketch made of several closed loops: one wire per loop, gathered
 * into a `Compound` — what a real FreeCAD 1.1.4 sketch with two loops stores (`Co` record, flags
 * `1100000`, written after the wires). A single loop is written as a bare wire, exactly as
 * `buildWireBrep` does.
 *
 * A loop is either a closed polygon (points, as for `buildWireBrep`) or a full circle in the
 * sketch's XY plane (`center`, `radius`): one closed circle edge (curve type 2, axis +Z, x +X,
 * from and to one vertex at angle 0) in its own wire, as in a real FreeCAD 1.1.4 sketch circle —
 * or a closed path of lines and arcs in the sketch's XY plane (`segments`, see `path.ts`): an arc
 * is a circle curve with a parameter range (always counter-clockwise; a clockwise arc is used
 * reversed in the wire), as in a real FreeCAD 1.1.4 rounded corner.
 */
export function buildWiresBrep(
  loops: readonly (
    | readonly Vector3[]
    | { readonly center: Vector3; readonly radius: number }
    | { readonly segments: readonly PathSegment[] }
  )[],
  placement: Placement,
): string {
  if (loops.length === 0) {
    throw new RangeError('A sketch shape needs at least one loop');
  }
  const builder = new WireBuilder();
  const wireIds = loops.map((loop) => {
    if ('segments' in loop) {
      const segments = loop.segments;
      const n = segments.length;
      const vertexIds = segments.map((s) => {
        const p = segmentStart(s);
        return builder.addVertex({ x: p.x, y: p.y, z: 0 });
      });
      const uses = segments.map((s, i) => {
        const [startV, endV] = [vertexIds[i]!, vertexIds[(i + 1) % n]!];
        if (s.kind === 'line') {
          const len = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
          if (!(len > 0)) throw new RangeError(`Wire has a zero-length segment at ${i}`);
          const dir = { x: (s.end.x - s.start.x) / len, y: (s.end.y - s.start.y) / len, z: 0 };
          const edge = builder.addEdge({ ...s.start, z: 0 }, dir, len, startV, endV);
          return { edge, forward: true };
        }
        const counterClockwise = s.to > s.from;
        const edge = builder.addArcEdge(
          { ...s.center, z: 0 },
          s.radius,
          Math.min(s.from, s.to),
          Math.max(s.from, s.to),
          counterClockwise ? startV : endV,
          counterClockwise ? endV : startV,
        );
        return { edge, forward: counterClockwise };
      });
      return builder.addWire(uses);
    }
    if ('radius' in loop) {
      const { center, radius } = loop;
      if (!(radius > 0)) throw new RangeError(`A circle needs a positive radius (got ${radius})`);
      const vertex = builder.addVertex({ x: center.x + radius, y: center.y, z: center.z });
      return builder.addWire([
        { edge: builder.addCircleEdge(center, radius, vertex), forward: true },
      ]);
    }
    const points = loop;
    const n = points.length;
    if (n < 2) {
      throw new RangeError(`A wire needs at least 2 points (got ${n})`);
    }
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
    return builder.addWire(edgeIds.map((edge) => ({ edge, forward: true })));
  });
  const root = wireIds.length === 1 ? wireIds[0]! : builder.addCompound(wireIds);
  return builder.render(root, placement);
}

/** Minimal version of `solid.ts`'s builder for loose wires: no surfaces, no pcurves, just
 * vertices + line/circle/arc edges + closed wires (+ a compound when there are several). */
class WireBuilder {
  private readonly curves: string[] = [];
  private readonly tshapes = new TShapeTable();

  addVertex(point: Vector3): number {
    return this.tshapes.add(
      () =>
        `Ve\n0.000000100000000\n${real15(point.x)} ${real15(point.y)} ${real15(point.z)}\n0 0\n\n0101101\n*`,
    );
  }

  addCircleEdge(center: Vector3, radius: number, vertex: number): number {
    const c = `${real15(center.x)} ${real15(center.y)} ${real15(center.z)}`;
    this.curves.push(
      `2 ${c} ${real15(0)} ${real15(0)} ${real15(1)} ${real15(1)} ${real15(0)} ${real15(0)} ${real15(0)} ${real15(1)} ${real15(0)} ${real15(radius)}`,
    );
    const curveIndex = this.curves.length;
    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(1e-7)} 1 1 0\n1  ${curveIndex} 0 ${real15(0)} ${real15(2 * Math.PI)}\n0\n\n0101100\n` +
        `+${ref(vertex)} 0 -${ref(vertex)} 0 *`,
    );
  }

  /** An arc: the circle curve (axis +Z, x +X) between parameters `from` < `to`, from vertex
   * `start` (at `from`) to `end` (at `to`). */
  addArcEdge(
    center: Vector3,
    radius: number,
    from: number,
    to: number,
    start: number,
    end: number,
  ): number {
    const c = `${real15(center.x)} ${real15(center.y)} ${real15(center.z)}`;
    this.curves.push(
      `2 ${c} ${real15(0)} ${real15(0)} ${real15(1)} ${real15(1)} ${real15(0)} ${real15(0)} ${real15(0)} ${real15(1)} ${real15(0)} ${real15(radius)}`,
    );
    const curveIndex = this.curves.length;
    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(1e-7)} 1 1 0\n1  ${curveIndex} 0 ${real15(from)} ${real15(to)}\n0\n\n0101000\n` +
        `-${ref(end)} 0 +${ref(start)} 0 *`,
    );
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
    const curveIndex = this.curves.length;
    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(1e-7)} 1 1 0\n1  ${curveIndex} 0 ${real15(0)} ${real15(len)}\n0\n\n0101000\n` +
        `-${ref(endVertex)} 0 +${ref(startVertex)} 0 *`,
    );
  }

  addWire(edges: readonly { edge: number; forward: boolean }[]): number {
    return this.tshapes.add(
      (ref) =>
        `Wi\n\n0101100\n${edges.map((e) => `${e.forward ? '+' : '-'}${ref(e.edge)} 0`).join(' ')} *`,
    );
  }

  addCompound(children: readonly number[]): number {
    return this.tshapes.add(
      (ref) => `Co\n\n1100000\n${children.map((c) => `+${ref(c)} 0`).join(' ')} *`,
    );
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
      `TShapes ${this.tshapes.count}`,
      ...this.tshapes.render(),
      '',
      `+${this.tshapes.ref(rootWire)} 1`,
    ];
    return lines.join('\n');
  }
}
