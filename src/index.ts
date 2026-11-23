/**
 * freecad-ts — a TypeScript library for writing .FCStd files that FreeCAD can open natively.
 *
 * See docs/implementation-strategy.md for the overall plan. Current scope: a single object type
 * (`Part::Box`) with no `GuiDocument.xml`/view-state support yet — see FreeCADDocument's doc
 * comment for exactly what's covered.
 */

export { FreeCADDocument } from './document/document.js';
export type { AddBoxOptions, FreeCADDocumentOptions } from './document/document.js';
export { saveFCStd } from './save.js';

export { buildBoxBrep } from './brep/box.js';

export { IDENTITY_PLACEMENT, axisAngle, type Placement } from './math/placement.js';
export {
  IDENTITY_QUATERNION,
  quaternionToRotationMatrix,
  type Quaternion,
  type RotationMatrix3,
} from './math/quaternion.js';
export { ORIGIN, type Vector3 } from './math/vector3.js';
