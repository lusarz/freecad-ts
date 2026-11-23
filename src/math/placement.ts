import { IDENTITY_QUATERNION, type Quaternion } from './quaternion.js';
import { ORIGIN, type Vector3 } from './vector3.js';

/**
 * FreeCAD's `App::PropertyPlacement`: a position plus a rotation.
 *
 * See docs/property-serialization.md — FreeCAD serializes the rotation twice (as a quaternion
 * *and* as a redundant axis-angle pair); `axisAngle()` below derives the second form from the
 * first so callers only ever have to think about the quaternion.
 */
export interface Placement {
  readonly position: Vector3;
  readonly rotation: Quaternion;
}

export const IDENTITY_PLACEMENT: Placement = {
  position: ORIGIN,
  rotation: IDENTITY_QUATERNION,
};

/**
 * Derives the (angle, axis) form of a quaternion's rotation, matching the `A`/`Ox`/`Oy`/`Oz`
 * fields FreeCAD writes alongside `Q0..Q3` on every `App::PropertyPlacement` (see
 * docs/property-serialization.md). For the identity rotation, FreeCAD's own writer emits a zero
 * angle about +Z (`A=0, Ox=0, Oy=0, Oz=1`) rather than a degenerate axis — matched here for
 * byte-level fidelity with real FreeCAD output.
 */
export function axisAngle(q: Quaternion): { angle: number; axis: Vector3 } {
  const w = Math.min(1, Math.max(-1, q.w));
  const angle = 2 * Math.acos(w);
  const sinHalf = Math.sqrt(1 - w * w);
  if (sinHalf < 1e-12) {
    return { angle: 0, axis: { x: 0, y: 0, z: 1 } };
  }
  return {
    angle,
    axis: { x: q.x / sinHalf, y: q.y / sinHalf, z: q.z / sinHalf },
  };
}
