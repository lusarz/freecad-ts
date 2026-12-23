// `#fs` is fs/promises in Node and browser/fs.js (which throws) everywhere else — see
// "imports" in package.json. A plain node: import would stop browser bundlers from bundling the
// library at all, even code that never calls saveFCStd.
import { writeFile } from '#fs';
import type { FreeCADDocument } from './document/document.js';

/** Writes a document's `.FCStd` archive to disk (Node.js only). Thin convenience wrapper around
 * `FreeCADDocument.toArchive()` — use that directly if you need the bytes in memory instead
 * (e.g. to stream them, or in a browser). */
export async function saveFCStd(document: FreeCADDocument, filePath: string): Promise<void> {
  await writeFile(filePath, document.toArchive());
}
