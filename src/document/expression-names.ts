/**
 * Names a FreeCAD expression reads as a unit or constant instead of an object, so `mm.Length`
 * doesn't parse. FreeCAD then drops the whole expression on load without reporting it. Found by
 * passing candidate words to `setExpression` in FreeCAD 1.1.4: every name of up to three letters,
 * and longer unit and keyword names.
 */
const RESERVED = new Set(
  (
    'A AS C CV F False G GHz GPa H Hz J K M MA MHz MN MOhm MPa MS MeV Mpsi N Nm None Ohm Pa S T THz Torr ' +
    'True V VA VAs W Wb Ws bar cal cd cft cm cwt deg dm e eV false ft g gon h in kA kHz kJ kN kOhm kPa kS ' +
    'kV kW kWh kcal keV kg km ksi l lb lbf lbm m mA mF mH mJ mK mN mS mTorr mV mW mbar mg mi mil min ml mm ' +
    'mmol mol mph nF nH nm oz pF pi psi rad s sqft st t thou true uF uH uK uS uTorr ug um yd'
  ).split(' '),
);

/** Whether a FreeCAD expression can refer to an object with this internal name. */
export function isExpressionName(name: string): boolean {
  return /^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name);
}
