import type { FreeCADDocument } from '../src/document/document.js';
import { build as enclosureLid } from '../examples/enclosure-lid.js';
import { build as lBracket } from '../examples/l-bracket.js';
import { build as mountingPlate } from '../examples/mounting-plate.js';

/** Every example in examples/, as [file name, build function] — keep in sync with that folder
 * (tests/examples.test.ts checks it is). */
export const EXAMPLES: readonly (readonly [string, () => FreeCADDocument])[] = [
  ['enclosure-lid.ts', enclosureLid],
  ['l-bracket.ts', lBracket],
  ['mounting-plate.ts', mountingPlate],
];
