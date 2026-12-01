//! DXF import: lines, polylines (with bulge arcs), circles, arcs, ellipses,
//! splines and block inserts, in the file's units.

use std::collections::BTreeMap;
use std::f64::consts::TAU;

use ::dxf::entities::{Entity, EntityType};
use ::dxf::enums::Units;
use ::dxf::Drawing;

use super::{arc_into, finish, node, summarize_skipped, Affine, Imported, Piece};
use crate::model::Pt;

fn unit_mm(u: Units) -> (f64, Option<String>) {
    match u {
        Units::Millimeters => (1.0, None),
        Units::Centimeters => (10.0, None),
        Units::Meters => (1000.0, None),
        Units::Inches => (25.4, None),
        Units::Feet => (304.8, None),
        Units::Yards => (914.4, None),
        Units::Mils => (0.0254, None),
        Units::Microinches => (0.0000254, None),
        Units::Microns => (0.001, None),
        Units::Unitless => (1.0, Some("The DXF doesn't say what units it uses — assumed millimetres. Check the size.".into())),
        other => (1.0, Some(format!("Unusual DXF units ({other:?}) — assumed millimetres."))),
    }
}

struct Ctx<'a> {
    drawing: &'a Drawing,
    groups: BTreeMap<String, Vec<Piece>>,
    skipped: BTreeMap<String, usize>,
}

/// Arc between two points with a DXF "bulge" (tan of a quarter of the included angle).
fn bulge_into(p: &mut Piece, a: Pt, b: Pt, bulge: f64) {
    if bulge.abs() < 1e-9 {
        p.line_to(b);
        return;
    }
    let theta = 4.0 * bulge.atan(); // signed included angle, CCW positive
    let chord = a.dist(b);
    if chord < 1e-12 {
        return;
    }
    let r = chord / (2.0 * (theta.abs() / 2.0).sin());
    let dir = ((b.x - a.x) / chord, (b.y - a.y) / chord);
    let turn = theta.signum() * (std::f64::consts::PI - theta.abs()) / 2.0;
    let (s, c) = turn.sin_cos();
    let to_c = (dir.0 * c - dir.1 * s, dir.0 * s + dir.1 * c);
    let center = Pt::new(a.x + to_c.0 * r, a.y + to_c.1 * r);
    let t0 = (a.y - center.y).atan2(a.x - center.x);
    arc_into(p, center, Pt::new(r, 0.0), Pt::new(0.0, r), t0, theta);
    // land exactly on b
    if let Some(last) = p.nodes.last_mut() {
        last.x = b.x;
        last.y = b.y;
    }
}

/// Evaluate a (possibly rational) B-spline by de Boor's algorithm.
fn bspline(degree: usize, knots: &[f64], ctrl: &[Pt], weights: &[f64], t: f64) -> Pt {
    let n = ctrl.len();
    let k = (degree..n).rev().find(|&i| knots[i] <= t).unwrap_or(degree).min(n - 1);
    let w = |i: usize| if weights.len() == n { weights[i] } else { 1.0 };
    let mut d: Vec<(f64, f64, f64)> = (0..=degree).map(|j| {
        let i = j + k - degree;
        (ctrl[i].x * w(i), ctrl[i].y * w(i), w(i))
    }).collect();
    for r in 1..=degree {
        for j in (r..=degree).rev() {
            let i = j + k - degree;
            let den = knots[i + 1 + degree - r] - knots[i];
            let alpha = if den.abs() < 1e-12 { 0.0 } else { (t - knots[i]) / den };
            d[j] = (
                (1.0 - alpha) * d[j - 1].0 + alpha * d[j].0,
                (1.0 - alpha) * d[j - 1].1 + alpha * d[j].1,
                (1.0 - alpha) * d[j - 1].2 + alpha * d[j].2,
            );
        }
    }
    let (x, y, ww) = d[degree];
    Pt::new(x / ww, y / ww)
}

