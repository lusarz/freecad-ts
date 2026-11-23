import type { PropertyField } from '../xml/property.js';

/** A single entry in the document's object graph, ready to be serialized. */
export interface FreeCADObject {
  /** FreeCAD type name, e.g. `"Part::Box"` — looked up by FreeCAD to pick a C++/Python class. */
  readonly type: string;
  /** Document-unique internal name (used for cross-references and `.brp` filenames). */
  readonly name: string;
  readonly properties: readonly PropertyField[];
  /** External `.brp` files that must be written alongside `Document.xml` for this object's
   * shape-bearing properties — see docs/fcstd-container-format.md. `filename` matches the `file`
   * attribute already baked into the corresponding `Part::PropertyPartShape` property value. */
  readonly shapeFiles: readonly { readonly filename: string; readonly content: string }[];
}
