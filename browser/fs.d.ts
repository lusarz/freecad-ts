// Types for `#fs` (see "imports" in package.json): the one node:fs/promises function the library
// uses, which browser/fs.js also exports.
export function writeFile(path: string, data: Uint8Array): Promise<void>;
