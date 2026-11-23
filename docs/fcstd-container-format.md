# The `.FCStd` Container

## It's a plain zip

`.FCStd` is a standard zip archive (DEFLATE compression, written by FreeCAD via the `zipios++`
library). There is **no** `mimetype`-as-first-stored-entry convention like ODF/OOXML — it's just
a normal zip with FreeCAD-specific entry names at the root.

Confirmed directly:
```
$ file EngineBlock.FCStd
EngineBlock.FCStd: Zip archive data, at least v2.0 to extract, compression method=deflate
```

FreeCAD also sets the **zip archive comment** to the literal string `FreeCAD Document`
(verified with Python's `zipfile.ZipFile(...).comment == b'FreeCAD Document'`). This isn't required
for FreeCAD to open the file, but it's a one-line fidelity detail worth matching — some tools fingerprint
files by this comment.

Any standard Node zip library that can write plain (non-Zip64, unless truly needed) DEFLATE zip
archives should produce something FreeCAD can read — there's nothing exotic in the container itself.
The complexity is entirely in the *contents*.

## Entry layout

From unzipping real files (`unzip -l`), the archive root holds:

| Entry | Required? | Purpose |
|---|---|---|
| `Document.xml` | **Yes** | The only file FreeCAD-without-GUI (console/`FreeCADCmd`) reads. Document metadata + the full object graph + every object's properties. |
| `GuiDocument.xml` | No | GUI-only view state: per-object `ViewProvider`s (color, visibility, display mode...) + camera. Per the FreeCAD wiki: "If FreeCAD is run in console mode (without the GUI), only `Document.xml` will be used." |
| `<ObjectName>.<PropertyName>.brp` | Conditionally | OCCT ASCII BRep geometry for any `Part::PropertyPartShape` property (i.e. any `Part::Feature`-derived object's `Shape`). One file per shape-bearing property. See [`geometry-and-brep.md`](./geometry-and-brep.md). |
| `<ObjectName>.<PropertyName>.Map.txt` | No | Topological naming map (element history) for a shape, e.g. `Cut.Shape.Map.txt`. Only present for objects that went through boolean/feature operations with topological naming enabled. Safe to omit — it's TNP (Topological Naming Problem) robustness metadata, not required for the shape itself to load. |
| `StringHasher.Table.txt` | No | Backing table for the document's `StringHasher` (string interning used by element maps, above a size threshold). Absent in small files (inlined as `<StringHasher2>` CDATA instead — see `document-xml-schema.md`). |
| `thumbnails/Thumbnail.png` | No | 128×128 (observed sizes vary) PNG used by file browsers / FreeCAD's "Recent files" preview. Lowercase `thumbnails/`. |
| `Points`, `Points1`, `Points2`, ... | No | Binary point-list blobs for `App::PropertyVectorList` (Draft wires, B-splines, etc.) — one anonymous numbered file per such property per object. |
| `PlacementList`, `PlacementList1`, ... | No | Binary blobs for `App::PropertyPlacementList` (Draft `Array` objects etc.). |
| `ScaleList`, `ScaleList1`, ... | No | Binary blobs for `App::PropertyVectorList` used as non-uniform scale lists (Draft `Array`). |
| `ShapeAppearance`, `ShapeAppearance1`, ... | No | Binary material-array blobs backing `App::PropertyMaterialList` (modern per-face appearance, FreeCAD ≥ ~1.0). |
| `LineColorArray`, `PointColorArray`, `LineColorArray1`, ... | No | Binary color-array blobs for per-vertex/per-edge override colors (`App::PropertyColorList`). Present even when the modern `ShapeAppearance` property has superseded the legacy `DiffuseColor`. |
| `MaterialList`, `MaterialList1`, ... | No | Binary blob backing multi-material `App::PropertyMaterialList` for compound shapes. |
| `<ObjectName>.ViewObject.DiffuseColor.bin`, `...LineColorArray.bin`, `...PointColorArray.bin` | No (legacy) | Pre-1.0 per-object naming style for the same kind of color-array data (seen in the 2022/2023 `Test.FCStd`; the 2026 `EngineBlock.FCStd`/`draft_test_objects.FCStd` use the anonymous numbered-file style above instead — see version note below). |
| `*.svg` | No | TechDraw template files, when the document uses the TechDraw workbench. |

**Version-dependent naming**: between the 2022-era sample and the 2026-era samples, FreeCAD changed
how it names the little binary color/array side-files for `ViewObject` properties — from
`<Object>.ViewObject.<Prop>.bin` to bare, anonymously-incrementing names (`LineColorArray`,
`LineColorArray1`, `LineColorArray2`, ...) matched up by *document order*, not by name. **Don't
hardcode either naming scheme as "the" format** — treat the exact filename as whatever
`writer.addFile(...)` (the FreeCAD `Base::Writer` file-registration call) decides, and when *writing*
files ourselves we control this naming completely, so it only matters for *reading*/round-tripping
real FreeCAD files later.

## What's actually mandatory to open successfully

Deduced from the wiki + corroborated by the `Document::restore()` code path (see
`document-xml-schema.md`):

- `Document.xml` must exist and be well-formed, with a `<Document>` root carrying
  `SchemaVersion="4"`.
- Every object declared in `<Objects>` should have corresponding `<ObjectData>` — FreeCAD's
  reader tolerates *some* missing/malformed object data (it logs an error and marks a
  "partial restore"), but that's a degraded/error path, not a target to design for.
- Every `Part::PropertyPartShape` (`Shape`) property referencing a `file="X.brp"` needs that
  file present and parseable, **because FreeCAD does not recompute the shape on load** (see
  [`geometry-and-brep.md`](./geometry-and-brep.md) for the source-level proof). An object with
  a `Shape` property but a missing/empty `.brp` file opens with a null/empty shape — it does not
  silently become correct again.
- `GuiDocument.xml` is optional; when absent, FreeCAD (GUI mode) falls back to default
  `ViewProvider`s and a default camera for every object, same as "a brand-new object just added
  to the tree." This is the easiest piece of the format to skip for an MVP without breaking
  "can open it in FreeCAD."

## Minimal viable write strategy (for the container itself)

For a first cut: write `Document.xml` (+ one `.brp` per shape-bearing object, see the geometry
doc) and skip `GuiDocument.xml`, `StringHasher.Table.txt`, `*.Map.txt`, and the thumbnail entirely.
FreeCAD should open such a file and simply build default view providers, same as it does for any
object you create that hasn't been shown yet. This needs to be verified against a real FreeCAD
install before being trusted as a hard guarantee (not done in this research pass — see
[`implementation-strategy.md`](./implementation-strategy.md) open risks).

## Sources

- [FreeCAD-documentation wiki: File Format FCStd](https://github.com/FreeCAD/FreeCAD-documentation/blob/main/wiki/File_Format_FCStd.md)
- [FreeCAD DevTalk: "FCStd format documentation"](https://devtalk.freecad.org/t/fcstd-format-documentation/6902)
- Direct inspection of `Test.FCStd`, `EngineBlock.FCStd`, `draft_test_objects.FCStd` (this repo, `docs/samples/`)
- `src/App/Document.cpp`, `src/App/Writer.cpp`/`src/Base/Writer.cpp` (FreeCAD GitHub `main`)
