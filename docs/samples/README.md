# Sample Files

Real `.FCStd` files used as ground truth for the research in `../`. Each was downloaded verbatim
and unzipped for inspection — nothing here was hand-edited.

| File | Source | FreeCAD version | Why it's useful |
|---|---|---|---|
| `Test.FCStd` | [alanscodelog/freecad-useful-panel](https://github.com/alanscodelog/freecad-useful-panel/blob/master/Test.FCStd) | ~0.21 dev (2022/2023) | Smallest sample; has PartDesign `Body`/`Sketch`/`Pad`, plain `Part::Box`/`Part::Cylinder`, `App::Link`, a `Spreadsheet` — good variety in a small file. `Test-extracted/` has `Document.xml`, `GuiDocument.xml`, and `Box.Shape.brp` already unzipped for easy reading/grepping. |
| `EngineBlock.FCStd` | [FreeCAD/FreeCAD `data/examples/`](https://github.com/FreeCAD/FreeCAD/blob/main/data/examples/EngineBlock.FCStd) (official) | 26.3 (2026) | Part-workbench primitives + booleans (`Cut`/`Fusion`/`Common`) at a recent FreeCAD version; shows the modern `ShapeAppearance` view-provider scheme and `*.Shape.Map.txt` topological-naming side files. |
| `Circles.FCStd` | Written by FreeCAD 1.1.4 (`freecadcmd circles.py Circles.FCStd`, script in this folder) | 1.1.4 (2026-11-27) | A plate padded from a sketch with a round hole, a round blind pocket on top, and a padded circle (cylinder), with `Refine` off. Ground truth for circle curves, cylinder surfaces (including an *indirect* frame), seam edges with two pcurves, and `Part::GeomCircle` sketch geometry. Unlike the others, generated rather than downloaded. |
| `Arcs.FCStd` | Written by FreeCAD 1.1.4 (`freecadcmd arcs.py Arcs.FCStd`, script in this folder) | 1.1.4 (2026-11-27) | A rounded-rectangle pad with a slot pocketed through it, `Refine` off. Ground truth for arc edges (a circle curve with a parameter range, two vertices) and partial cylinder faces (two arcs + two straight edges, no seam), and `Part::GeomArcOfCircle` sketch geometry. Generated, not downloaded. |
| `draft_test_objects.FCStd` | [FreeCAD/FreeCAD `data/examples/`](https://github.com/FreeCAD/FreeCAD/blob/main/data/examples/draft_test_objects.FCStd) (official) | 26.3 (2026) | Draft workbench objects (wires, arrays, point lists) — source of the `Points`/`PlacementList`/`ScaleList` binary side-file naming convention. |

License: `EngineBlock.FCStd` and `draft_test_objects.FCStd` are official FreeCAD example files,
distributed with FreeCAD itself (LGPL-2.1-or-later project; example data files generally under a
permissive/CC license per FreeCAD's own conventions). `Test.FCStd` is from
[alanscodelog/freecad-useful-panel](https://github.com/alanscodelog/freecad-useful-panel), which is
licensed LGPL-2.1; it is redistributed here unmodified under that license, for format-research and
test-fixture use. None of these files are part of the published npm package (only `dist/` is).

These are also useful later as **round-trip test fixtures** (open with a real FreeCAD, or at
least re-parse with this library, to check a reader implementation) even though they weren't used
that way in this research pass (no FreeCAD install available — see `../implementation-strategy.md`
"Open risks").
