use crate::model::{Path, Pt};

#[derive(Clone, Copy, Debug, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BBox {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl BBox {
    pub fn empty() -> Self {
        Self { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY }
    }
    pub fn add(&mut self, p: Pt) {
        self.min_x = self.min_x.min(p.x);
        self.min_y = self.min_y.min(p.y);
        self.max_x = self.max_x.max(p.x);
        self.max_y = self.max_y.max(p.y);
    }
    pub fn is_empty(&self) -> bool {
        self.min_x > self.max_x
    }
    pub fn area(&self) -> f64 {
        if self.is_empty() { 0.0 } else { (self.max_x - self.min_x) * (self.max_y - self.min_y) }
    }
    /// Distance from a point to the box (0 inside).
    pub fn dist_to(&self, p: Pt) -> f64 {
        let dx = (self.min_x - p.x).max(0.0).max(p.x - self.max_x);
        let dy = (self.min_y - p.y).max(0.0).max(p.y - self.max_y);
        dx.hypot(dy)
    }
    pub fn contains(&self, o: &BBox) -> bool {
        o.min_x >= self.min_x && o.max_x <= self.max_x && o.min_y >= self.min_y && o.max_y <= self.max_y
    }
}

pub fn path_bbox(p: &Path) -> BBox {
    let mut b = BBox::empty();
    for &q in &p.pts {
        b.add(q);
    }
    b
}

pub fn rotate(p: Pt, deg: f64) -> Pt {
    if deg == 0.0 {
        return p;
    }
    let (s, c) = deg.to_radians().sin_cos();
    Pt::new(p.x * c - p.y * s, p.x * s + p.y * c)
}

fn perp_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len2 = dx * dx + dy * dy;
    if len2 == 0.0 {
        return p.dist(a);
    }
    ((p.x - a.x) * dy - (p.y - a.y) * dx).abs() / len2.sqrt()
}

/// Ramer–Douglas–Peucker simplification of an open polyline.
pub fn rdp(pts: &[Pt], eps: f64) -> Vec<Pt> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        let mut best = 0.0;
        let mut idx = 0;
        for i in a + 1..b {
            let d = perp_dist(pts[i], pts[a], pts[b]);
            if d > best {
                best = d;
                idx = i;
            }
        }
        if best > eps {
            keep[idx] = true;
            stack.push((a, idx));
            stack.push((idx, b));
        }
    }
    pts.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| *p).collect()
}

/// Simplify a closed loop (first point not repeated at the end).
pub fn rdp_closed(pts: &[Pt], eps: f64) -> Vec<Pt> {
    if pts.len() < 4 {
        return pts.to_vec();
    }
    // split at the point farthest from pts[0]
    let far = (1..pts.len())
        .max_by(|&a, &b| pts[a].dist(pts[0]).partial_cmp(&pts[b].dist(pts[0])).unwrap())
        .unwrap();
    let mut first = rdp(&pts[..=far], eps);
    let mut second_src: Vec<Pt> = pts[far..].to_vec();
    second_src.push(pts[0]);
    let second = rdp(&second_src, eps);
    first.pop();
    first.extend_from_slice(&second[..second.len() - 1]);
    first
}

pub fn polygon_area(pts: &[Pt]) -> f64 {
    let n = pts.len();
    let mut a = 0.0;
    for i in 0..n {
        let p = pts[i];
        let q = pts[(i + 1) % n];
        a += p.x * q.y - q.x * p.y;
    }
    a * 0.5
}

pub fn path_length(p: &Path) -> f64 {
    let mut l: f64 = p.pts.windows(2).map(|w| w[0].dist(w[1])).sum();
    if p.closed && p.pts.len() > 2 {
        l += p.pts[p.pts.len() - 1].dist(p.pts[0]);
    }
    l
}

/// Convex hull (Andrew's monotone chain), clockwise on screen (y down), no
/// repeated first point. Fewer than 3 distinct points come back as they are.
pub fn convex_hull(mut pts: Vec<Pt>) -> Vec<[f64; 2]> {
    pts.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap().then(a.y.partial_cmp(&b.y).unwrap()));
    pts.dedup_by(|a, b| (a.x - b.x).abs() < 1e-9 && (a.y - b.y).abs() < 1e-9);
    if pts.len() < 3 {
        return pts.iter().map(|p| [p.x, p.y]).collect();
    }
    let cross = |o: Pt, a: Pt, b: Pt| (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    let mut lower: Vec<Pt> = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }
    let mut upper: Vec<Pt> = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower.iter().map(|p| [p.x, p.y]).collect()
}
