import { cross, dot, length, normalize, scale, subtract, type Vector3 } from '../math/vector3.js';
import { real15, real17, TShapeTable } from './format.js';

/** One planar face of a polyhedron: its outward normal and its boundary loops, as indices into
 * the polyhedron's vertex list. `loops[0]` is the outer boundary, any others are holes. Loop
 * direction doesn't matter; the writer orients every loop from `normal`. */
export interface PolyhedronFace {
  readonly normal: Vector3;
  readonly loops: readonly (readonly number[])[];
}

/**
 * Builds the OCCT ASCII BRep text for a closed solid bounded by planar faces with straight edges:
 * one `Solid` of one `Shell`. Faces may have holes (extra wires), which is what a pocket or a
 * sketch with inner loops produces.
 *
 * Generalizes the record grammar `prism.ts` was first derived with (see that file and
 * docs/geometry-and-brep.md), with the same orientation convention: every surface's plane normal
 * is the face's true outward direction, every `Shell`/`Face`/`Wire`-level reference is forward
 * (`+`) except edges traversed against their stored direction. Outer wires run counter-clockwise
 * about the outward normal, holes clockwise; this function re-orients loops itself.
 *
 * Edges are shared between faces by vertex pair, and the input must describe a closed, consistently
 * oriented 2-manifold: every edge used by exactly two faces, traversed in opposite directions. That
 * is checked, as is every vertex lying on its faces' planes — a bad input throws instead of writing
 * a shape OCCT would reject or, worse, accept inside-out.
 *
 * Coordinates are used as given (one identity `Locations` entry), like `prism.ts`.
 */
