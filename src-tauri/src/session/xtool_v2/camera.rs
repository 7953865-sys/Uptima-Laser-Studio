//! Newer xTool lasers: workspace photos and the red-dot survey used to align the camera.

use super::*;

/// Sent to the UI after a camera photo: the saved JPEG and the bright blobs
/// (candidate bed markers) found in it, or why it failed.
#[derive(Clone, Serialize)]
pub struct PhotoMsg {
    /// which camera: "far" (lid) or "near" (on the head)
    pub camera: String,
    pub path: Option<String>,
    pub error: Option<String>,
    pub blobs: Vec<pilight_core::xcam::Blob>,
}

/// One red-dot survey point: where the dot was on the bed (design mm) and
/// where the camera saw it (image px).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DotSeen {
    pub bed_x: f64,
    pub bed_y: f64,
    pub img_x: f64,
    pub img_y: f64,
}

/// Sent to the UI after a red-dot survey. `bed_v`: how far the bed was raised
/// (V, mm) while the dot was photographed.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LearnMsg {
    pub dots: Vec<DotSeen>,
    pub error: Option<String>,
    pub bed_v: f64,
}

/// Take a photo, save it in app data, find the marker blobs.
pub(crate) fn v2_photo(app: &AppHandle, client: &mut xtool::v2::XtoolV2, camera: &str, home: bool) -> PhotoMsg {
    let fail = |e: String| PhotoMsg { camera: camera.to_string(), path: None, error: Some(e), blobs: vec![] };
    let jpg = match client.snap_photo_opts(camera, home) {
        Ok(j) => j,
        Err(e) => return fail(format!("Photo failed: {e}")),
    };
    // the head camera is mounted a quarter turn round; save it front-down
    let jpg = if camera == "near" {
        match pilight_core::xcam::upright_near(&jpg) {
            Ok(j) => j,
            Err(e) => return fail(format!("Photo failed: {e}")),
        }
    } else {
        jpg
    };
    let Some(path) = app.path().app_data_dir().ok().map(|d| d.join(format!("xtool-camera-{camera}.jpg"))) else {
        return fail("No app data folder for the photo.".into());
    };
    if let Err(e) = std::fs::write(&path, &jpg) {
        return fail(format!("Could not save the photo: {e}"));
    }
    // bed targets are only looked for in the lid camera's photos
    let blobs = if camera == "far" {
        pilight_core::xcam::decode(&jpg).map(|img| pilight_core::xcam::bright_blobs(&img)).unwrap_or_default()
    } else {
        vec![]
    };
    PhotoMsg { camera: camera.to_string(), path: Some(path.to_string_lossy().into_owned()), error: None, blobs }
}

/// The red-dot survey: for each design point, put the dot there, photograph
/// it on and off (no homing), and find it by the difference.
pub(crate) fn v2_survey(
    client: &mut xtool::v2::XtoolV2,
    machine: &Machine,
    points: &[(f64, f64, f64, f64)],
    bed_v: f64,
    console: &impl Fn(&'static str, String),
) -> Result<Vec<DotSeen>, String> {
    let (ox, oy) = client.red_dot_offset()?;
    // Bed lowered (V = bed_v, normally 0), like the photos. A raised-bed survey was
    // tried: converting the nearer dots back to bed level magnified small camera-
    // model errors (5–6 mm off), so the dots are read where the photos are taken.
    client.move_v(bed_v)?;
    v2_survey_points(client, machine, points, ox, oy, console)
}

pub(crate) fn v2_survey_points(
    client: &mut xtool::v2::XtoolV2,
    machine: &Machine,
    points: &[(f64, f64, f64, f64)],
    ox: f64,
    oy: f64,
    console: &impl Fn(&'static str, String),
) -> Result<Vec<DotSeen>, String> {
    let mut seen = Vec::new();
    for (i, &(dx, dy, ex, ey)) in points.iter().enumerate() {
        let (mx, my) = machine.to_machine(dx, dy);
        // the dot sits BEHIND and LEFT of the beam by the offset (checked by eye on the
        // user's X1: dot = beam − offset), so the beam goes to dot + offset
        let (bx, by) = (mx + ox, my + oy);
        if bx < 0.0 || by < 0.0 || bx > machine.bed_w || by > machine.bed_h {
            continue;
        }
        console("info", format!("Camera calibration: spot {} of {}…", i + 1, points.len()));
        client.red_dot(true)?;
        let on = client.move_xy(bx, by).and_then(|_| client.snap_photo_opts("far", false));
        client.red_dot(false)?;
        let off = client.snap_photo_opts("far", false)?;
        let (on, off) = (pilight_core::xcam::decode(&on?)?, pilight_core::xcam::decode(&off)?);
        // only near where the camera model expects it: elsewhere the head hides it
        match pilight_core::xcam::find_dot_near(&on, &off, Some((ex, ey, 120.0))) {
            Some((ix, iy, _)) => seen.push(DotSeen { bed_x: dx, bed_y: dy, img_x: ix, img_y: iy }),
            None => console("info", format!("Couldn't see the red dot at spot {} — skipping it.", i + 1)),
        }
    }
    Ok(seen)
}
