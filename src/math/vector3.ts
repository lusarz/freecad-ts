/** A plain 3D vector/point. Matches the fields FreeCAD's `App::PropertyVector` writes
 * (`valueX`/`valueY`/`valueZ`) and the `Px`/`Py`/`Pz` position fields of `App::PropertyPlacement`
 * — see docs/property-serialization.md. */
export interface Vector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };

export function add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
export function subtract(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
export function scale(a: Vector3, s: number): Vector3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
export function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
export function cross(a: Vector3, b: Vector3): Vector3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
export function length(a: Vector3): number {
  return Math.sqrt(dot(a, a));
}
export function normalize(a: Vector3): Vector3 {
  return scale(a, 1 / length(a));
}
