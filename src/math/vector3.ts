/** A plain 3D vector/point. Matches the fields FreeCAD's `App::PropertyVector` writes
 * (`valueX`/`valueY`/`valueZ`) and the `Px`/`Py`/`Pz` position fields of `App::PropertyPlacement`
 * — see docs/property-serialization.md. */
export interface Vector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };
