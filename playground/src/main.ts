import './style.css';
import { build } from './part';

const $ = (id: string) => document.getElementById(id)!;

/** One row of the model tree: a Body with its features, or a top-level object. */
interface TreeNode {
  label: string;
  type: string;
  children: TreeNode[];
}

/** Reads the model tree FreeCAD will show out of the document's Document.xml. */
function readTree(documentXml: string): { label: string; nodes: TreeNode[] } {
  const xml = new DOMParser().parseFromString(documentXml, 'application/xml');
  const data = new Map<string, Element>();
  for (const object of xml.querySelectorAll('ObjectData > Object')) {
    data.set(object.getAttribute('name') ?? '', object);
  }
  const types = new Map<string, string>();
  for (const object of xml.querySelectorAll('Objects > Object')) {
    types.set(object.getAttribute('name') ?? '', object.getAttribute('type') ?? '');
  }
  const property = (name: string, property: string, selector: string) =>
    data.get(name)?.querySelector(`Property[name="${property}"] ${selector}`);
  const label = (name: string) => property(name, 'Label', 'String')?.getAttribute('value') ?? name;
  const node = (name: string, children: TreeNode[] = []): TreeNode => ({
    label: label(name),
    type: types.get(name) ?? '',
    children,
  });

  const inBody = new Set<string>();
  const nodes: TreeNode[] = [];
  for (const [name, type] of types) {
    if (type !== 'PartDesign::Body') continue;
    const members = [...(data.get(name)?.querySelectorAll('Property[name="Group"] Link') ?? [])].map(
      (link) => link.getAttribute('value') ?? '',
    );
    members.forEach((member) => inBody.add(member));
    const features = members
      .filter((member) => types.get(member)?.startsWith('PartDesign::'))
      .map((feature) => {
        const sketch = property(feature, 'Profile', 'LinkSub')?.getAttribute('value');
        return node(feature, sketch ? [node(sketch)] : []);
      });
    nodes.push(node(name, features));
  }
  for (const [name, type] of types) {
    if (!inBody.has(name) && type.startsWith('Part::')) nodes.push(node(name));
  }
  const documentLabel =
    xml.querySelector('Document > Properties > Property[name="Label"] String')?.getAttribute('value') ?? 'part';
  return { label: documentLabel, nodes };
}

const icon = (type: string) => (type === 'Sketcher::SketchObject' ? 'Sketch' : (type.split('::').pop() ?? type));
const renderNodes = (nodes: TreeNode[]): string =>
  `<ul>${nodes
    .map(
      (n) =>
        `<li>${escapeHtml(n.label)}<span class="type">${icon(n.type)}</span>${
          n.children.length ? renderNodes(n.children) : ''
        }</li>`,
    )
    .join('')}</ul>`;
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

try {
  const doc = build();
  const bytes = doc.toArchive();
  const { label, nodes } = readTree(doc.toFiles().get('Document.xml') ?? '');
  const fileName = `${label.replace(/[^\w.-]+/g, '-') || 'part'}.FCStd`;

  $('title').textContent = label;
  $('status').textContent =
    `Built ${fileName} (${(bytes.length / 1024).toFixed(1)} KB). It opens in FreeCAD with this model tree:`;
  $('tree').innerHTML = renderNodes(nodes);

  const download = $('download') as HTMLAnchorElement;
  download.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  download.download = fileName;
  download.textContent = `Download ${fileName}`;
  download.hidden = false;
  download.addEventListener('click', () => ($('hint').hidden = false));
} catch (error) {
  // The library explains what it can't build (e.g. a hole crossing a round wall at an angle).
  $('title').textContent = 'The part could not be built';
  $('status').textContent = 'Fix src/part.ts and save; this page rebuilds automatically.';
  const message = $('error');
  message.textContent = error instanceof Error ? error.message : String(error);
  message.hidden = false;
}