export function buildPolyhedronBrep(
  vertices: readonly Vector3[],
  faces: readonly PolyhedronFace[],
): string {
  const builder = new PlanarBrepBuilder();

  // --- Faces' planes and oriented loops ---
  const planes = faces.map((face, f) => {
    const outer = face.loops[0];
    if (!outer || outer.length < 3) throw new RangeError(`Face ${f} has no outer loop`);
    const normal = normalize(face.normal);
    const origin = vertices[outer[0]!]!;
    const uDir = normalize(subtract(vertices[outer[1]!]!, origin));
    const vDir = cross(normal, uDir);
    for (const loop of face.loops) {
      for (const index of loop) {
        const distance = dot(subtract(vertices[index]!, origin), normal);
        if (Math.abs(distance) > 1e-7) {
          throw new RangeError(`Vertex ${index} is ${distance} off face ${f}'s plane`);
        }
      }
    }
    return { origin, normal, uDir, vDir };
  });
  const orientedLoops = faces.map((face, f) =>
    face.loops.map((loop, l) => {
      const { origin, uDir, vDir } = planes[f]!;
      const projected = loop.map((i) => {
        const rel = subtract(vertices[i]!, origin);
        return { x: dot(rel, uDir), y: dot(rel, vDir) };
      });
      let area = 0;
      projected.forEach((a, i) => {
        const b = projected[(i + 1) % projected.length]!;
        area += a.x * b.y - b.x * a.y;
      });
      const wantCounterClockwise = l === 0;
      return area > 0 === wantCounterClockwise ? loop : [...loop].reverse();
    }),
  );

  // --- Shared edges, keyed by vertex pair; check closed + consistently oriented ---
  interface EdgeUse {
    readonly start: number;
    readonly end: number;
    readonly faces: number[];
  }
  const edges = new Map<string, EdgeUse>();
  orientedLoops.forEach((loops, f) => {
    for (const loop of loops) {
      loop.forEach((start, i) => {
        const end = loop[(i + 1) % loop.length]!;
        const key = start < end ? `${start}-${end}` : `${end}-${start}`;
        const existing = edges.get(key);
        if (!existing) {
          edges.set(key, { start, end, faces: [f] });
        } else if (existing.faces.length === 1 && existing.start === end) {
          existing.faces.push(f);
        } else {
          throw new RangeError(
            `Edge ${start}->${end} is used by faces ${existing.faces.join(', ')} and ${f} with ` +
              'inconsistent orientation, or by more than two faces',
          );
        }
      });
    }
  });
  for (const [key, edge] of edges) {
    if (edge.faces.length !== 2) {
      throw new RangeError(
        `Edge ${key} borders ${edge.faces.length} face(s); the solid isn't closed`,
      );
    }
  }

  // --- Records ---
  const surfaces = planes.map((p) => builder.addPlane(p.origin, p.normal, p.uDir, p.vDir));
  const vertexIds = new Map<number, number>();
  for (const edge of edges.values()) {
    for (const v of [edge.start, edge.end]) {
      if (!vertexIds.has(v)) vertexIds.set(v, builder.addVertex(vertices[v]!));
    }
  }
  const edgeIds = new Map<string, { id: number; start: number }>();
  for (const [key, edge] of edges) {
    const start = vertices[edge.start]!;
    const vec = subtract(vertices[edge.end]!, start);
    const len = length(vec);
    if (!(len > 0)) throw new RangeError(`Edge ${key} has zero length`);
    const id = builder.addEdge({
      point: start,
      dir: scale(vec, 1 / len),
      len,
      startVertex: vertexIds.get(edge.start)!,
      endVertex: vertexIds.get(edge.end)!,
      faces: [surfaces[edge.faces[0]!]!, surfaces[edge.faces[1]!]!],
    });
    edgeIds.set(key, { id, start: edge.start });
  }
  const faceIds = orientedLoops.map((loops, f) => {
    const wires = loops.map((loop) =>
      builder.addWire(
        loop.map((start, i) => {
          const end = loop[(i + 1) % loop.length]!;
          const edge = edgeIds.get(start < end ? `${start}-${end}` : `${end}-${start}`)!;
          return { edge: edge.id, forward: edge.start === start };
        }),
      ),
    );
    return builder.addFace(surfaces[f]!, wires);
  });
  const shellId = builder.addShell(faceIds);
  return builder.render(builder.addSolid(shellId));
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

/** Accumulates `.brp` records (curves/surfaces/geometry/topology) for a planar-faced solid and
 * renders the final text. */
class PlanarBrepBuilder {
  private readonly curve2ds: string[] = [];
  private readonly curves: string[] = [];
  private readonly surfaces: string[] = [];
  private readonly tshapes = new TShapeTable();

  addPlane(point: Vector3, normal: Vector3, uDir: Vector3, vDir: Vector3): PlaneRef {
    this.surfaces.push(`1 ${point3(point)} ${point3(normal)} ${point3(uDir)} ${point3(vDir)} `);
    return { index: this.surfaces.length, point, uDir, vDir };
  }

  addVertex(point: Vector3): number {
    return this.tshapes.add(() => `Ve\n0.000000100000000\n${point3(point)}\n0 0\n\n0101101\n*`);
  }

  /** Adds a 3D line curve + its edge record, with pcurves on both bordering faces computed by
   * projecting onto each face's (point, uDir, vDir) basis. Returns the edge's TShape position. */
  addEdge(spec: EdgeSpec): number {
    this.curves.push(`1 ${point3(spec.point)} ${point3(spec.dir)} `);
    const curveIndex = this.curves.length;

    const pcurveLines = spec.faces.map((face) => {
      const rel = subtract(spec.point, face.point);
      const [u0, v0] = [dot(rel, face.uDir), dot(rel, face.vDir)];
      const [du, dv] = [dot(spec.dir, face.uDir), dot(spec.dir, face.vDir)];
      this.curve2ds.push(`1 ${real17(u0)} ${real17(v0)} ${real17(du)} ${real17(dv)} `);
      return `2  ${this.curve2ds.length} ${face.index} 0 ${real15(0)} ${real15(spec.len)}`;
    });

    return this.tshapes.add(
      (ref) =>
        `Ed\n ${real15(1e-7)} 1 1 0\n` +
        `1  ${curveIndex} 0 ${real15(0)} ${real15(spec.len)}\n` +
        `${pcurveLines.join('\n')}\n0\n\n0101000\n` +
        `-${ref(spec.endVertex)} 0 +${ref(spec.startVertex)} 0 *`,
    );
  }

  addWire(edges: readonly WireEdgeRef[]): number {
    return this.tshapes.add(
      (ref) =>
        `Wi\n\n0101100\n${edges.map((e) => `${e.forward ? '+' : '-'}${ref(e.edge)} 0`).join(' ')} *`,
    );
  }

  /** A face on `surface` bounded by `wires` (outer first, then holes). */
  addFace(surface: PlaneRef, wires: readonly number[]): number {
    return this.tshapes.add(
      (ref) =>
        `Fa\n0  ${real15(1e-7)} ${surface.index} 0\n\n0101000\n` +
        `${wires.map((w) => `+${ref(w)} 0`).join(' ')} *`,
    );
  }

  addShell(faces: readonly number[]): number {
    return this.tshapes.add(
      (ref) => `Sh\n\n0101100\n${faces.map((f) => `+${ref(f)} 0`).join(' ')} *`,
    );
  }

  addSolid(shell: number): number {
    return this.tshapes.add((ref) => `So\n\n1100000\n+${ref(shell)} 0 *`);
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
      `TShapes ${this.tshapes.count}`,
      ...this.tshapes.render(),
      '',
      `+${this.tshapes.ref(rootSolid)} 1`,
    ];
    return lines.join('\n');
  }
}

function point3(p: Vector3): string {
  return `${real15(p.x)} ${real15(p.y)} ${real15(p.z)}`;
}
