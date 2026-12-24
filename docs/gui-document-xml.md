# `GuiDocument.xml`

Optional (per the FreeCAD wiki and corroborated structurally — it's a sibling file to
`Document.xml`, read by a separate `signalRestoreDocument`/GUI-layer hook, not by the core
`App::Document::Restore()` path). Console/headless FreeCAD (`FreeCADCmd`) never reads it. When a
GUI session opens a file that lacks it, FreeCAD builds default `ViewProvider`s for every object,
**but leaves every object hidden**, whatever `Visibility` says in `Document.xml`.

**So a file meant for the GUI needs a `GuiDocument.xml` with at least each object's `Visibility`.**
Checked in the FreeCAD 1.1.4 GUI (2026-12-24): a file saved by FreeCAD itself opens with its Body
and Tip visible, and with everything hidden once `GuiDocument.xml` is removed from the zip. This
library writes only `Visibility` and a camera (`src/document/gui-xml-writer.ts`); FreeCAD's defaults cover
colors and tree expansion. `tests/freecad-gui.test.ts` guards it.

**It must come after every `.brp` in the zip.** FreeCAD reads entries in the order it registered
them, so with `GuiDocument.xml` before the shapes the GUI loads every shape null: the tree looks
right and the 3D view is empty. `freecadcmd` never reads the file, so it doesn't notice.

## Root

```xml
<?xml version='1.0' encoding='utf-8'?>
<Document SchemaVersion="1" FileVersion="1" Split="0" HasExpansion="1">
```
Note this is a **separate, much smaller `SchemaVersion`** (`"1"`) than `Document.xml`'s
`SchemaVersion="4"` — they're independently versioned.

## Tree expansion state

```xml
<Expand count="2">
  <Expand name="Parts" count="1">
    <Expand name="Body"/>
  </Expand>
  <Expand name="Model" count="1">
    <Expand name="Body002"/>
  </Expand>
</Expand>
```
Mirrors which tree-view groups were expanded. Cosmetic only.

## `<ViewProviderData>` — one `<ViewProvider>` per object

```xml
<ViewProviderData Count="31">
  <ViewProvider name="Origin" expanded="0" Extensions="True">
    <Extensions Count="1">
      <Extension type="Gui::ViewProviderLinkObserver" name="ViewProviderLinkObserver"></Extension>
    </Extensions>
    <Properties Count="10" TransientCount="0">
      <Property name="DisplayMode" type="App::PropertyEnumeration" status="1">
        <Integer value="0"/>
      </Property>
      <Property name="Visibility" type="App::PropertyBool" status="1">
        <Bool value="false"/>
      </Property>
      ...
    </Properties>
  </ViewProvider>
  ...
</ViewProviderData>
```

Matched to `Document.xml` objects **by `name`**, one-to-one — a `ViewProvider` entry exists per
`DocumentObject`. Properties use the **exact same `Property`/value-element serialization** as
everywhere else in FreeCAD (see `property-serialization.md`) — this isn't a separate format, just
a different property set (view/rendering properties instead of geometric/parametric ones):
`DisplayMode` (enum: Wireframe/Flat Lines/Shaded/...), `Visibility` (bool), `Selectable` (bool),
`ShowInTree` (bool), `LineWidth`/`PointSize` (float), colors and materials (see below), etc.

## Colors and materials

Two generations observed across the sampled FreeCAD versions:

- **Legacy (≤ ~0.21, seen in the 2022/2023 sample)**: `ShapeColor` (single `App::PropertyColor`),
  `DiffuseColor` (per-face color array), stored as small side-files
  `<Object>.ViewObject.DiffuseColor.bin`, `...LineColorArray.bin`, `...PointColorArray.bin`.
  Also seen: `ShapeMaterial` as a full `App::PropertyMaterial` (ambient/diffuse/specular/emissive/
  shininess/transparency — see `property-serialization.md`).
- **Modern (≥ ~1.0, seen in the 2026 samples)**: unified `App::PropertyMaterialList`
  ("ShapeAppearance") replacing the separate `ShapeColor`/`DiffuseColor`/`ShapeMaterial` trio,
  backed by anonymously-numbered side files (`ShapeAppearance`, `ShapeAppearance1`, ...,
  `LineColorArray`, `LineColorArray1`, ..., `PointColorArray`, `PointColorArray1`, ...,
  `MaterialList`, `MaterialList1`, ...).

**If targeting current FreeCAD (1.x+), use the modern `ShapeAppearance`/`PropertyMaterialList`
scheme** — it's what a current FreeCAD GUI will actually write and expect; the legacy scheme is a
compatibility fallback, not the preferred target.

## Camera

```xml
<Camera extra="0" id="1" binding="0" settings="PerspectiveCamera {&#10;  position 138.31764 -54.357361 97.576981&#10;  orientation 0.57109517 0.4028351 0.71524417  1.5569026&#10;  nearDistance 131.97234&#10;  farDistance 206.56517&#10;  focalDistance 170.68329&#10;  heightAngle 0.78539819&#10;&#10;}&#10;## overrideMode: As Is"/>
```

One per document (appears right before the closing `</Document>` tag, i.e. outside
`<ViewProviderData>`). The `settings` attribute is a literal, XML-entity-escaped (`&#10;` = `\n`)
**Open Inventor / Coin3D camera-node description string** (`PerspectiveCamera { ... }`), not a
FreeCAD-specific format — it's the serialized form of a Coin3D `SoCamera` node. Optional, but
when absent FreeCAD 1.1.4 does **not** fit the view: it opens looking straight down at about 4 mm
around the origin, so the user has to press "Fit all". This library writes an isometric
`OrthographicCamera` as tall as the document's bounding-box diagonal, which is what "Fit all" gives
(`src/document/camera.ts`); newlines in `settings` aren't required.

## Sources

- FreeCAD wiki: *File Format FCStd* (console vs. GUI mode distinction)
- Direct inspection of `docs/samples/Test/GuiDocument.xml`, `EngineBlock/GuiDocument.xml`,
  `draft/GuiDocument.xml`