fn entity(ctx: &mut Ctx, e: &Entity, t: &Affine, depth: usize) {
    if !e.common.is_visible || e.common.is_in_paper_space {
        return;
    }
    let layer = if e.common.layer.is_empty() { "0".to_string() } else { e.common.layer.clone() };
    let mut out: Vec<Piece> = Vec::new();
    let p2 = |p: &::dxf::Point| Pt::new(p.x, p.y);
    match &e.specific {
        EntityType::Line(l) => {
            let mut p = Piece::default();
            p.nodes.push(node(p2(&l.p1)));
            p.line_to(p2(&l.p2));
            out.push(p);
        }
        EntityType::LwPolyline(pl) => {
            let v = &pl.vertices;
            if v.len() >= 2 {
                let mut p = Piece { nodes: vec![node(Pt::new(v[0].x, v[0].y))], closed: false };
                let segs = if pl.is_closed() { v.len() } else { v.len() - 1 };
                for i in 0..segs {
                    let (a, b) = (&v[i], &v[(i + 1) % v.len()]);
                    bulge_into(&mut p, Pt::new(a.x, a.y), Pt::new(b.x, b.y), a.bulge);
                }
                if pl.is_closed() {
                    p.close_if_ends_meet(1e-9);
                    p.closed = true;
                }
                out.push(p);
            }
        }
        EntityType::Polyline(pl) => {
            let v: Vec<_> = pl.vertices().collect();
            if v.len() >= 2 {
                let mut p = Piece { nodes: vec![node(p2(&v[0].location))], closed: false };
                let segs = if pl.is_closed() { v.len() } else { v.len() - 1 };
                for i in 0..segs {
                    let (a, b) = (v[i], v[(i + 1) % v.len()]);
                    bulge_into(&mut p, p2(&a.location), p2(&b.location), a.bulge);
                }
                if pl.is_closed() {
                    p.close_if_ends_meet(1e-9);
                    p.closed = true;
                }
                out.push(p);
            }
        }
        EntityType::Circle(c) => {
            let mut p = Piece::default();
            arc_into(&mut p, p2(&c.center), Pt::new(c.radius, 0.0), Pt::new(0.0, c.radius), 0.0, TAU);
            p.close_if_ends_meet(1e-6);
            p.closed = true;
            out.push(p);
        }
        EntityType::Arc(a) => {
            let s = a.start_angle.to_radians();
            let mut sweep = a.end_angle.to_radians() - s;
            while sweep <= 0.0 {
                sweep += TAU;
            }
            let mut p = Piece::default();
            arc_into(&mut p, p2(&a.center), Pt::new(a.radius, 0.0), Pt::new(0.0, a.radius), s, sweep);
            out.push(p);
        }
        EntityType::Ellipse(el) => {
            let maj = Pt::new(el.major_axis.x, el.major_axis.y);
            let min = Pt::new(-maj.y * el.minor_axis_ratio, maj.x * el.minor_axis_ratio);
            let mut sweep = el.end_parameter - el.start_parameter;
            while sweep <= 0.0 {
                sweep += TAU;
            }
            let full = (sweep - TAU).abs() < 1e-6;
            let mut p = Piece::default();
            arc_into(&mut p, p2(&el.center), maj, min, el.start_parameter, sweep);
            if full {
                p.close_if_ends_meet(1e-6);
                p.closed = true;
            }
            out.push(p);
        }
        EntityType::Spline(sp) => {
            let deg = sp.degree_of_curve.max(1) as usize;
            let ctrl: Vec<Pt> = sp.control_points.iter().map(p2).collect();
            let mut p = Piece::default();
            if ctrl.len() > deg && sp.knot_values.len() >= ctrl.len() + deg + 1 {
                let kn = &sp.knot_values;
                let (t0, t1) = (kn[deg], kn[ctrl.len()]);
                let n = (ctrl.len() * 24).clamp(32, 4000);
                for i in 0..=n {
                    let t = t0 + (t1 - t0) * i as f64 / n as f64;
                    let q = bspline(deg, kn, &ctrl, &sp.weight_values, t.min(t1 - 1e-12 * (t1 - t0).abs().max(1.0)));
                    if i == 0 { p.nodes.push(node(q)) } else { p.line_to(q) }
                }
                if let Some(l) = p.nodes.last_mut() {
                    let end = ctrl[ctrl.len() - 1];
                    if deg > 0 && kn[kn.len() - 1] == t1 { l.x = end.x; l.y = end.y; }
                }
            } else if sp.fit_points.len() >= 2 {
                for (i, q) in sp.fit_points.iter().enumerate() {
                    if i == 0 { p.nodes.push(node(p2(q))) } else { p.line_to(p2(q)) }
                }
            }
            if p.nodes.len() >= 2 {
                if sp.is_closed() {
                    p.close_if_ends_meet(1e-6);
                    p.closed = true;
                }
                out.push(p);
            }
        }
        EntityType::Insert(ins) => {
            if depth > 12 {
                return;
            }
            let Some(block) = ctx.drawing.blocks().find(|b| b.name == ins.name) else { return };
            let base = block.base_point.clone();
            let (cols, rows) = (ins.column_count.max(1), ins.row_count.max(1));
            for r in 0..rows {
                for c in 0..cols {
                    let off = Affine::rotate_deg(ins.rotation).apply(Pt::new(c as f64 * ins.column_spacing, r as f64 * ins.row_spacing));
                    let m = t
                        .then(&Affine::translate(ins.location.x + off.x, ins.location.y + off.y))
                        .then(&Affine::rotate_deg(ins.rotation))
                        .then(&Affine::scale(ins.x_scale_factor, ins.y_scale_factor))
                        .then(&Affine::translate(-base.x, -base.y));
                    for be in &block.entities {
                        entity(ctx, be, &m, depth + 1);
                    }
                }
            }
            return;
        }
        other => {
            let name = format!("{other:?}");
            let name = name.split(['(', ' ', '{']).next().unwrap_or("entity").to_string();
            *ctx.skipped.entry(name).or_default() += 1;
            return;
        }
    }
    for mut p in out {
        p.map(t);
        ctx.groups.entry(layer.clone()).or_default().push(p);
    }
}

pub fn import(bytes: &[u8]) -> Result<Imported, String> {
    let drawing = Drawing::load(&mut std::io::Cursor::new(bytes)).map_err(|e| format!("Could not read the DXF: {e}"))?;
    let (k, unit_warn) = unit_mm(drawing.header.default_drawing_units);
    let mut ctx = Ctx { drawing: &drawing, groups: BTreeMap::new(), skipped: BTreeMap::new() };
    let scale = Affine::scale(k, k);
    for e in drawing.entities() {
        entity(&mut ctx, e, &scale, 0);
    }
    let mut warnings: Vec<String> = unit_warn.into_iter().collect();
    if let Some(s) = summarize_skipped(&ctx.skipped, "text, hatches, dimensions and other non-path entities aren't imported") {
        warnings.push(s);
    }
    let groups = std::mem::take(&mut ctx.groups);
    let (groups, w, h) = finish(groups, Some(0.01));
    if groups.is_empty() {
        return Err("No drawable lines, arcs or curves were found in that DXF.".into());
    }
    Ok(Imported { groups, width_mm: w, height_mm: h, warnings })
}
