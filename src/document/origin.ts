import type { Placement } from '../math/placement.js';
import type { PropertyField } from '../xml/property.js';
import type { FreeCADObject } from './types.js';

/**
 * The name of one of a `PartDesign::Body`'s three standard datum planes — the planes every
 * Body auto-creates (via its `App::Origin`) and that a `Sketcher::SketchObject` can attach to.
 * Accepts either the bare string (`'XY_Plane'`) or `StandardPlane.XY` — they're the same value.
 */
export type StandardPlaneName = 'XY_Plane' | 'XZ_Plane' | 'YZ_Plane';

/**
 * Namespaced references to the three standard datum plane names, for callers who'd rather write
 * `StandardPlane.XY` than the bare string `'XY_Plane'`. Either works — `body.newSketch()` takes
 * a plain `StandardPlaneName`, and `StandardPlane.XY` *is* the string `'XY_Plane'` — this is just
 * the enum-like ergonomics without an actual TypeScript `enum`'s runtime cost (and
 * `isolatedModules`, already on in tsconfig.json, disallows the zero-cost `const enum`
 * alternative anyway).
 */
export const StandardPlane = {
  XY: 'XY_Plane',
  XZ: 'XZ_Plane',
  YZ: 'YZ_Plane',
} as const satisfies Record<string, StandardPlaneName>;

type StandardAxisName = 'X_Axis' | 'Y_Axis' | 'Z_Axis';

/**
 * The fixed `Placement` of each standard datum plane, relative to its Body's own local origin.
 *
 * These are universal FreeCAD constants — every `App::Origin`'s planes have exactly these
 * placements in every document, confirmed by reading them directly out of a real file
 * (`docs/samples/Test-extracted/Document.xml`'s `XY_Plane`/`XZ_Plane`/`YZ_Plane` objects) rather
 * than computed from first principles.
 */
export const STANDARD_PLANE_PLACEMENTS: Readonly<Record<StandardPlaneName, Placement>> = {
  XY_Plane: {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  },
  XZ_Plane: {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0.7071067811865476, y: 0, z: 0, w: 0.7071067811865475 },
  },
  YZ_Plane: {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0.5, y: 0.5, z: 0.5, w: 0.5000000000000001 },
  },
};

const STANDARD_AXIS_PLACEMENTS: Readonly<Record<StandardAxisName, Placement>> = {
  X_Axis: STANDARD_PLANE_PLACEMENTS.XY_Plane,
  Y_Axis: STANDARD_PLANE_PLACEMENTS.YZ_Plane,
  Z_Axis: {
    position: { x: 0, y: 0, z: 0 },
    rotation: {
      x: 0.5000000000000001,
      y: 0.5000000000000001,
      z: 0.5000000000000001,
      w: -0.4999999999999998,
    },
  },
};

/** The document-unique names resolved for an `App::Origin` and its 6 standard children — see
 * `buildOriginObjects`. Keyed by *role* (`XY_Plane` etc.), not necessarily equal to it: a
 * document's second Body gets names like `Origin001`/`XY_Plane001` for the same roles. */
export interface OriginNames {
  readonly origin: string;
  readonly X_Axis: string;
  readonly Y_Axis: string;
  readonly Z_Axis: string;
  readonly XY_Plane: string;
  readonly XZ_Plane: string;
  readonly YZ_Plane: string;
}

/** Builds the `App::Origin` and its 6 standard child datum objects (3 axes + 3 planes) for a
 * newly created Body — mirrors what FreeCAD itself auto-creates, confirmed against a real file's
 * `Origin`/`X_Axis`/`XY_Plane`/etc. objects (docs/document-xml-schema.md's object-graph pattern).
 * Takes the already-allocated document-unique `names` for all 7 objects (see `OriginNames`) so
 * the `Origin`'s own `OriginFeatures` link list — and anything else referencing these objects by
 * name — stays consistent even when a document has more than one Body. */
export function buildOriginObjects(names: OriginNames): readonly FreeCADObject[] {
  const axisRoles: readonly StandardAxisName[] = ['X_Axis', 'Y_Axis', 'Z_Axis'];
  const planeRoles: readonly StandardPlaneName[] = ['XY_Plane', 'XZ_Plane', 'YZ_Plane'];

  const axes = axisRoles.map((role) =>
    buildDatum('App::Line', names[role], role, STANDARD_AXIS_PLACEMENTS[role]),
  );
  const planes = planeRoles.map((role) =>
    buildDatum('App::Plane', names[role], role, STANDARD_PLANE_PLACEMENTS[role]),
  );

  const originFeatures: PropertyField = {
    name: 'OriginFeatures',
    value: {
      kind: 'App::PropertyLinkList',
      value: [...axisRoles, ...planeRoles].map((role) => names[role]),
    },
  };

  const origin: FreeCADObject = {
    type: 'App::Origin',
    name: names.origin,
    properties: [
      { name: 'Label', value: { kind: 'App::PropertyString', value: names.origin } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: false } },
      originFeatures,
    ],
    shapeFiles: [],
  };

  return [origin, ...axes, ...planes];
}

function buildDatum(
  type: 'App::Line' | 'App::Plane',
  name: string,
  role: string,
  placement: Placement,
): FreeCADObject {
  return {
    type,
    name,
    properties: [
      { name: 'Label', value: { kind: 'App::PropertyString', value: name } },
      { name: 'Placement', value: { kind: 'App::PropertyPlacement', value: placement } },
      { name: 'Role', value: { kind: 'App::PropertyString', value: role } },
      { name: 'Visibility', value: { kind: 'App::PropertyBool', value: true } },
    ],
    shapeFiles: [],
  };
}
