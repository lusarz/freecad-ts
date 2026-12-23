import { strToU8, zipSync } from 'fflate';

/** Builds the `.FCStd` zip archive bytes from a map of entry path -> text content.
 *
 * Per docs/fcstd-container-format.md: `.FCStd` is a plain DEFLATE zip with no `mimetype`-style
 * first-entry convention, so there's nothing beyond standard zip assembly here. Real FreeCAD
 * also sets the archive-level zip comment to `"FreeCAD Document"`; fflate's `zipSync` only
 * supports per-*file* comments (APPNOTE 4.4.26), not a whole-archive comment, so that one
 * byte-level fidelity detail is intentionally not reproduced (it's cosmetic — see
 * docs/fcstd-container-format.md).
 */
export function buildFCStdArchive(entries: ReadonlyMap<string, string>): Uint8Array<ArrayBuffer> {
  // Typed precisely (not plain Uint8Array) so callers can pass the bytes to `new Blob([...])`:
  // BlobPart rejects Uint8Array<ArrayBufferLike>, which might be a SharedArrayBuffer view.
  const zippable: Record<string, Uint8Array> = {};
  for (const [path, content] of entries) {
    zippable[path] = strToU8(content);
  }
  return zipSync(zippable);
}
