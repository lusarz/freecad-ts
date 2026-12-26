# Property XML Serialization Reference

How each FreeCAD property type's `Save()`/`Restore()` renders as XML inside a `<Property>`
element. Sourced by reading `src/App/PropertyStandard.cpp`, `src/App/PropertyLinks.cpp`,
`src/Mod/Part/App/PropertyTopoShape.cpp` directly, and cross-checked against literal examples
pulled from the sample files. Every row below has at least one real-file confirmation unless
marked "(source only, not seen in samples)".

This is the mechanism used everywhere a `<Property name="..." type="...">` appears — document
properties, object properties, extension properties, and `GuiDocument.xml` `ViewProvider`
properties all go through the exact same `Property::Save(Writer&)` machinery.

## Scalars

| Type | XML | Example (real) |
|---|---|---|
| `App::PropertyString` | `<String value="..."/>` | `<String value="Cube"/>` |
| `App::PropertyBool` | `<Bool value="true"/>` / `"false"` | `<Bool value="false"/>` |
| `App::PropertyInteger` | `<Integer value="N"/>` | `<Integer value="1"/>` |
| `App::PropertyFloat`, `App::PropertyLength`, `App::PropertyDistance`, `App::PropertyAngle`, `App::PropertyPercent` and other float-based "quantity" subtypes | `<Float value="..."/>` | `<Float value="10.0000000000000000"/>` |
| `App::PropertyUUID` | `<Uuid value="8-4-4-4-12 uuid string"/>` | `<Uuid value="927ec78a-5fbe-4e5b-a638-e320ccc70e91"/>` |
| `App::PropertyColor` | `<PropertyColor value="N"/>` — packed 32-bit color as a decimal `uint32` | `<PropertyColor value="1836416768"/>` |
| `App::PropertyMap` | `<Map count="N">...<Item key="..." value="..."/>...</Map>` | `<Map count="0"></Map>` |

### `App::PropertyEnumeration`

Stores the selected index, and — when the enum's choice list isn't one of FreeCAD's built-in
static lists but a custom runtime list — the full choice list too:

```xml
<Property name="UnitSystem" type="App::PropertyEnumeration" status="1">
  <Integer value="0" CustomEnum="true"/>
  <CustomEnumList count="10">
    <Enum value="Standard (mm, kg, s, °)"/>
    <Enum value="MKS (m, kg, s, °)"/>
    ...
  </CustomEnumList>
</Property>
```

Without `CustomEnum="true"`, just `<Integer value="N"/>` (the reader resolves the enum's static
string list from the property's C++ registration, e.g. `MapMode`'s attachment-mode list).

### `App::PropertyMaterial`

```xml
<Property name="ShapeMaterial" type="App::PropertyMaterial" status="33">
  <PropertyMaterial ambientColor="858993408" diffuseColor="1836416768" specularColor="0"
                     emissiveColor="0" shininess="0.2000000029802322" transparency="0.0"/>
</Property>
```
All four colors are the same packed-uint32 encoding as `PropertyColor`.

## Vectors / geometry scalars (`src/App/PropertyGeo.cpp` family)

| Type | XML | Example (real) |
|---|---|---|
| `App::PropertyVector` | `<PropertyVector valueX="..." valueY="..." valueZ="..."/>` | `<PropertyVector valueX="10.0" valueY="10.0" valueZ="15.0"/>` |
| `App::PropertyMatrix` | `<Matrix ... 16 entries ... />` (source only, not seen in samples) | — |
| `App::PropertyPlacement` | `<PropertyPlacement Px Py Pz Q0 Q1 Q2 Q3 A Ox Oy Oz/>` | see below |

`App::PropertyPlacement` carries **both** a quaternion (`Q0..Q3`) *and* a redundant
axis+angle encoding (`A`=angle, `Ox,Oy,Oz`=axis) of the same rotation, plus position (`Px,Py,Pz`):

