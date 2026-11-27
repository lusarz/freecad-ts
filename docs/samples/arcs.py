# Writes docs/samples/Arcs.FCStd with FreeCAD 1.1.4: freecadcmd docs/samples/arcs.py <out.FCStd>
# Ground truth for arc edges and partial cylinder faces (see docs/geometry-and-brep.md, "Arcs").
import FreeCAD, Part, sys, math
V=FreeCAD.Vector
doc = FreeCAD.newDocument("A")
def body(name):
    b = doc.addObject("PartDesign::Body", name)
    xy=[o for o in b.Origin.OriginFeatures if o.Role=="XY_Plane"][0]
    return b, xy
def sketch(b, xy, name, off=0):
    sk = b.newObject("Sketcher::SketchObject", name); sk.AttachmentSupport=(xy,[""]); sk.MapMode="FlatFace"
    sk.AttachmentOffset=FreeCAD.Placement(V(0,0,off),FreeCAD.Rotation())
    return sk
def arc(sk, cx, cy, r, a0, a1):  # degrees, counter-clockwise from a0 to a1
    sk.addGeometry(Part.ArcOfCircle(Part.Circle(V(cx,cy,0),V(0,0,1),r), math.radians(a0), math.radians(a1)))
def line(sk, a, b): sk.addGeometry(Part.LineSegment(V(a[0],a[1],0),V(b[0],b[1],0)))
# Body: rounded rectangle 30x20, r=3, padded 5; slot pocket through
b, xy = body("Body")
sk = sketch(b, xy, "Sketch")
w,h,r = 30,20,3
line(sk,(r,0),(w-r,0)); arc(sk,w-r,r,r,270,360)
line(sk,(w,r),(w,h-r)); arc(sk,w-r,h-r,r,0,90)
line(sk,(w-r,h),(r,h)); arc(sk,r,h-r,r,90,180)
line(sk,(0,h-r),(0,r)); arc(sk,r,r,r,180,270)
pad=b.newObject("PartDesign::Pad","Pad"); pad.Profile=sk; pad.Length=5
sk2 = sketch(b, xy, "Sketch001", 5)
line(sk2,(8,8),(20,8)); arc(sk2,20,10,2,270,450); line(sk2,(20,12),(8,12)); arc(sk2,8,10,2,90,270)
pk=b.newObject("PartDesign::Pocket","Pocket"); pk.Profile=sk2; pk.Type=1
for o in (pad,pk): o.Refine=False
doc.recompute()
for o in (pad,pk): print("R", o.Name, o.Shape.Volume, len(o.Shape.Faces), o.Shape.isValid())
doc.saveAs(sys.argv[-1])
