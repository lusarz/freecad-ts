# Writes docs/samples/Circles.FCStd with FreeCAD 1.1.4: freecadcmd docs/samples/circles.py <out.FCStd>
# Ground truth for circle/cylinder BRep records (see docs/geometry-and-brep.md, "Circles").
import FreeCAD, Part, sys
V=FreeCAD.Vector
doc = FreeCAD.newDocument("C")
b = doc.addObject("PartDesign::Body","Body")
xy=[o for o in b.Origin.OriginFeatures if o.Role=="XY_Plane"][0]
def poly(sk, pts):
    for i in range(len(pts)):
        a=pts[i];c=pts[(i+1)%len(pts)]
        sk.addGeometry(Part.LineSegment(V(a[0],a[1],0),V(c[0],c[1],0)))
sk = b.newObject("Sketcher::SketchObject","Sketch"); sk.AttachmentSupport=(xy,[""]); sk.MapMode="FlatFace"
poly(sk,[(0,0),(20,0),(20,10),(0,10)])
sk.addGeometry(Part.Circle(V(5,5,0),V(0,0,1),2))
pad=b.newObject("PartDesign::Pad","Pad"); pad.Profile=sk; pad.Length=5
sk2 = b.newObject("Sketcher::SketchObject","Sketch001"); sk2.AttachmentSupport=(xy,[""]); sk2.MapMode="FlatFace"
sk2.AttachmentOffset=FreeCAD.Placement(V(0,0,5),FreeCAD.Rotation())
sk2.addGeometry(Part.Circle(V(14,5,0),V(0,0,1),3))
pk=b.newObject("PartDesign::Pocket","Pocket"); pk.Profile=sk2; pk.Length=2
b2 = doc.addObject("PartDesign::Body","Body001")
xy2=[o for o in b2.Origin.OriginFeatures if o.Role=="XY_Plane"][0]
sk3 = b2.newObject("Sketcher::SketchObject","Sketch002"); sk3.AttachmentSupport=(xy2,[""]); sk3.MapMode="FlatFace"
sk3.addGeometry(Part.Circle(V(0,0,0),V(0,0,1),4))
pad2=b2.newObject("PartDesign::Pad","Pad001"); pad2.Profile=sk3; pad2.Length=3
for o in (pad,pk,pad2): o.Refine=False
doc.recompute()
for o in (pad,pk,pad2): print("R", o.Name, o.Shape.Volume, len(o.Shape.Faces), len(o.Shape.Edges), len(o.Shape.Vertexes), o.Shape.isValid())
doc.saveAs(sys.argv[-1])
