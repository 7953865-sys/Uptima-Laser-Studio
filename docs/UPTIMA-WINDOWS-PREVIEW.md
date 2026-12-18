# Uptima Laser Studio Preview

This Windows preview is based on PiLight 0.27.2. It uses its own application identifier and data directory. The Virtual Laser is available for preview jobs, while LightBurn operates the physical MOPA. The preview does not change USB drivers or use PiLight's updater.

## Prepare a tumbler job

1. Open a copy of a LightBurn project or import its artwork. To simulate a specific machine, choose a profile by model or use **Set it up myself** to import a LightBurn device file. This creates a preview profile.
2. Select the artwork and open **Tools → Tumbler Fit**. Measure the outside diameter where the artwork will sit and the usable length along the tumbler. Enter the portion of one revolution you want to use. For example, 90° is one quarter of the circumference.
3. Compare the selected artwork with the available band. **Shrink artwork to fit** keeps the aspect ratio and center and can be undone. The centered outline shows the artwork's size. Set its actual position on the design canvas.
4. Use **Open Virtual Laser** to preview the job. For a physical job, use **File → Export Artwork as SVG** and import the SVG into LightBurn. Set or verify rotary position, layer settings, and artwork orientation in LightBurn before running it.

The fit calculation assumes a straight cylindrical band. Use **Tools → Taper Warp** for a tapered band on a chuck rotary.

## Set dimensions and speed units

Open **Preferences → General → Units**. Choose **Inches** for dimensions, then **Millimeters per second (mm/s)** or **Millimeters per minute (mm/min)** in **Speed units**. The existing **Follow length units** choices preserve PiLight's original behavior. The Tumbler Fit, Taper Warp, Cylinder Correction and IndexX dialogs follow the selected dimension units. IndexX converts linear travel, fixture spacing and steps per unit together.

## Warp artwork for a tapered tumbler

1. Select vector artwork and open **Tools → Taper Warp**. Measure the outside diameter at each end of the engraving band and the distance between those measurements along the rotary axis. Use a band with a straight, even taper.
2. Set where the tumbler's top is in the artwork. Center it along the band or enter the distance from the measured top. Enter a minimum gap at the seam in degrees. Compare the original and warped outlines and check the spacing at both ends.
3. **Save warped SVG** exports a separate file at the reference scale. Open it in LightBurn with the displayed chuck diameter and matching rotary axis. Set the artwork position, layer parameters and focus in LightBurn. Apply Taper Warp only once per design. Verify the result on a practice blank before using it for a production job.

The model uses the largest measured diameter as the reference and scales each outline row using its local diameter. It assumes a chuck rotary and a linear taper. The export carries vector outlines and physical dimensions. LightBurn handles marking and layer settings. [LightBurn Taper Warp](https://docs.lightburnsoftware.com/latest/Reference/TaperWarp/) · [Galvo rotary setup](https://docs.lightburnsoftware.com/latest/Reference/RotaryMode/RotaryModeGalvo/)

## Preview stationary Cylinder Correction

Select vector artwork on the flat canvas and open **Cylinder Correction**. Enter the actual outside diameter, the distance from the galvo mirrors to the near surface, and the direction in which the surface curves. Use the measurements for the production laser and lens. The preview centers the selection, projects its outlines onto the nominal plane, and flags artwork beyond the centered convex cylinder's line-of-sight limit. The correction covers vector outlines. The job and its SVG export keep the original geometry so LightBurn can apply its own correction during production.

## Plan IndexX jobs

**Tools → IndexX Table** opens a preview for a linear table. Enter the available travel in the working direction, starting at the first mark. Use the LightBurn Repeat Marking external-axis profile for the fixture pitch, count and optional step conversion. The separate chuck rotary setup uses rotational units.

- **Repeat marking** shows one stop per fixture, including position, settling pause and an optional return to the first station.
- **Shuttle batches** alternate directions, with an operator reload between passes. The last station of one pass is the first station of the next.
- **Split a long engraving** lays out stationary slices with overlap. Select the artwork and use its length along the table, or enter that length manually. Each slice must fit inside the usable galvo field along the table axis.

**Cylinder Correction** is available directly from the IndexX planner for curved work held still at each station. The planner shows positions and slice spans. LightBurn handles live marking and movement. LightBurn's Split Marking uses stop-and-mark slices, while motion-synchronized marking would require a dedicated position-feedback or motion synchronization capability that has yet to be verified for this setup. [Repeat Marking](https://docs.lightburnsoftware.com/latest/Reference/RepeatMarking/) · [Split Marking](https://docs.lightburnsoftware.com/latest/Reference/SplitMarking/)

## Import a Ruida LightBurn Bridge profile

In **Add Laser → By manufacturer and model**, choose **Use a LightBurn file from the manufacturer…** and select the exported `.lbzip` or `.lbdev`. Uptima recognizes the Ruida Bridge export and preserves the name, field size, origin and valid saved IPv4 address for that profile. The Bridge is the BOSS's connection for both flat and rotary production jobs. Rotary is selected in LightBurn per job. Uptima previews the imported profile using the Virtual Laser. To engrave, export the artwork as SVG and open it in LightBurn with the Bridge profile selected. [LightBurn Bridge](https://docs.lightburnsoftware.com/latest/Reference/LightBurnBridge/)

## Build on Windows

Install the Tauri 2 Windows prerequisites, including the MSVC C++ build tools, WebView2, a stable Rust MSVC toolchain, and Node.js. Run from the repository root in PowerShell.

```powershell
npm.cmd ci
npm.cmd run app
```

To produce a Windows setup executable, close the development app and run:

```powershell
npm.cmd run tauri -- build --bundles nsis
```

Tauri writes the installer into `target/release/bundle/nsis/`.

The preview tests run on Node.js 22.18 or newer with `node --test scripts/test-tumbler-fit.mjs scripts/test-cylinder-correction.mjs scripts/test-indexx-plan.mjs scripts/test-lightburn-bridge.mjs scripts/test-taper-warp.mjs scripts/test-speed-units.mjs`.
