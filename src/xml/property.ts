import type { Placement } from '../math/placement.js';
import { axisAngle } from '../math/placement.js';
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
export type PropertyValue =
  | { readonly kind: 'App::PropertyString'; readonly value: string }
  | { readonly kind: 'App::PropertyBool'; readonly value: boolean }
  | { readonly kind: 'App::PropertyInteger'; readonly value: number }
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
  | { readonly kind: 'Part::PropertyPartShape'; readonly file: string };

export interface PropertyField {
  readonly name: string;
  readonly value: PropertyValue;
  /** Bitmask per `Property::Status` (see docs/document-xml-schema.md) — omit for 0/default. */
  readonly status?: number;
}

/** Renders one `<Property name="..." type="...">...</Property>` element at the given indent. */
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
        `${open}\n${indent}  <Part ElementMap="" file="${escapeXmlAttribute(value.file)}"/>\n` +
        `${indent}  <ElementMap/>\n${close}`
      );
  }
}

function renderMap(map: ReadonlyMap<string, string>, indent: string): string {
  if (map.size === 0) {
    return `${indent}<Map count="0">\n${indent}</Map>`;
  }
  const items = [...map.entries()]
    .map(
      ([key, val]) =>
        `${indent}  <Item key="${escapeXmlAttribute(key)}" value="${escapeXmlAttribute(val)}"/>`,
    )
    .join('\n');
  return `${indent}<Map count="${map.size}">\n${items}\n${indent}</Map>`;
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
