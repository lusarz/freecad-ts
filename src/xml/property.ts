import type { Placement } from '../math/placement.js';
import { axisAngle } from '../math/placement.js';
import {
  isSketchArc,
  isSketchCircle,
  type SketchConstraint,
  type SketchGeometry,
  type SketchPointRef,
} from '../sketch/types.js';
import { escapeXmlAttribute } from './escape.js';

/**
 * The subset of FreeCAD property types this library currently knows how to serialize.
 *
 * Each variant's XML shape is documented (with real-file examples) in
 * docs/property-serialization.md — this mirrors that document's "Scalars" and
 * "Vectors / geometry scalars" tables, plus the `Part::PropertyPartShape` shape reference. Extend
 * this union as more FreeCAD object types are supported; don't guess a new variant's XML shape —
 * look it up there (or in a real sample file) first.
 */
/**
 * The `ElementMap` version attribute on every shape's `<Part .../>` element — copied from a file
 * FreeCAD 1.1.4 saved itself (it writes this exact value on a `Part::Box` with an empty
 * `<ElementMap/>`, the same shape this library writes). On load, FreeCAD marks any shape object
 * whose version it considers outdated as `Touched`, and the GUI then asks "Some documents require
 * recomputation for migration purposes [...] Recompute now?". FreeCAD 1.1.4 only compares the part
 * after the last `.` (it must be `5`; `15.70200.4`, `4` or an empty string are all outdated —
 * tested by patching generated files). An older FreeCAD that expects a different version just
 * shows that (harmless) prompt; a recompute rebuilds the same geometry plus real element maps.
 */
export const ELEMENT_MAP_VERSION = '15.70200.5';

export type PropertyValue =
  | { readonly kind: 'App::PropertyString'; readonly value: string }
  | { readonly kind: 'App::PropertyBool'; readonly value: boolean }
  | { readonly kind: 'App::PropertyInteger'; readonly value: number }
  /** The selected index into the property's built-in (static, C++-registered) choice list, e.g.
   * a PartDesign feature's `Type` (`0` = `Length`). Custom runtime lists aren't supported. */
  | { readonly kind: 'App::PropertyEnumeration'; readonly value: number }
  | {
      readonly kind:
        | 'App::PropertyFloat'
        | 'App::PropertyLength'
        | 'App::PropertyDistance'
        | 'App::PropertyAngle'
        | 'App::PropertyPercent';
      readonly value: number;
    }
  | { readonly kind: 'App::PropertyUUID'; readonly value: string }
  | { readonly kind: 'App::PropertyMap'; readonly value: ReadonlyMap<string, string> }
  | { readonly kind: 'App::PropertyPlacement'; readonly value: Placement }
  /** A shape stored in an external `.brp` file, e.g. `Part::PropertyPartShape`. */
  | { readonly kind: 'Part::PropertyPartShape'; readonly file: string }
  /** A single object reference by name; `value: ''` means "no link". */
  | { readonly kind: 'App::PropertyLink' | 'App::PropertyLinkHidden'; readonly value: string }
  | { readonly kind: 'App::PropertyLinkList'; readonly value: readonly string[] }
  /** A reference to one object, optionally qualified by sub-element names (faces/edges/...) —
   * empty `subElements` is the common case of "the whole object". */
  | {
      readonly kind: 'App::PropertyLinkSub';
      readonly object: string;
      readonly subElements?: readonly string[];
    }
  /** Expressions keeping parts of the object's properties computed from others: property path
   * (e.g. `.AttachmentOffset.Base.z`) to FreeCAD expression (e.g. `Pad.Length`). FreeCAD only
   * evaluates them on recompute, so the properties must already hold the resulting values. */
  | { readonly kind: 'App::PropertyExpressionEngine'; readonly value: ReadonlyMap<string, string> }
  | { readonly kind: 'Part::PropertyGeometryList'; readonly value: readonly SketchGeometry[] }
  | {
      readonly kind: 'Sketcher::PropertyConstraintList';
      readonly value: readonly SketchConstraint[];
    };

export interface PropertyField {
  readonly name: string;
  readonly value: PropertyValue;
  /** Bitmask per `Property::Status` (see docs/document-xml-schema.md) — omit for 0/default. */
  readonly status?: number;
}

/** Renders one `<Property name="..." type="...">...</Property>` element at the given indent. */
// eslint-disable-next-line complexity -- one case per PropertyValue variant
export function renderProperty(field: PropertyField, indent: string): string {
  const { name, value } = field;
  const statusAttr = field.status !== undefined ? ` status="${field.status}"` : '';
  const type = value.kind;
  const open = `${indent}<Property name="${escapeXmlAttribute(name)}" type="${type}"${statusAttr}>`;
  const close = `${indent}</Property>`;

  switch (value.kind) {
    case 'App::PropertyString':
      return `${open}\n${indent}  <String value="${escapeXmlAttribute(value.value)}"/>\n${close}`;
    case 'App::PropertyBool':
      return `${open}\n${indent}  <Bool value="${value.value ? 'true' : 'false'}"/>\n${close}`;
    case 'App::PropertyInteger':
    case 'App::PropertyEnumeration':
      return `${open}\n${indent}  <Integer value="${value.value}"/>\n${close}`;
    case 'App::PropertyFloat':
    case 'App::PropertyLength':
    case 'App::PropertyDistance':
    case 'App::PropertyAngle':
    case 'App::PropertyPercent':
      return `${open}\n${indent}  <Float value="${formatDocFloat(value.value)}"/>\n${close}`;
    case 'App::PropertyUUID':
      return `${open}\n${indent}  <Uuid value="${value.value}"/>\n${close}`;
    case 'App::PropertyMap':
      return `${open}\n${renderMap(value.value, `${indent}  `)}\n${close}`;
    case 'App::PropertyPlacement':
      return `${open}\n${renderPlacement(value.value, `${indent}  `)}\n${close}`;
    case 'Part::PropertyPartShape':
      return (
        `${open}\n${indent}  <Part ElementMap="${ELEMENT_MAP_VERSION}" file="${escapeXmlAttribute(value.file)}"/>\n` +
        `${indent}  <ElementMap/>\n${close}`
      );
    case 'App::PropertyLink':
    case 'App::PropertyLinkHidden':
      return `${open}\n${indent}  <Link value="${escapeXmlAttribute(value.value)}"/>\n${close}`;
    case 'App::PropertyLinkList':
      return `${open}\n${renderLinkList(value.value, `${indent}  `)}\n${close}`;
    case 'App::PropertyLinkSub':
      return `${open}\n${renderLinkSub(value.object, value.subElements ?? [], `${indent}  `)}\n${close}`;
    case 'App::PropertyExpressionEngine':
      return `${open}\n${renderExpressions(value.value, `${indent}  `)}\n${close}`;
    case 'Part::PropertyGeometryList':
      return `${open}\n${renderGeometryList(value.value, `${indent}  `)}\n${close}`;
    case 'Sketcher::PropertyConstraintList':
      return `${open}\n${renderConstraintList(value.value, `${indent}  `)}\n${close}`;
  }
}

function renderMap(map: ReadonlyMap<string, string>, indent: string): string {
  if (map.size === 0) {
    return `${indent}<Map count="0">\n${indent}</Map>`;
  }
  const items = [...map.entries()]
    .map(([key, val]) => `${indent}  <Item key="${escapeXmlAttribute(key)}" value="${escapeXmlAttribute(val)}"/>`)
    .join('\n');
  return `${indent}<Map count="${map.size}">\n${items}\n${indent}</Map>`;
}

function renderExpressions(expressions: ReadonlyMap<string, string>, indent: string): string {
  const items = [...expressions].map(
    ([path, expression]) =>
      `${indent}  <Expression path="${escapeXmlAttribute(path)}" expression="${escapeXmlAttribute(expression)}"/>\n`,
  );
  return `${indent}<ExpressionEngine count="${expressions.size}">\n${items.join('')}${indent}</ExpressionEngine>`;
}

function renderPlacement(placement: Placement, indent: string): string {
  const { position: p, rotation: q } = placement;
  const { angle, axis } = axisAngle(q);
  return (
    `${indent}<PropertyPlacement Px="${formatDocFloat(p.x)}" Py="${formatDocFloat(p.y)}" Pz="${formatDocFloat(p.z)}" ` +
    `Q0="${formatDocFloat(q.x)}" Q1="${formatDocFloat(q.y)}" Q2="${formatDocFloat(q.z)}" Q3="${formatDocFloat(q.w)}" ` +
    `A="${formatDocFloat(angle)}" Ox="${formatDocFloat(axis.x)}" Oy="${formatDocFloat(axis.y)}" Oz="${formatDocFloat(axis.z)}"/>`
  );
}

/** `Document.xml` floats are written with 16 decimal places (see docs/property-serialization.md
 * real examples, e.g. `<Float value="10.0000000000000000"/>`) — distinct from the 15/17-decimal
 * conventions inside `.brp` files (see brep/format.ts). */
function formatDocFloat(value: number): string {
  const normalized = value === 0 ? 0 : value;
  return normalized.toFixed(16);
}

function renderLinkList(names: readonly string[], indent: string): string {
  if (names.length === 0) {
    return `${indent}<LinkList count="0">\n${indent}</LinkList>`;
  }
  const items = names.map((name) => `${indent}  <Link value="${escapeXmlAttribute(name)}"/>`).join('\n');
  return `${indent}<LinkList count="${names.length}">\n${items}\n${indent}</LinkList>`;
}

function renderLinkSub(object: string, subElements: readonly string[], indent: string): string {
  if (subElements.length === 0) {
    return `${indent}<LinkSub value="${escapeXmlAttribute(object)}" count="0">\n${indent}</LinkSub>`;
  }
  const items = subElements.map((sub) => `${indent}  <Sub value="${escapeXmlAttribute(sub)}"/>`).join('\n');
  return (
    `${indent}<LinkSub value="${escapeXmlAttribute(object)}" count="${subElements.length}">\n` +
    `${items}\n${indent}</LinkSub>`
  );
}

/**
 * Renders a `Sketcher::SketchObject`'s `Geometry`/`ExternalGeo` property — see
 * docs/geometry-and-brep.md's Sketcher research for how this XML shape (and the sibling
 * `GeoExtension`/`Construction` elements) was read off a real file rather than guessed. Only
 * `Part::GeomLineSegment` is supported (straight-edge-only sketches — see
 * docs/implementation-strategy.md).
 */
/** Circles: `<Circle CenterX.. NormalX.. AngleXU Radius/>` under `type="Part::GeomCircle"`; arcs:
 * `<ArcOfCircle ... Radius StartAngle EndAngle/>` under `Part::GeomArcOfCircle`, always
 * counter-clockwise from StartAngle to EndAngle (radians) — both as FreeCAD 1.1.4 writes them
 * (normal +Z, `AngleXU` 0). */
function renderGeometryList(geometry: readonly SketchGeometry[], indent: string): string {
  if (geometry.length === 0) {
    return `${indent}<GeometryList count="0">\n${indent}</GeometryList>`;
  }
  const f = formatDocFloat;
  const items = geometry
    .map((element, i) => {
      const id = i + 1;
      const f0 = `CenterZ="${f(0)}" NormalX="${f(0)}" NormalY="${f(0)}" NormalZ="${f(1)}" AngleXU="${f(0)}"`;
      const [type, body] = isSketchArc(element)
        ? [
            'Part::GeomArcOfCircle',
            `<ArcOfCircle CenterX="${f(element.center.x)}" CenterY="${f(element.center.y)}" ${f0} ` +
              `Radius="${f(element.radius)}" StartAngle="${f(Math.min(element.from, element.to))}" ` +
              `EndAngle="${f(Math.max(element.from, element.to))}"/>`,
          ]
        : isSketchCircle(element)
          ? [
              'Part::GeomCircle',
              `<Circle CenterX="${f(element.center.x)}" CenterY="${f(element.center.y)}" ${f0} ` +
                `Radius="${f(element.radius)}"/>`,
            ]
          : [
              'Part::GeomLineSegment',
              `<LineSegment StartX="${f(element.start.x)}" StartY="${f(element.start.y)}" StartZ="${f(0)}" ` +
                `EndX="${f(element.end.x)}" EndY="${f(element.end.y)}" EndZ="${f(0)}"/>`,
            ];
      return (
        `${indent}  <Geometry type="${type}" id="${id}" migrated="1">\n` +
        `${indent}    <GeoExtensions count="1">\n` +
        `${indent}      <GeoExtension type="Sketcher::SketchGeometryExtension" id="${id}" ` +
        `internalGeometryType="0" geometryModeFlags="00000000000000000000000000000000"/>\n` +
        `${indent}    </GeoExtensions>\n` +
        `${indent}    ${body}\n` +
        `${indent}    <Construction value="0"/>\n` +
        `${indent}  </Geometry>`
      );
    })
    .join('\n');
  return `${indent}<GeometryList count="${geometry.length}">\n${items}\n${indent}</GeometryList>`;
}

/** Renders a `Sketcher::SketchObject`'s `Constraints` property. See `SketchConstraint`'s doc
 * comment (src/sketch/types.ts) — only constraint kinds confirmed against a real file are
 * supported, each mapped to the exact numeric `Type` code observed there. */
function renderConstraintList(constraints: readonly SketchConstraint[], indent: string): string {
  if (constraints.length === 0) {
    return `${indent}<ConstraintList count="0">\n${indent}</ConstraintList>`;
  }
  const items = constraints.map((c) => renderConstraint(c, `${indent}  `)).join('\n');
  return `${indent}<ConstraintList count="${constraints.length}">\n${items}\n${indent}</ConstraintList>`;
}

const UNUSED_REF: SketchPointRef = { geometry: -2000, pos: 0 };

function renderConstraint(constraint: SketchConstraint, indent: string): string {
  const base = (type: number, value: number, first: SketchPointRef, second: SketchPointRef): string =>
    `${indent}<Constrain Name="" Type="${type}" Value="${formatDocFloat(value)}" ` +
    `First="${first.geometry}" FirstPos="${first.pos}" Second="${second.geometry}" SecondPos="${second.pos}" ` +
    `Third="-2000" ThirdPos="0" LabelDistance="10.0000000000000000" LabelPosition="0.0000000000000000" ` +
    `IsDriving="1" IsInVirtualSpace="0" IsActive="1" />`;

  switch (constraint.kind) {
    case 'Coincident':
      return base(1, 0, constraint.first, constraint.second);
    case 'Horizontal':
      return base(2, 0, { geometry: constraint.geometry, pos: 0 }, UNUSED_REF);
    case 'Vertical':
      return base(3, 0, { geometry: constraint.geometry, pos: 0 }, UNUSED_REF);
    case 'DistanceX':
      return base(7, constraint.value, constraint.first, constraint.second);
    case 'DistanceY':
      return base(8, constraint.value, constraint.first, constraint.second);
  }
}
