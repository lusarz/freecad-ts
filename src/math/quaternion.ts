/**
 * A rotation quaternion in (x, y, z, w) order — scalar component last.
 *
 * This is the order FreeCAD itself uses for `App::PropertyPlacement`'s `Q0..Q3` fields
 * (`Q0`=x, `Q1`=y, `Q2`=z, `Q3`=w). Confirmed by reading a real rotated object's Placement
 * alongside the rotation matrix FreeCAD actually wrote into the object's `.brp` file's
 * `Locations` section (see docs/geometry-and-brep.md) — a 90° rotation about +Y serialized as
 * `Q0=0, Q1=sin(45°), Q2=0, Q3=cos(45°)`, which only matches the standard quaternion formula
 * below under the (x, y, z, w) assignment.
 */
export interface Quaternion {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

export const IDENTITY_QUATERNION: Quaternion = { x: 0, y: 0, z: 0, w: 1 };

/**
 * The rotation by `degrees` about `axis` (any non-zero length; right-hand rule), as a unit
 * quaternion — what FreeCAD's `Rotation(axis, angle)` takes, angle in degrees.
 */
export function rotationFromAxisAngle(
  axis: { readonly x: number; readonly y: number; readonly z: number },
  degrees: number,
): Quaternion {
  const len = Math.hypot(axis.x, axis.y, axis.z);
  if (!(len > 0) || !Number.isFinite(degrees)) {
    throw new RangeError('A rotation needs a non-zero axis and a finite angle');
  }
  const half = (degrees * Math.PI) / 360;
  const s = Math.sin(half) / len;
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(half) };
}

/** A row-major 3x3 rotation matrix, as three row tuples. */
export type RotationMatrix3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

/**
 * Standard quaternion-to-rotation-matrix conversion (row-major, for the `R * v` convention).
 *
 * Verified numerically against a real FreeCAD-written BRep `Locations` entry for a 90° rotation
 * about +Y (see the module doc comment and docs/geometry-and-brep.md) — this is the same formula
 * used by e.g. three.js/glTF, not a FreeCAD-specific one.
 */
export function quaternionToRotationMatrix(q: Quaternion): RotationMatrix3 {
  const { x, y, z, w } = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

/** Rotates a 3D vector `[x,y,z]` (given as a tuple) by a quaternion's rotation. */
export function rotateVectorTuple(
  q: Quaternion,
  v: readonly [number, number, number],
): readonly [number, number, number] {
  const r = quaternionToRotationMatrix(q);
  return [
    r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2],
    r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2],
    r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2],
  ];
}
