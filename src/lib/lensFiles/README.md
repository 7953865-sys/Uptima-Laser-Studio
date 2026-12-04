# Lens files shipped with catalogue lasers

A galvo model in the Add Laser list can come set up: the manufacturer's lens corrections (`.cor`, read into
`{unitsPerMm, dx, dy}` as `jcz::CorTable`) and, when one has been measured on a real unit, a PiLight Field
calibration made over it (`correction`; its `basis` must match `calBasis` for a laser fresh from the catalogue, or it
shows as needing redoing). `fieldSize` is the lens field the `.cor` is for (rounded to 0.01 mm, as `chooseCor` does).
Used from `laserCatalog.ts`. Shipped: the Omni 1 150 mm lens (`jcz15.cor` from the user's Omni 1 USB stick, plus the user's calibration; the
user's decision, 2026-12-04). The 70 mm lens: ComMarker's `jcz7.cor` only (no unit to calibrate; the user, 2026-12-04).
