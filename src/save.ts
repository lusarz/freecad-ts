import { writeFile } from 'node:fs/promises';
import type { FreeCADDocument } from './document/document.js';

/** Writes a document's `.FCStd` archive to disk. Thin convenience wrapper around
 * `FreeCADDocument.toArchive()` — use that directly if you need the bytes in memory instead
 * (e.g. to stream them, or in a non-Node environment). */
export async function saveFCStd(document: FreeCADDocument, filePath: string): Promise<void> {
  await writeFile(filePath, document.toArchive());
}
