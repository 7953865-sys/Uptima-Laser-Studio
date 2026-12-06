# Lens files shipped with catalogue lasers

A galvo model in the Add Laser list can come set up: the manufacturer's lens corrections (`.cor`, read into
`{unitsPerMm, dx, dy}` as `jcz::CorTable`) and, when one has been measured on a real unit, a PiLight Field
calibration made over it (`correction`; its `basis` must match `calBasis` for a laser fresh from the catalogue, or it
shows as needing redoing). `fieldSize` is the lens field the `.cor` is for (rounded to 0.01 mm, as `chooseCor` does).
Used from `laserCatalog.ts`. Shipped: the Omni 1 150 mm lens (`jcz15.cor` from the user's Omni 1 USB stick, plus the user's calibration; the
user's decision, 2026-12-04). The 70 mm lens: ComMarker's `jcz7.cor` only (no unit to calibrate; the user, 2026-12-04).
ComMarker B6 MOPA 150 mm lens (`commarker-b6-150.json`, 2026-12-05): `jcz15.cor` from the EZCAD folder that came with
the user's B6 (made for a 170 mm field, as its `markcfg7` FIELDSIZE says; work area 150 × 150 from EZCAD.CFG). The
markcfg7's other values are in `galvoLasers.ts` (`GALVO`). No calibration over it yet.
ComMarker Titan 1, 110 and 200 mm lenses (`commarker-titan1-110.json`, `-200.json`, 2026-12-05): `jcz110.cor` and
`jcz200.cor` from ComMarker's Titan 1 EZCAD folders (from the user), made for 122.5 and 220 mm fields as their
`markcfg7` FIELDSIZE says; work areas 110 × 110 and 200 × 200 from EZCAD.CFG. The markcfg7 values match the B6's
(`COMMARKER_MOPA` in `galvoLasers.ts`). No calibration over them yet; the 300 mm lens has no files.
`commarker-titan1-materials.json` (2026-12-05): ComMarker's LightBurn material libraries (`MarkParam.clb`, in their
Titan 1 download's `Parameter-FIBER/For Lightburn`) for 60 W and 100 W, by lens (110 / 200 / 300 mm), read with
`importLightBurn` and kept only where they differ from `DEFAULT_SETTINGS`. Used as `makerMaterials` in
`galvoLasers.ts`: Add Laser puts the chosen power's list into the new laser's library, untested. No 200 W library.
