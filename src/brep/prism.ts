import {
  add,
  cross,
  dot,
  length,
  normalize,
  scale,
  subtract,
  type Vector3,
} from '../math/vector3.js';
import { buildPolyhedronBrep, type PolyhedronFace } from './polyhedron.js';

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
 * just a style choice, not a format requirement). The records themselves are written by
 * `polyhedron.ts`, the general planar-solid writer this was generalized into. The base polygon
 * may run either way round; it's re-oriented so the side faces' normals point outwards. Verified
 * in `tests/brep/prism.test.ts` by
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
  if (!(length(extrude) > 0)) {
    throw new RangeError('The extrusion vector must have a positive length');
  }
  const extrudeDir = normalize(extrude);
  // Newell's formula: the base's area vector; negative along the extrusion = clockwise.
  let areaVector: Vector3 = { x: 0, y: 0, z: 0 };
  baseVertices.forEach((v, i) => {
    areaVector = add(areaVector, cross(v, baseVertices[(i + 1) % n]!));
  });
  const base = dot(areaVector, extrudeDir) < 0 ? [...baseVertices].reverse() : baseVertices;
  base.forEach((v, i) => {
    if (!(length(subtract(base[(i + 1) % n]!, v)) > 0)) {
      throw new RangeError(`Base polygon has a zero-length edge at vertex ${i}`);
    }
  });

  // Vertex i is base[i], vertex n + i the same point extruded.
  const vertices = [...base, ...base.map((v) => add(v, extrude))];
  const ring = (offset: number): number[] => base.map((_, i) => offset + i);
  const faces: PolyhedronFace[] = [
    ...base.map((v, i) => {
      const j = (i + 1) % n;
      return {
        normal: normalize(cross(subtract(base[j]!, v), extrudeDir)),
        loops: [[i, j, n + j, n + i]],
      };
    }),
    { normal: scale(extrudeDir, -1), loops: [ring(0)] },
    { normal: extrudeDir, loops: [ring(n)] },
  ];
  return buildPolyhedronBrep(vertices, faces);
}
