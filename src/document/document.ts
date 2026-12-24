import { buildBoxBrep } from '../brep/box.js';
import { buildFCStdArchive } from '../container/zip.js';
import { boxCorners, IDENTITY_PLACEMENT, type Placement } from '../math/placement.js';
import { ORIGIN } from '../math/vector3.js';
import type { PropertyField } from '../xml/property.js';
import { Body } from './body.js';
import { renderGuiDocumentXml } from './gui-xml-writer.js';
import { buildOriginObjects, type OriginNames } from './origin.js';
import type { DocumentContext, ObjectBuilder } from './types.js';
import { renderDocumentXml, type DocumentMetadata } from './xml-writer.js';

export interface FreeCADDocumentOptions {
  readonly label?: string;
  readonly createdBy?: string;
}

export interface AddBoxOptions {
  /** Document-internal object name. Auto-generated (`Box`, `Box001`, ...) when omitted, matching
   * FreeCAD's own naming convention for duplicate object types. */
  readonly name?: string;
  /** Display label shown in FreeCAD's tree view. Defaults to the internal name. */
  readonly label?: string;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly placement?: Placement;
}

/**
 * An in-memory FreeCAD document being built up for export to a `.FCStd` file.
 *
 * Current scope (see docs/implementation-strategy.md, Phase 1): a single object type
 * (`Part::Box`), a `GuiDocument.xml` with visibility and a starting camera (no colours — see
 * `renderGuiDocumentXml`), and no dependency graph beyond
 * document order (fine as long as objects are added in a valid order, which is trivially true
 * while `Part::Box` is the only supported type, since it has no cross-object references).
 */
export interface AddBodyOptions {
  readonly name?: string;
  readonly label?: string;
  /** Where the Body sits in the document (default: identity). Sketches and features are still
   * given in body-local coordinates and move with it. Build the rotation with
   * `rotationFromAxisAngle`, e.g. `{ position: { x: 100, y: 0, z: 0 }, rotation:
   * rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90) }`. */
  readonly placement?: Placement;
}

export class FreeCADDocument {
  private readonly objectBuilders: ObjectBuilder[] = [];
  private readonly usedNames = new Set<string>();
  private readonly metadata: DocumentMetadata;
  private readonly context: DocumentContext;

  constructor(options: FreeCADDocumentOptions = {}) {
    this.metadata = {
      label: options.label ?? 'Unnamed',
      // The global Web Crypto API (Node 19+ and every browser), not node:crypto, so the library
      // bundles for the browser.
      uid: crypto.randomUUID(),
      createdBy: options.createdBy ?? '',
      creationDate: new Date().toISOString(),
    };
    this.context = {
      allocateName: (requested, prefix) => this.allocateName(requested, prefix),
      registerObject: (builder) => this.objectBuilders.push(builder),
    };
  }

  /** Adds a `Part::Box` and returns its (possibly auto-generated) internal object name. */
  addBox(options: AddBoxOptions): string {
    const name = this.allocateName(options.name, 'Box');
    const placement = options.placement ?? IDENTITY_PLACEMENT;
    const shapeFilename = `${name}.Shape.brp`;
    const brep = buildBoxBrep(options.length, options.width, options.height, placement);

    const properties: PropertyField[] = [
      { name: 'Label', value: { kind: 'App::PropertyString', value: options.label ?? name } },
      { name: 'Length', value: { kind: 'App::PropertyLength', value: options.length } },
      { name: 'Width', value: { kind: 'App::PropertyLength', value: options.width } },
      { name: 'Height', value: { kind: 'App::PropertyLength', value: options.height } },
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: placement } },
      { name: 'Shape', value: { kind: 'Part::PropertyPartShape', file: shapeFilename } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: true } },
    ];

    this.objectBuilders.push({
      name,
      render: () => ({
        type: 'Part::Box',
        name,
        properties,
        shapeFiles: [{ filename: shapeFilename, content: brep }],
        extent: boxCorners(placement, ORIGIN, { x: options.length, y: options.width, z: options.height }),
      }),
    });
    return name;
  }

  /**
   * Adds a `PartDesign::Body` — and, mirroring what FreeCAD itself does when you create one, its
   * `App::Origin` and the 6 standard datum sub-objects (3 axes + 3 planes) a `Sketch` can attach
   * to. Returns a `Body` handle: call `.newSketch(planeName)` on it to start a sketch, then
   * `.pad(sketch, { length })` to extrude it, and `.pocket(...)` to cut into it — see `Body`'s own
   * doc comment for current scope (one pad, then pockets along its axis; straight edges and full circles).
   */
  addBody(options: AddBodyOptions = {}): Body {
    const name = this.allocateName(options.name, 'Body');
    const originNames: OriginNames = {
      origin: this.allocateName(undefined, 'Origin'),
      X_Axis: this.allocateName(undefined, 'X_Axis'),
      Y_Axis: this.allocateName(undefined, 'Y_Axis'),
      Z_Axis: this.allocateName(undefined, 'Z_Axis'),
      XY_Plane: this.allocateName(undefined, 'XY_Plane'),
      XZ_Plane: this.allocateName(undefined, 'XZ_Plane'),
      YZ_Plane: this.allocateName(undefined, 'YZ_Plane'),
    };
    for (const originObject of buildOriginObjects(originNames)) {
      this.objectBuilders.push({ name: originObject.name, render: () => originObject });
    }
    return new Body(this.context, name, originNames, options.label ?? name, options.placement);
  }

  /** Renders every file this document needs: `Document.xml`, one `.brp` per shape property
   * and `GuiDocument.xml`, in the order they must have in the archive. */
  toFiles(): Map<string, string> {
    const objects = this.objectBuilders.map((builder) => builder.render());
    const files = new Map<string, string>();
    files.set('Document.xml', renderDocumentXml(this.metadata, objects));
    for (const obj of objects) {
      for (const shapeFile of obj.shapeFiles) {
        files.set(shapeFile.filename, shapeFile.content);
      }
    }
    // Must come after every .brp: FreeCAD reads zip entries in the order it registered them, and its
    // GUI skips any shape file that comes after GuiDocument.xml (the part then opens empty).
    files.set('GuiDocument.xml', renderGuiDocumentXml(objects));
    return files;
  }

  /** Assembles the complete `.FCStd` archive (a zip) as bytes, ready to write to disk — or, in a
   * browser, to wrap in a `Blob` (`new Blob([doc.toArchive()])`) for download. */
  toArchive(): Uint8Array<ArrayBuffer> {
    return buildFCStdArchive(this.toFiles());
  }

  private allocateName(requested: string | undefined, prefix: string): string {
    if (requested !== undefined) {
      if (this.usedNames.has(requested)) {
        throw new Error(`Object name "${requested}" is already used in this document`);
      }
      this.usedNames.add(requested);
      return requested;
    }
    if (!this.usedNames.has(prefix)) {
      this.usedNames.add(prefix);
      return prefix;
    }
    for (let n = 1; ; n++) {
      const candidate = `${prefix}${String(n).padStart(3, '0')}`;
      if (!this.usedNames.has(candidate)) {
        this.usedNames.add(candidate);
        return candidate;
      }
    }
  }
}
