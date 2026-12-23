// What `#fs` (see "imports" in package.json) resolves to outside Node.js: saveFCStd() needs a
// file system, so it fails with a pointer to the in-memory alternative.
export function writeFile() {
  return Promise.reject(
    new Error('saveFCStd() needs Node.js. In a browser, use document.toArchive() to get the file bytes.'),
  );
}
