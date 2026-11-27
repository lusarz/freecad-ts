import { renderProperty, type PropertyField } from '../xml/property.js';
import { escapeXmlAttribute } from '../xml/escape.js';
import type { FreeCADObject } from './types.js';

export interface DocumentMetadata {
  readonly label: string;
  readonly uid: string;
  readonly createdBy: string;
  readonly creationDate: string;
}

/**
 * Renders a complete `Document.xml` for the given objects, following the schema documented
 * (with real-file examples) in docs/document-xml-schema.md.
 *
 * Deliberate simplifications for this first implementation, matching the "Minimal viable write
 * strategy" / MVP scope in docs/fcstd-container-format.md and docs/implementation-strategy.md:
 * - `Dependencies="0"` — no `<ObjectDeps>` graph is emitted. This is valid as long as `objects`
 *   is already given in a topological order (referenced/parent objects before the objects that
 *   reference them), which callers (`FreeCADDocument`) are responsible for maintaining.
 * - `<StringHasher>` is emitted empty (`new="1" count="0"`), followed by an empty
 *   `<StringHasher2 count="0">`. The `<StringHasher2>` element is NOT optional: with `new="1"`,
 *   FreeCAD's `StringHasher::Restore` reads it unconditionally, and without it FreeCAD 1.1 fails
 *   with "Invalid Document.xml: End of document reached" and loads no objects at all (found by
 *   opening a generated file in FreeCAD 1.1.4; tests/freecad-open.test.ts guards it).
 * - No `<_Property>` transient-property declarations (`FileName`/`Tip`/`TransientDir`) — they're
 *   runtime-only placeholders FreeCAD regenerates itself; omitting them is unverified against a
 *   real FreeCAD open (see docs/implementation-strategy.md "Open risks") but should be harmless,
 *   since they carry no persisted value in the files that do include them either.
 */
export function renderDocumentXml(
  metadata: DocumentMetadata,
  objects: readonly FreeCADObject[],
): string {
  const documentProperties: readonly PropertyField[] = [
    { name: 'Comment', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'Company', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'CreatedBy', value: { kind: 'App::PropertyString', value: metadata.createdBy } },
    {
      name: 'CreationDate',
      value: { kind: 'App::PropertyString', value: metadata.creationDate },
    },
    { name: 'Id', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'Label', value: { kind: 'App::PropertyString', value: metadata.label } },
    { name: 'LastModifiedBy', value: { kind: 'App::PropertyString', value: metadata.createdBy } },
    {
      name: 'LastModifiedDate',
      value: { kind: 'App::PropertyString', value: metadata.creationDate },
    },
    { name: 'License', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'LicenseURL', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'Material', value: { kind: 'App::PropertyMap', value: new Map() } },
    { name: 'Meta', value: { kind: 'App::PropertyMap', value: new Map() } },
    { name: 'ShowHidden', value: { kind: 'App::PropertyBool', value: false } },
    { name: 'TipName', value: { kind: 'App::PropertyString', value: '' } },
    { name: 'Uid', value: { kind: 'App::PropertyUUID', value: metadata.uid } },
  ];

  const lines: string[] = [];
  lines.push("<?xml version='1.0' encoding='utf-8'?>");
  lines.push('<!--');
  lines.push(' FreeCAD Document, see https://www.freecad.org for more information...');
  lines.push('-->');
  lines.push(
    '<Document SchemaVersion="4" ProgramVersion="freecad-ts" FileVersion="1" StringHasher="1">',
  );
  lines.push('  <StringHasher saveall="0" threshold="0" count="0" new="1"/>');
  lines.push('  <StringHasher2  count="0">', '<![CDATA[', ']]>', '  </StringHasher2>');
  lines.push(`  <Properties Count="${documentProperties.length}" TransientCount="0">`);
  for (const prop of documentProperties) {
    lines.push(renderProperty(prop, '    '));
  }
  lines.push('  </Properties>');

  lines.push(`  <Objects Count="${objects.length}" Dependencies="0">`);
  objects.forEach((obj, index) => {
    // The `id` attribute just needs to be present and unique per docs/document-xml-schema.md —
    // a 1-based sequence number matches real files closely enough (they use a monotonic,
    // document-scoped counter too, just not necessarily starting at 1).
    lines.push(
      `    <Object type="${escapeXmlAttribute(obj.type)}" name="${escapeXmlAttribute(obj.name)}" id="${index + 1}" revision="0" />`,
    );
  });
  lines.push('  </Objects>');

  lines.push(`  <ObjectData Count="${objects.length}">`);
  for (const obj of objects) {
    lines.push(`    <Object name="${escapeXmlAttribute(obj.name)}">`);
    lines.push(`      <Properties Count="${obj.properties.length}" TransientCount="0">`);
    for (const prop of obj.properties) {
      lines.push(renderProperty(prop, '        '));
    }
    lines.push('      </Properties>');
    lines.push('    </Object>');
  }
  lines.push('  </ObjectData>');
  lines.push('</Document>');

  return lines.join('\n') + '\n';
}
