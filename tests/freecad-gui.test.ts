import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { rotationFromAxisAngle } from '../src/math/quaternion.js';
import { saveFCStd } from '../src/save.js';
import { EXAMPLES } from './examples.js';

/**
 * Opens library-written files in the real FreeCAD GUI, which `freecadcmd` can't stand in for: it
 * has no view and ignores GuiDocument.xml, so it can't see objects opening hidden, or shapes lost
 * because GuiDocument.xml comes before them in the archive (both have happened), or the camera. FreeCAD runs in a
 * private headless Sway session, so nothing shows on screen. Skipped unless `freecad` and `sway`
 * are installed (e.g. in CI).
 */
const isInstalled = (command: string): boolean => {
  try {
    execFileSync('which', [command], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

// Runs inside FreeCAD: opens each file and writes what the GUI shows to result.json.
const PROBE = `
import json, math, os, re, traceback
import FreeCAD, FreeCADGui
from PySide import QtCore, QtWidgets
folder = os.environ["PROBE_DIR"]
result = {}
# Its page would cover the 3D view, and FreeCAD doesn't move the camera of a covered view
FreeCAD.ParamGet("User parameter:BaseApp/Preferences/Mod/Start").SetBool("ShowOnStartup", False)
def camera(view):
    text = view.getCamera()
    number = lambda name, n: [float(x) for x in re.search(name + r"((?:\\s+[-+.e\\d]+){%d})" % n, text)[1].split()]
    return FreeCAD.Vector(*number("position", 3)), number("orientation", 4), number("height", 1)[0]
def compare(opened, fitted):
    "How the camera the file opened with differs from FreeCAD's own isometric view and Fit all"
    towards = FreeCAD.Vector(1, -1, 1).normalize()
    offset = opened[0] - fitted[0]
    sideways = offset - towards * offset.dot(towards)
    return {"zoom": round(opened[2] / fitted[2], 2), "offCentre": round(sideways.Length / fitted[2], 2),
            "turned": max(abs(a - b) for a, b in zip(opened[1], fitted[1])) > 1e-3}
def steps():
    for window in FreeCADGui.getMainWindow().findChild(QtWidgets.QMdiArea).subWindowList():
        window.close()
    yield
    with open(os.path.join(folder, "files.json")) as f:
        names = json.load(f)
    for name in names:
        doc = FreeCAD.openDocument(os.path.join(folder, name))
        yield
        # Not the Origin's axes and planes: those keep Visibility on, but their hidden Origin hides them
        shapes = [o for o in doc.Objects if o.TypeId.startswith(("Part::", "PartDesign::", "Sketcher::"))]
        result[name] = {"visible": [o.Name for o in shapes if o.ViewObject.Visibility],
                        "empty": [o.Name for o in shapes if o.Shape.isNull()],
                        "touched": [o.Name for o in doc.Objects if "Touched" in o.State]}
        view = FreeCADGui.ActiveDocument.ActiveView
        opened = camera(view)
        view.viewIsometric()
        view.fitAll()
        yield
        result[name]["camera"] = compare(opened, camera(view))
        FreeCAD.closeDocument(doc.Name)
progress = steps()
def advance():
    try:
        next(progress)
        QtCore.QTimer.singleShot(800, advance)
        return
    except StopIteration:
        pass
    except Exception:
        result["error"] = traceback.format_exc()
    with open(os.path.join(folder, "result.json"), "w") as f:
        json.dump(result, f)
    os._exit(0)
QtCore.QTimer.singleShot(1500, advance)
`;

it.skipIf(!isInstalled('freecad') || !isInstalled('sway'))(
  'loads every shape in the FreeCAD GUI, showing each Box, Body and Tip but not earlier features, all in view',
  async () => {
    const mixed = new FreeCADDocument();
    mixed.addBox({ length: 1, width: 2, height: 3 });
    const body = mixed.addBody({
      placement: { position: { x: 40, y: -15, z: 5 }, rotation: rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90) },
    });
    const base = body.newSketch('XY_Plane').addRectangle(0, 0, 10, 10);
    body.pad(base, { length: 2 });
    const hole = body.newSketch('XY_Plane', { offset: 2 }).addCircle({ x: 5, y: 5 }, 2);
    body.pocket(hole, { throughAll: true });

    const dir = await mkdtemp(join(tmpdir(), 'freecad-ts-gui-'));
    try {
      const docs = new Map(EXAMPLES.map(([file, build]) => [file.replace('.ts', '.FCStd'), build()]));
      docs.set('mixed.FCStd', mixed);
      await Promise.all([...docs].map(([file, doc]) => saveFCStd(doc, join(dir, file))));
      await writeFile(join(dir, 'files.json'), JSON.stringify([...docs.keys()]));
      await writeFile(join(dir, 'probe.py'), PROBE);
      await mkdir(join(dir, 'home'));
      // Sway quits when FreeCAD does
      await writeFile(
        join(dir, 'sway.conf'),
        `xwayland disable\nexec sh -c 'freecad "${dir}/probe.py" >"${dir}/freecad.log" 2>&1; swaymsg exit'\n`,
      );
      const { WAYLAND_DISPLAY: _wayland, DISPLAY: _x11, SWAYSOCK: _sway, ...env } = process.env;
      execFileSync('sway', ['-c', join(dir, 'sway.conf')], {
        env: {
          ...env,
          WLR_BACKENDS: 'headless',
          WLR_LIBINPUT_NO_DEVICES: '1',
          QT_QPA_PLATFORM: 'wayland',
          FREECAD_USER_HOME: join(dir, 'home'), // default settings, not the user's
          PROBE_DIR: dir,
        },
        stdio: 'ignore',
        timeout: 60_000,
      });

      const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')) as unknown;
      const asExpected = { empty: [], touched: [], camera: { zoom: 1, offCentre: 0, turned: false } };
      expect(result).toEqual({
        'enclosure-lid.FCStd': { visible: ['Body', 'Pad001'], ...asExpected },
        'l-bracket.FCStd': { visible: ['Body', 'Pocket001'], ...asExpected },
        'mounting-plate.FCStd': { visible: ['Body', 'Pocket001'], ...asExpected },
        'mixed.FCStd': { visible: ['Box', 'Body', 'Pocket'], ...asExpected },
      });
    } finally {
      await rm(dir, { recursive: true });
    }
  },
  90_000,
);
