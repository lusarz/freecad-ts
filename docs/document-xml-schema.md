# `Document.xml` Schema

This is the file FreeCAD actually depends on. Everything below is transcribed from real files
(`docs/samples/`) and cross-checked against `src/App/Document.cpp` (`Document::Save`,
`Document::importObjects`/`readObjects`, `afterRestore`) on the FreeCAD GitHub `main` branch.

## Root element

```xml
<?xml version='1.0' encoding='utf-8'?>
<!--
 FreeCAD Document, see https://www.freecad.org for more information...
-->
<Document SchemaVersion="4" ProgramVersion="26.3R48259 (Git)" FileVersion="1" StringHasher="1">
```

Confirmed straight from `Document.cpp`'s save code:

```cpp
writer.Stream() << R"(<Document SchemaVersion="4" ProgramVersion=")"
                << Application::Config()["BuildVersionMajor"] << "."
                << Application::Config()["BuildVersionMinor"] << "R"
                << Application::Config()["BuildRevision"] << "\" FileVersion=\""
                << writer.getFileVersion() << "\" StringHasher=\"1\">\n";
```

- **`SchemaVersion="4"`** — observed identical in a 2022/2023-era file and 2026-era files. Treat
  this as *the* target schema version; it has apparently been stable for years.
- **`ProgramVersion`** — free-form string, cosmetic. On restore, if absent, the reader just sets
  `reader.ProgramVersion = "pre-0.14"` as a fallback — not load-critical. Safe to put any
  plausible-looking version string (or our own tool's identity) here.
- **`FileVersion`** — small integer, currently `"1"` in all samples; used by the reader to decide
  about backward-compat quirks in specific property types. Write `"1"`.
- **`Uid`** — sometimes present as a root attribute (seen in the 2022 sample), sometimes not (2026
  samples only have it as a `Property` inside `<Properties>`, see below). Either way the document
  also always carries a `Property name="Uid" type="App::PropertyUUID"` — that's the one that
  matters; the root attribute looks like an older/alternate code path and isn't required.
- **`StringHasher="1"`** — just a flag that a `<StringHasher>`/`<StringHasher2>` block follows.

## `<StringHasher>` / `<StringHasher2>`

```xml
<StringHasher saveall="0" threshold="0" count="0" new="1"/>
<StringHasher2  count="35">
<![CDATA[
-1.0 0:;SKT
-1.c.1 g1v1
...
]]>
</StringHasher2>
```

This backs the topological-naming "element map" string interning table (see
`geometry-and-brep.md` for what element maps are). When the table is small it's inlined as CDATA
(`<StringHasher2>`); above a size threshold it's spilled to a side file
(`<StringHasher2 file="StringHasher.Table.txt"/>`, seen in `EngineBlock.FCStd`).

**For an MVP writer: emit `<StringHasher saveall="0" threshold="0" count="0" new="1"/>`
followed by an empty `<StringHasher2  count="0">` (empty CDATA).** The table itself only matters
for topological-naming robustness under later edits inside FreeCAD, but the *element* is required:
**corrected 2026-11-27** — this page originally said `<StringHasher2>` could be omitted. Opening
such a file in FreeCAD 1.1.4 fails with `Invalid Document.xml: End of document reached` and
loads no objects, because with `new="1"` the restore code reads the next `StringHasher2` element
unconditionally and scans to the end of the file looking for it. `tests/freecad-open.test.ts`
guards this.

## `<Properties>` — document-level metadata

```xml
<Properties Count="17" TransientCount="3">
  <_Property name="FileName" type="App::PropertyString" status="50331649"/>
  <_Property name="Tip" type="App::PropertyLink" status="33554433"/>
  <_Property name="TransientDir" type="App::PropertyString" status="50331649"/>
  <Property name="Comment" type="App::PropertyString">
    <String value=""/>
  </Property>
  <Property name="Company" type="App::PropertyString">
    <String value=""/>
  </Property>
  <Property name="CreatedBy" type="App::PropertyString" status="1">
    <String value="Werner Mayer"/>
  </Property>
  <Property name="CreationDate" type="App::PropertyString" status="16777217">
    <String value="Sat May 28 11:04:52 2011 "/>
  </Property>
  <Property name="Id" type="App::PropertyString" status="1">
    <String value="7e6fda62-e852-4edf-8e2d-823c3bec83ea"/>
  </Property>
  <Property name="Label" type="App::PropertyString" status="16777217">
    <String value="EngineBlock"/>
  </Property>
  <Property name="LastModifiedBy" type="App::PropertyString"><String value=""/></Property>
  <Property name="LastModifiedDate" type="App::PropertyString" status="16777217">
    <String value="2026-09-27T15:24:32Z"/>
  </Property>
  <Property name="License" type="App::PropertyString" status="1">
    <String value="Creative Commons Attribution-ShareAlike"/>
  </Property>
  <Property name="LicenseURL" type="App::PropertyString" status="1">
    <String value="https://creativecommons.org/licenses/by-sa/4.0/"/>
  </Property>
  <Property name="Material" type="App::PropertyMap" status="1"><Map count="0"></Map></Property>
  <Property name="Meta" type="App::PropertyMap" status="1"><Map count="0"></Map></Property>
  <Property name="ShowHidden" type="App::PropertyBool" status="1"><Bool value="false"/></Property>
  <Property name="TipName" type="App::PropertyString" status="83886080"><String value=""/></Property>
  <Property name="Uid" type="App::PropertyUUID" status="16777217">
    <Uuid value="927ec78a-5fbe-4e5b-a638-e320ccc70e91"/>
  </Property>
</Properties>
```

Key points:

- `<_Property .../>` (leading underscore, self-closing, no value child) marks a **transient**
  property — declared so the reader knows its type/status, but deliberately *not* persisted with
  a value (`FileName`, `Tip`, `TransientDir` are always like this — they're runtime-only).
  `Count` is the total property count including these; `TransientCount` is how many of them are
  transient.
- Every other property is `<Property name=... type=...>` wrapping one value element, whose shape
  depends on `type` — see [`property-serialization.md`](./property-serialization.md) for the full
  type → XML mapping (this is the same mechanism used for every object's properties, not just the
  document's).
- `Uid` must be a valid UUID string (`App::PropertyUUID`, rendered as `<Uuid value="..."/>`).
  Generate a fresh one per document.
- Minimal document properties a writer should set: `Comment`, `Company`, `CreatedBy`, `CreationDate`,
  `Id`, `Label` (the document's display name), `LastModifiedBy`, `LastModifiedDate`, `License`,
  `LicenseURL`, `Material` (empty map), `Meta` (empty map), `ShowHidden`, `TipName`, `Uid`.
  All of these except `Uid`/`Label` can be empty strings / false and FreeCAD is fine with it —
  they aren't load-critical, just metadata FreeCAD's "Document properties" GUI panel would show.

## `<Objects>` — the object graph header

```xml
<Objects Count="31" Dependencies="1">
  <ObjectDeps Name="Box" Count="0"/>
  <ObjectDeps Name="Spreadsheet" Count="0"/>
  <ObjectDeps Name="Body" Count="4">
    <Dep Name="Origin"/>
    <Dep Name="Sketch"/>
    <Dep Name="Pad"/>
    <Dep Name="LCS_1"/>
  </ObjectDeps>
  ...
  <Object type="Part::Box" name="Box" id="436" revision="2" />
  <Object type="Spreadsheet::Sheet" name="Spreadsheet" id="437" revision="0" />
  <Object type="PartDesign::Body" name="Body" id="438" revision="21" />
  ...
</Objects>
```

Two parts:

1. **`<ObjectDeps>` block** (one per object, only present when `Dependencies="1"`) — lists which
   *other* objects this one depends on (by name), used by the reader to resolve restore order and
   detect cycles. An object with no dependencies still gets a `Count="0"` entry.
2. **Flat `<Object .../>` list** — every object in the document, with its FreeCAD **type name**
   (`type`, e.g. `"Part::Box"`, `"PartDesign::Pad"`, `"Sketcher::SketchObject"` — this is what
   FreeCAD uses to look up which C++/Python class to instantiate), its **internal name** (`name` —
   must be a valid, document-unique identifier; FreeCAD auto-suffixes duplicates like `Box`,
   `Box001`, `Box002`...), an internal **`id`** (monotonic, document-scoped, not required to be
   meaningful — just needs to be present/unique per the samples), and a **`revision`** (an edit
   counter — `"0"` for a freshly created, never-recomputed object is fine).

**For a from-scratch writer**: it's simplest and safe to set `Dependencies="0"` and omit the
`<ObjectDeps>` blocks entirely — but then **object order in this list must itself be a valid
topological order** (every object's dependencies must appear before it), because without the
explicit dependency graph FreeCAD's reader presumably falls back to document order for restore
sequencing. This wasn't verified empirically (no local FreeCAD) — treat as a design rule to follow
regardless (write parents/references before dependents), since it's correct either way.

## `<ObjectData>` — each object's actual properties

```xml
<ObjectData Count="31">
  <Object name="Box" Extensions="True">
    <Extensions Count="1">
      <Extension type="Part::AttachExtension" name="AttachExtension">
      </Extension>
    </Extensions>
    <Properties Count="18" TransientCount="1">
      <_Property name="_ElementMapVersion" type="App::PropertyString" status="234881024"/>
      <Property name="AttacherType" type="App::PropertyString" status="8">
        <String value="Attacher::AttachEngine3D"/>
      </Property>
      <Property name="AttachmentOffset" type="App::PropertyPlacement" status="8">
        <PropertyPlacement Px="0.0" Py="0.0" Pz="0.0" Q0="0.0" Q1="0.0" Q2="0.0" Q3="1.0"
                            A="0.0" Ox="0.0" Oy="0.0" Oz="1.0"/>
      </Property>
      <Property name="Height" type="App::PropertyLength">
        <Float value="10.0000000000000000"/>
      </Property>
      <Property name="Label" type="App::PropertyString" status="134217728">
        <String value="Cube"/>
      </Property>
      <Property name="Length" type="App::PropertyLength">
        <Float value="10.0000000000000000"/>
      </Property>
      <Property name="Placement" type="App::PropertyPlacement" status="8388608">
        <PropertyPlacement Px="0.0" Py="0.0" Pz="0.0" Q0="0.0" Q1="0.0" Q2="0.0" Q3="1.0"
                            A="0.0" Ox="0.0" Oy="0.0" Oz="1.0"/>
      </Property>
      <Property name="Shape" type="Part::PropertyPartShape">
        <Part ElementMap="0.15.70200.4" file="Box.Shape.brp"/>
        <ElementMap/>
      </Property>
      <Property name="Visibility" type="App::PropertyBool" status="648">
        <Bool value="true"/>
      </Property>
      <Property name="Width" type="App::PropertyLength">
        <Float value="10.0000000000000000"/>
      </Property>
    </Properties>
  </Object>
  ...
</ObjectData>
```

(trimmed — the real `Box` object also has `AttachmentSupport`, `ColoredElements`,
`ExpressionEngine`, `MapMode`, `MapPathParameter`, `MapReversed`, `Support`, `TreeRank` — all
standard properties any `Part::AttachExtension`-bearing object gets; see
`docs/samples/Test-Document.xml` for the complete object.)

Structure, every level:

- `<ObjectData Count="N">` — `N` must equal `<Objects Count="N">`.
- `<Object name="...">` — matched by `name` to the entry in `<Objects>`'s flat list.
- `Extensions="True"` (optional attribute) — present only when the object has C++/Python
  "feature extensions" attached (`Part::AttachExtension` for attachable objects,
  `Gui::ViewProviderLinkObserver`, etc.). When present, a sibling `<Extensions Count="N">` block
  lists each one by `type`/`name`, each itself possibly containing its own nested `<Properties>`.
  **Can be omitted for a plain object with no extensions** (e.g. a hand-built `Part::Feature`
  that doesn't need attachment support).
- `<Properties Count="N" TransientCount="M">` — same mechanism as the document-level properties
  above: `<_Property .../>` for transient/no-value, `<Property name type status?>value-element
  </Property>` otherwise. See [`property-serialization.md`](./property-serialization.md) for the
  full catalog of value-element shapes per type.
- **`status` is a bitmask**, decoded from `src/App/Property.h`'s `Property::Status` enum
  (bit → meaning): `0 Touched, 1 Immutable, 2 ReadOnly, 3 Hidden, 4 Transient, 5 MaterialEdit,
  6 NoMaterialListEdit, 7 Output, 8 LockDynamic, 9 NoModify, 10 PartialTrigger, 11 NoRecompute,
  12 Input, 13 Ordered, 14 EvalOnRestore, 15 Busy, 16 CopyOnChange, 17 UserEdit, 18 DisableNotify`,
  plus bits 21–28 mirroring the property's *static* declared type flags (`PropDynamic`,
  `PropNoPersist`, `PropNoRecompute`, `PropReadOnly`, `PropTransient`, `PropHidden`, `PropOutput`,
  `PropInput`). **This is a fidelity/UI-behavior detail, not a load-blocking one** — when
  authoring objects from scratch, it's reasonable to omit `status` (defaults to `0`) on properties
  we control, and only worry about reproducing it when round-tripping a file FreeCAD itself wrote.

## Order dependency: `<Objects>` list order vs. `<ObjectData>` order

Both samples show the flat `<Object>` list under `<Objects>` and the `<Object name=...>` entries
under `<ObjectData>` in the *same* order, and that order is a valid dependency order (planes/axes
before sketches, sketches before pads, etc.). This is almost certainly load-bearing — write objects
in dependency order (parents and link targets before the objects that reference them) in both
places.

## Sources

- `src/App/Document.cpp` on FreeCAD `main` (`Save`, `readObjects`, `importObjects`, `afterRestore`) — read directly, not summarized
- `src/App/Property.h` on FreeCAD `main` (`Property::Status` enum) — read directly
- Direct inspection of `docs/samples/Test.FCStd`, `EngineBlock.FCStd`, `draft_test_objects.FCStd`