```xml
<PropertyPlacement Px="0.0000000000000000" Py="0.0000000000000000" Pz="0.0000000000000000"
                    Q0="0.0000000000000000" Q1="0.0000000000000000" Q2="0.0000000000000000"
                    Q3="1.0000000000000000" A="0.0000000000000000"
                    Ox="0.0000000000000000" Oy="0.0000000000000000" Oz="1.0000000000000000"/>
```
Identity placement: zero position, identity quaternion `(0,0,0,1)`, zero rotation angle around
an arbitrary (here `+Z`) axis. **Both encodings must be mutually consistent** (axis-angle must
represent the same rotation as the quaternion) — safest to always derive one from the other
rather than tracking them independently, to avoid producing a self-contradictory placement.

## Lists

General pattern for primitive lists — `App::PropertyIntegerList`, `App::PropertyFloatList`,
`App::PropertyBoolList`, `App::PropertyStringList` etc. — two possible encodings depending on
writer mode:

- **Inline XML** (small lists / `ForceXML` mode): `<FloatList count="N"><F v="..."/>...</FloatList>`
  (element tag varies per type: `<I v=.../>` for ints, `<F v=.../>` for floats, etc.)
- **External binary file** (default for larger lists): `<FloatList file="Name.bin"/>` — the actual
  values live in a small binary side-file (this is where `Points`, `Points1`, `PlacementList`,
  `ScaleList` etc. from the container-format doc come from).

`App::PropertyBoolList` specifically packs into a bitset string:
`<BoolList value="..."/>`.

`App::PropertyVectorList` (Draft wire points, B-spline poles, etc.) and `App::PropertyPlacementList`
(Draft `Array` instance placements) follow the external-binary-file pattern — this is the
`Points`/`Points1`/.../`PlacementList`/`PlacementList1`/... family from the container doc.
**Not fully reverse-engineered at the byte level in this pass** — if the library needs to *write*
these (e.g. to author a Draft `Array` or a `Wire`), budget time to determine the binary layout
empirically (likely a simple `count` + packed doubles, mirroring the inline XML shape) rather than
guessing from the outside.

## Links (`src/App/PropertyLinks.cpp`)

These point to other objects in the same (or another) document. All confirmed by reading
`PropertyLinks.cpp`'s `Save()` methods directly, plus matched against real examples.

| Type | XML (empty) | XML (populated) |
|---|---|---|
| `App::PropertyLink` | `<Link value=""/>` | `<Link value="Sketch"/>` |
| `App::PropertyLinkSub` | `<LinkSub value="" count="0"></LinkSub>` | `<LinkSub value="Sketch" count="2"><Sub value="Face1"/><Sub value="Edge3"/></LinkSub>` |
| `App::PropertyLinkSubList` | `<LinkSubList count="0"></LinkSubList>` | `<LinkSubList count="1"><Link obj="XY_Plane" sub=""/></LinkSubList>` |
| `App::PropertyLinkList` | `<LinkList count="N">...<Link value="Name"/>...</LinkList>` | (source only, not seen populated in samples) |

Real examples, verbatim from `Test.FCStd`:

