//! Shape operations: boolean (union / subtract / intersect / exclude) and
//! offset (outset / inset), built on the pure-Rust iOverlay engine.

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::simplify::SimplifyShape;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};
use serde::Deserialize;

use crate::model::{Path, Pt};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BoolOp {
    Union,
    Subtract,
    Intersect,
    Exclude,
}

type Contour = Vec<[f64; 2]>;

fn contours(paths: &[Path]) -> Vec<Contour> {
    paths
        .iter()
        .filter(|p| p.closed)
        .map(|p| p.resolved(0.01))
        .filter(|p| p.pts.len() >= 3)
        .map(|p| p.pts.iter().map(|q| [q.x, q.y]).collect())
        .collect()
}

fn to_paths(shapes: Vec<Vec<Contour>>) -> Vec<Path> {
    shapes
        .into_iter()
        .flatten()
        .filter(|c| c.len() >= 3)
        .map(|c| Path::new(c.into_iter().map(|[x, y]| Pt::new(x, y)).collect(), true))
        .collect()
}

fn flat(shapes: Vec<Vec<Contour>>) -> Vec<Contour> {
    shapes.into_iter().flatten().collect()
}

/// Combine objects. `items[0]` is the subject; for `Subtract` every other
/// object is cut out of it, otherwise the operation is applied left to right.
/// Each object is read with the even-odd rule so holes in letters survive.
pub fn boolean(items: &[Vec<Path>], op: BoolOp) -> Vec<Path> {
    let mut iter = items.iter().map(|p| contours(p)).filter(|c| !c.is_empty());
    let Some(first) = iter.next() else { return Vec::new() };
    let mut acc: Vec<Contour> = flat(first.simplify_shape(FillRule::EvenOdd));
    for next in iter {
        let rule = match op {
            BoolOp::Union => OverlayRule::Union,
            BoolOp::Subtract => OverlayRule::Difference,
            BoolOp::Intersect => OverlayRule::Intersect,
            BoolOp::Exclude => OverlayRule::Xor,
        };
        acc = flat(acc.overlay(&next, rule, FillRule::EvenOdd));
    }
    to_paths(vec![acc])
}

/// Offset closed shapes by `distance` mm (positive grows, negative shrinks).
pub fn offset(paths: &[Path], distance: f64, round: bool) -> Vec<Path> {
    let cs = contours(paths);
    if cs.is_empty() || distance == 0.0 {
        return paths.to_vec();
    }
    let shapes = cs.simplify_shape(FillRule::EvenOdd);
    let join = if round { LineJoin::Round(0.05) } else { LineJoin::Miter(0.05 * std::f64::consts::PI) };
    let style = OutlineStyle::new(distance).line_join(join);
    to_paths(shapes.outline(&style))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::polygon_area;

    fn sq(x: f64, y: f64, s: f64) -> Path {
        Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
    }
    fn area(p: &[Path]) -> f64 {
        p.iter().map(|q| polygon_area(&q.pts)).sum::<f64>().abs()
    }

    #[test]
    fn union_and_subtract() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let b = vec![sq(5.0, 5.0, 10.0)];
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Union)) - 175.0).abs() < 1e-6);
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Subtract)) - 75.0).abs() < 1e-6);
        assert!((area(&boolean(&[a, b], BoolOp::Intersect)) - 25.0).abs() < 1e-6);
    }

    #[test]
    fn kerf_offset_grows_outline_and_shrinks_slots() {
        // 20×20 panel with a 5×5 slot; +0.5 mm → outline 21×21, slot 4×4
        let panel = vec![sq(0.0, 0.0, 20.0), sq(7.5, 7.5, 5.0)];
        let out = offset(&panel, 0.5, false);
        assert_eq!(out.len(), 2);
        let mut areas: Vec<f64> = out.iter().map(|p| polygon_area(&p.pts).abs()).collect();
        areas.sort_by(|a, b| a.partial_cmp(b).unwrap());
        assert!((areas[0] - 16.0).abs() < 0.2, "slot {}", areas[0]);
        assert!((areas[1] - 441.0).abs() < 0.5, "outline {}", areas[1]);
    }

    #[test]
    fn offset_grows_and_shrinks() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let out = offset(&a, 1.0, false);
        assert!((area(&out) - 144.0).abs() < 0.5, "{}", area(&out));
        let inn = offset(&a, -1.0, false);
        assert!((area(&inn) - 64.0).abs() < 0.5, "{}", area(&inn));
    }
}
