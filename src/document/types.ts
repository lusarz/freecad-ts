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

/**
 * Wraps a document object so it can be rendered lazily, at `FreeCADDocument.toFiles()` time,
 * rather than eagerly when added. Most object types (`Part::Box`, a `Sketch`, a `Pad`) don't
 * change after creation, so their builder is just `{ name, render: () => theAlreadyBuiltObject }`
 * — but `PartDesign::Body`'s own object record (its `Group`/`Tip` properties) keeps changing as
 * sketches/pads are added to it, so `Body` implements `render()` by reading its current live
 * state instead.
 */
export interface ObjectBuilder {
  readonly name: string;
  render(): FreeCADObject;
}

/** Internal hook `Body`/`Sketch` use to register new objects and allocate document-unique names,
 * without needing full access to `FreeCADDocument` itself. Not exported from the package. */
export interface DocumentContext {
  allocateName(requested: string | undefined, prefix: string): string;
  registerObject(builder: ObjectBuilder): void;
}