```xml
<Property name="Profile" type="App::PropertyLinkSub">
  <LinkSub value="Sketch" count="0">
  </LinkSub>
</Property>
```
(a `LinkSub` can validly have `count="0"` while still naming a target object — `value` is the
linked object's name; the sub-elements, when present, are specific sub-shape names like `Face1`.)

```xml
<Property name="AttachmentSupport" type="App::PropertyLinkSubList">
  <LinkSubList count="1">
    <Link obj="XY_Plane" sub=""/>
  </LinkSubList>
</Property>
```

`PropertyLinkSub::Save()`, read directly from source, confirms the child element name is
`<Sub value="..."/>` (not e.g. `<SubElement>` or `<Element>` — easy to guess wrong):

```cpp
writer.Stream() << writer.ind() << "<LinkSub value=\"" << internal_name << "\" count=\""
                << _cSubList.size() << "\">" << std::endl;
...
writer.Stream() << writer.ind() << "<Sub value=\"" << encodeAttribute(sub) << "\"/>" << endl;
...
writer.Stream() << writer.ind() << "</LinkSub>" << endl;
```

A link whose target doesn't exist/was deleted serializes as `value=""` — not a dangling name.
**For round-tripping, link targets must be written and resolvable at restore time**; the
`<ObjectDeps>` dependency block (see `document-xml-schema.md`) exists specifically so the reader
restores referenced objects before the objects that link to them.

## Expressions

```xml
<Property name="ExpressionEngine" type="App::PropertyExpressionEngine" status="67108864">
  <ExpressionEngine count="0"></ExpressionEngine>
</Property>
```
Every attachable/expression-capable object carries this even when unused (`count="0"`); omitting
it then is fine. Populated form, as FreeCAD 1.1.4 saved it after
`sketch.setExpression("AttachmentOffset.Base.z", ...)`:

```xml
<ExpressionEngine count="1">
  <Expression path=".AttachmentOffset.Base.z" expression="Sketch.AttachmentOffset.Base.z + Pad.Length"/>
</ExpressionEngine>
```

Note the leading `.` in `path`. An object whose name is also a unit or constant (`mm`, `pi`)
can't be referred to: FreeCAD silently drops the expression on load
(`src/document/expression-names.ts` lists them). Expressions are evaluated on recompute, not on load, so the bound
property must be stored with its current value too. `newSketch(plane, { onTopOf })` writes this;
`tests/freecad-open.test.ts` edits a Pad's length in FreeCAD and checks the sketches follow.

## Shapes: `Part::PropertyPartShape`

This is the property that actually matters most and gets its own document:
see [`geometry-and-brep.md`](./geometry-and-brep.md). In short:

```xml
<Property name="Shape" type="Part::PropertyPartShape">
  <Part ElementMap="0.15.70200.4" file="Box.Shape.brp"/>
  <ElementMap/>
</Property>
```

`Save()`, read directly from `src/Mod/Part/App/PropertyTopoShape.cpp`, confirms the default
(non-`ForceXML`) path always externalizes to a file:

```cpp
writer.Stream() << writer.ind() << "<Part";
...
writer.Stream() << " ElementMap=\"" << version << '"';
bool binary = writer.getMode("BinaryBrep");
bool toXML = writer.isForceXML();
if (!toXML) {
    writer.Stream() << " file=\"" << writer.addFile(getFileName(binary ? ".bin" : ".brp").c_str(), this) << "\"/>\n";
}
```
— i.e. `ElementMap="0.15.70200.4"` is just a version tag on the (possibly-empty) topological
element map that follows as a sibling `<ElementMap>`/`<ElementMap2>` element, and `file="..."`
points at the actual BRep geometry, written by `TopoShape::exportBrep()` (effectively OCCT's
`BRepTools::Write`). **`<ElementMap/>` empty is valid** — seen exactly as-is on a plain
`Part::Box`'s `Shape` property. The populated, CDATA-heavy `<ElementMap2>` form (seen on
`Pad.AddSubShape`) is Topological Naming Problem bookkeeping, not required for the shape to load.
The version tag itself matters, though: an outdated one (including `""`) makes FreeCAD mark the
object `Touched` on load. FreeCAD 1.1.4 writes `ElementMap="15.70200.5"` — see
`geometry-and-brep.md`, "What can be skipped / stubbed safely".

## Extensions

Extension blocks (`<Extension type="Part::AttachExtension" name="AttachExtension">`) can carry
their own nested `<Properties>` using the exact same mechanism — an extension is really just a
mixin that contributes extra properties to the object, serialized the same way.

## Sources

- `src/App/PropertyStandard.cpp`, `src/App/PropertyLinks.cpp`, `src/App/PropertyGeo.cpp`,
  `src/Mod/Part/App/PropertyTopoShape.cpp` on FreeCAD `main` — read directly
- Direct inspection of `docs/samples/*`
