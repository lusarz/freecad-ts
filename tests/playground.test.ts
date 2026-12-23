import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { build } from '../playground/src/part.js';

// The playground (playground/, opened on StackBlitz) installs freecad-ts from npm; this keeps its
// starting part building against the current source. tests/freecad-open.test.ts opens it in FreeCAD.
describe('playground', () => {
  it('builds its starting part', () => {
    const files = unzipSync(build().toArchive());
    expect(strFromU8(files['Document.xml']!)).toContain('type="PartDesign::Body"');
  });
});
