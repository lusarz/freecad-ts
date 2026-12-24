import { escapeXmlAttribute } from '../xml/escape.js';
import { renderProperty } from '../xml/property.js';
import { isometricCamera } from './camera.js';
import type { FreeCADObject } from './types.js';

/**
 * Renders `GuiDocument.xml` with each object's visibility and a camera that shows the whole
 * document (FreeCAD uses its defaults for other view settings) — see docs/gui-document-xml.md.
 *
 * Not optional in practice: without this file the FreeCAD GUI opens every object hidden, whatever
 * `Visibility` says in `Document.xml`. The value is copied from there, so the two files agree. Without a
 * camera, FreeCAD opens the file zoomed in on a few millimetres around the origin.
 */
export function renderGuiDocumentXml(objects: readonly FreeCADObject[]): string {
  const providers = objects.flatMap((obj) => {
    const visibility = obj.properties.find((prop) => prop.name === 'Visibility');
    return visibility ? [{ name: obj.name, visibility }] : [];
  });

  const lines: string[] = [];
  lines.push("<?xml version='1.0' encoding='utf-8'?>");
  // No HasExpansion="1": it makes FreeCAD expect an <Expand> element (the tree's expansion state).
  lines.push('<Document SchemaVersion="1" FileVersion="1">');
  lines.push(`  <ViewProviderData Count="${providers.length}">`);
  for (const { name, visibility } of providers) {
    lines.push(`    <ViewProvider name="${escapeXmlAttribute(name)}" expanded="0">`);
    lines.push('      <Properties Count="1" TransientCount="0">');
    lines.push(renderProperty(visibility, '        '));
    lines.push('      </Properties>');
    lines.push('    </ViewProvider>');
  }
  lines.push('  </ViewProviderData>');
  const camera = isometricCamera(objects.flatMap((obj) => obj.extent ?? []));
  if (camera !== undefined) lines.push(`  <Camera settings="${escapeXmlAttribute(camera)}"/>`);
  lines.push('</Document>');

  return lines.join('\n') + '\n';
}
