# Uptima Laser Studio Preview

This Windows preview is based on PiLight 0.27.2. It uses its own application identifier and data directory. The Virtual Laser is available for preview jobs, while LightBurn operates the physical MOPA. The preview does not change USB drivers or use PiLight's updater.

## Prepare a tumbler job

1. Open a copy of a LightBurn project or import its artwork. To simulate a specific machine, choose a profile by model or use **Set it up myself** to import a LightBurn device file. This creates a preview profile.
2. Select the artwork and open **Tumbler Fit** on the top toolbar. Measure the outside diameter where the artwork will sit and the usable length along the tumbler. Enter the portion of one revolution you want to use. For example, 90° is one quarter of the circumference.
3. Compare the selected artwork with the available band. **Shrink artwork to fit** keeps the aspect ratio and center and can be undone. The centered outline shows the artwork's size. Set its actual position on the design canvas.
4. Use **Open Virtual Laser** to preview the job. For a physical job, use **File → Export Artwork as SVG** and import the SVG into LightBurn. Set or verify rotary position, layer settings, and artwork orientation in LightBurn before running it.

The fit calculation assumes a straight cylindrical band. LightBurn handles Taper Warp for tapered rotary jobs.

## Preview stationary Cylinder Correction

Select vector artwork on the flat canvas and open **Cylinder Preview**. Enter the actual outside diameter, the distance from the galvo mirrors to the near surface, and the direction in which the surface curves. Use the measurements for the production laser and lens. The preview centers the selection, projects its outlines onto the nominal plane, and marks jobs that exceed the centered convex cylinder's line-of-sight limit. It does not model focus, lens distortion, fill passes, or concave surfaces. The job and its SVG export keep the original geometry so LightBurn can apply its own correction during production.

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

The geometry tests run on Node.js 22.18 or newer with `node --test scripts/test-tumbler-fit.mjs scripts/test-cylinder-correction.mjs`.
