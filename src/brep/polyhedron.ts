import { cross, dot, normalize, subtract, type Vector3 } from '../math/vector3.js';
import { buildSolidBrep } from './solid.js';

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
 * sketch with inner loops produces. A convenience layer over `solid.ts` (which writes the
 * records) for faces given as vertex loops: it orients the loops and derives the shared edges.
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
export function buildPolyhedronBrep(vertices: readonly Vector3[], faces: readonly PolyhedronFace[]): string {
  const planes = facePlanes(vertices, faces);
  const orientedLoops = orientLoops(vertices, faces, planes);
  const edges = sharedEdges(orientedLoops);

  // --- Records (written by solid.ts) ---
  const edgeList = [...edges.values()];
  const edgeIndex = new Map([...edges.keys()].map((key, i) => [key, i]));
  return buildSolidBrep(
    vertices,
    edgeList.map((edge) => ({ kind: 'line', start: edge.start, end: edge.end })),
    orientedLoops.map((loops, f) => ({
      surface: {
        kind: 'plane',
        origin: planes[f]!.origin,
        normal: planes[f]!.normal,
        xDir: planes[f]!.uDir,
      },
      wires: loops.map((loop) =>
        loop.map((start, i) => {
          const e = edgeIndex.get(edgeKey(start, loop[(i + 1) % loop.length]!))!;
          return { edge: e, forward: edgeList[e]!.start === start };
        }),
      ),
    })),
  );
}

/** A face's plane: a point on it, the outward normal and in-plane axes. */
interface FacePlane {
  readonly origin: Vector3;
  readonly normal: Vector3;
  readonly uDir: Vector3;
  readonly vDir: Vector3;
}

/** Each face's plane, checking every vertex of its loops lies on it. */
function facePlanes(vertices: readonly Vector3[], faces: readonly PolyhedronFace[]): FacePlane[] {
  return faces.map((face, f) => {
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
}

/** Each face's loops, the outer one counter-clockwise about its normal and holes clockwise. */
function orientLoops(
  vertices: readonly Vector3[],
  faces: readonly PolyhedronFace[],
  planes: readonly FacePlane[],
): (readonly number[])[][] {
  return faces.map((face, f) =>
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
}

function edgeKey(start: number, end: number): string {
  return start < end ? `${start}-${end}` : `${end}-${start}`;
}

/** An edge shared by two faces, stored in its first face's direction. */
interface SharedEdge {
  readonly start: number;
  readonly end: number;
  readonly faces: number[];
}

/** The edges, keyed by vertex pair, checking the shell is closed and consistently oriented. */
function sharedEdges(orientedLoops: readonly (readonly (readonly number[])[])[]): Map<string, SharedEdge> {
  const edges = new Map<string, SharedEdge>();
  orientedLoops.forEach((loops, f) => {
    for (const loop of loops) {
      loop.forEach((start, i) => {
        const end = loop[(i + 1) % loop.length]!;
        const key = edgeKey(start, end);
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
      throw new RangeError(`Edge ${key} borders ${edge.faces.length} face(s); the solid isn't closed`);
    }
  }
  return edges;
}
