/**
 * freecad-ts — a TypeScript library for writing .FCStd files that FreeCAD can open natively.
 *
 * See docs/implementation-strategy.md for the overall plan. Current scope: `Part::Box`, and a
 * `PartDesign::Body` with a first `pad()` followed by `pocket()`s and further `pad()`s on any
 * standard plane (sketches of lines, arcs and circles). Of the view state (`GuiDocument.xml`)
 * only visibility and a starting camera are written. See `FreeCADDocument`/`Body`/
 * `Sketch`'s own doc comments for exactly what's covered and what isn't.
 */

export { FreeCADDocument } from './document/document.js';
export type { AddBodyOptions, AddBoxOptions, FreeCADDocumentOptions } from './document/document.js';
export { Body, Sketch } from './document/body.js';
export type { NewSketchOptions, PadOptions, PocketOptions } from './document/body.js';
export { StandardPlane } from './document/origin.js';
export type { StandardPlaneName } from './document/origin.js';
export { saveFCStd } from './save.js';

export { buildBoxBrep } from './brep/box.js';
export { buildPrismBrep } from './brep/prism.js';
export { buildWireBrep } from './brep/wire.js';

export type { PathSegment } from './math/path.js';
export type { ProfileLoop } from './math/profile.js';
export type {
  SketchArc,
  SketchCircle,
  SketchConstraint,
  SketchGeometry,
  SketchLineSegment,
  SketchPointRef,
} from './sketch/types.js';
export { SKETCH_ORIGIN_REF } from './sketch/types.js';

export { IDENTITY_PLACEMENT, axisAngle, type Placement } from './math/placement.js';
export {
  IDENTITY_QUATERNION,
  quaternionToRotationMatrix,
  rotationFromAxisAngle,
  type Quaternion,
  type RotationMatrix3,
} from './math/quaternion.js';
export { ORIGIN, type Vector3 } from './math/vector3.js';
export type { Vector2 } from './math/vector2.js';
