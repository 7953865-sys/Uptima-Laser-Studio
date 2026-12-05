//! DXF and PDF import, using files generated on the fly.

use dxf::entities::{Arc, Circle, Entity, EntityType, Insert, Line, LwPolyline, Text};
use dxf::enums::{AcadVersion, Units};
use dxf::{Block, Drawing, LwPolylineVertex, Point};
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document, Object, Stream};
use pilight_core::geom::{path_bbox, polygon_area};
use pilight_core::import;
use pilight_core::model::Path;

fn ent(e: EntityType) -> Entity {
    Entity { common: Default::default(), specific: e }
}
fn line(x1: f64, y1: f64, x2: f64, y2: f64) -> Entity {
    ent(EntityType::Line(Line { p1: Point::new(x1, y1, 0.0), p2: Point::new(x2, y2, 0.0), ..Default::default() }))
}
fn dxf_bytes(d: &mut Drawing) -> Vec<u8> {
    // R12 (the library default) has no $INSUNITS and no LWPOLYLINE; real CAD exports are newer
    d.header.version = AcadVersion::R2000;
    let mut buf = Vec::new();
    d.save(&mut buf).unwrap();
    buf
}
fn area(p: &Path) -> f64 {
    polygon_area(&p.pts).abs()
}
fn size(p: &Path) -> (f64, f64) {
    let b = path_bbox(p);
    (b.max_x - b.min_x, b.max_y - b.min_y)
}
fn near(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

#[test]
fn dxf_entities_blocks_and_chaining() {
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Millimeters;
    // rectangle 50×30 drawn as four loose LINEs, one of them backwards
    for e in [line(0.0, 0.0, 50.0, 0.0), line(50.0, 30.0, 50.0, 0.0), line(50.0, 30.0, 0.0, 30.0), line(0.0, 30.0, 0.0, 0.0)] {
        d.add_entity(e);
    }
    // circle r=10
    d.add_entity(ent(EntityType::Circle(Circle::new(Point::new(100.0, 15.0, 0.0), 10.0))));
    // a slot: two lines + two half-circle ARCs (loose)
    d.add_entity(line(130.0, 0.0, 170.0, 0.0));
    d.add_entity(ent(EntityType::Arc(Arc::new(Point::new(170.0, 10.0, 0.0), 10.0, 270.0, 90.0))));
    d.add_entity(line(170.0, 20.0, 130.0, 20.0));
    d.add_entity(ent(EntityType::Arc(Arc::new(Point::new(130.0, 10.0, 0.0), 10.0, 90.0, 270.0))));
    // closed LWPOLYLINE with one bulge = 1 (half circle) on a 20 mm chord
    let mut pl = LwPolyline::default();
    pl.set_is_closed(true);
    for (x, y, b) in [(200.0, 0.0, 0.0), (220.0, 0.0, 1.0), (220.0, 20.0, 0.0), (200.0, 20.0, 0.0)] {
        pl.vertices.push(LwPolylineVertex { x, y, bulge: b, ..Default::default() });
    }
    d.add_entity(ent(EntityType::LwPolyline(pl)));
    // block: 10×10 square, inserted rotated 90° and scaled ×2
    let mut b = Block { name: "SQ".into(), ..Default::default() };
    b.entities = vec![line(0.0, 0.0, 10.0, 0.0), line(10.0, 0.0, 10.0, 10.0), line(10.0, 10.0, 0.0, 10.0), line(0.0, 10.0, 0.0, 0.0)];
    d.add_block(b);
    d.add_entity(ent(EntityType::Insert(Insert {
        name: "SQ".into(),
        location: Point::new(300.0, 0.0, 0.0),
        rotation: 90.0,
        x_scale_factor: 2.0,
        y_scale_factor: 2.0,
        ..Default::default()
    })));
    d.add_entity(ent(EntityType::Text(Text { value: "hello".into(), ..Default::default() })));

    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    let paths: Vec<&Path> = r.groups.iter().flat_map(|g| g.1.iter()).collect();
    assert_eq!(paths.len(), 5, "rect, circle, slot, polyline, block square: {:?}", paths.iter().map(|p| size(p)).collect::<Vec<_>>());
    assert!(paths.iter().all(|p| p.closed), "loose segments must be chained into closed shapes");
    let find = |w: f64, h: f64| paths.iter().find(|p| { let (a, b) = size(p); near(a, w, 0.05) && near(b, h, 0.05) }).copied();
    let rect = find(50.0, 30.0).expect("rectangle");
    assert!(near(area(rect), 1500.0, 0.01), "rect area {}", area(rect));
    let circle = find(20.0, 20.0).expect("circle");
    assert!(circle.nodes.is_some(), "circle should stay a Bézier curve");
    assert!(near(area(circle), std::f64::consts::PI * 100.0, 0.5), "circle area {}", area(circle));
    let slot = find(60.0, 20.0).expect("slot");
    assert!(near(area(slot), 40.0 * 20.0 + std::f64::consts::PI * 100.0, 1.0), "slot area {}", area(slot));
    let bulge = find(30.0, 20.0).expect("bulge polyline: 20 wide + 10 mm half-circle");
    assert!(near(area(bulge), 400.0 + std::f64::consts::PI * 50.0, 1.0), "bulge area {}", area(bulge));
    let sq = find(20.0, 20.0).filter(|p| p.nodes.is_none()).or_else(|| paths.iter().find(|p| p.nodes.is_none() && near(area(p), 400.0, 0.1)).copied()).expect("inserted square");
    assert!(near(area(sq), 400.0, 0.1));
    // the 10 mm block square, ×2 and rotated 90° CCW about its insert point (300, 0),
    // spans x 280 → 300: so the drawing is 300 mm wide, and the square sits at its right edge
    assert!(near(r.width_mm, 300.0, 0.01), "width {}", r.width_mm);
    let b = path_bbox(sq);
    assert!(near(b.min_x, 280.0, 0.01) && near(b.max_x, 300.0, 0.01), "rotated insert at x {}..{}", b.min_x, b.max_x);
    assert!(r.warnings.iter().any(|w| w.contains("Text")), "{:?}", r.warnings);
}

#[test]
fn dxf_inch_units() {
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Inches;
    d.add_entity(ent(EntityType::Circle(Circle::new(Point::new(0.0, 0.0, 0.0), 1.0))));
    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    assert!(near(r.width_mm, 50.8, 0.01), "1 in radius → 50.8 mm across, got {}", r.width_mm);
    let mut d = Drawing::new();
    d.header.default_drawing_units = Units::Unitless;
    d.add_entity(line(0.0, 0.0, 10.0, 0.0));
    let r = import::dxf::import(&dxf_bytes(&mut d)).unwrap();
    assert!(r.warnings.iter().any(|w| w.contains("assumed millimeters")));
}

fn i(v: i64) -> Object {
    Object::Integer(v)
}

#[test]
fn pdf_paths_forms_and_skips() {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let k = 0.5523 * 36.0;
    let ops = vec![
        // white page background — should be skipped
        Operation::new("q", vec![]),
        Operation::new("g", vec![i(1)]),
        Operation::new("re", vec![i(0), i(0), i(612), i(792)]),
        Operation::new("f", vec![]),
        Operation::new("Q", vec![]),
        // 72 pt (1 in) stroked square at (72, 72)
        Operation::new("re", vec![i(72), i(72), i(72), i(72)]),
        Operation::new("S", vec![]),
        // a circle r = 36 pt at (300, 108), as four curves, filled black
        Operation::new("g", vec![i(0)]),
        Operation::new("m", vec![i(336), i(108)]),
        Operation::new("c", vec![i(336), Object::Real((108.0 + k) as f32), Object::Real((300.0 + k) as f32), i(144), i(300), i(144)]),
        Operation::new("c", vec![Object::Real((300.0 - k) as f32), i(144), i(264), Object::Real((108.0 + k) as f32), i(264), i(108)]),
        Operation::new("c", vec![i(264), Object::Real((108.0 - k) as f32), Object::Real((300.0 - k) as f32), i(72), i(300), i(72)]),
        Operation::new("c", vec![Object::Real((300.0 + k) as f32), i(72), i(336), Object::Real((108.0 - k) as f32), i(336), i(108)]),
        Operation::new("h", vec![]),
        Operation::new("f", vec![]),
        // a form XObject drawn under a scaling transform
        Operation::new("q", vec![]),
        Operation::new("cm", vec![i(2), i(0), i(0), i(2), i(0), i(0)]),
        Operation::new("Do", vec![Object::Name(b"F1".to_vec())]),
        Operation::new("Q", vec![]),
        // text — skipped
        Operation::new("BT", vec![]),
        Operation::new("ET", vec![]),
    ];
    let content_id = doc.add_object(Stream::new(dictionary! {}, Content { operations: ops }.encode().unwrap()));
    // form: a 36 pt triangle, translated by its Matrix to (36, 200) → drawn ×2 by the cm above
    let form_ops = vec![
        Operation::new("m", vec![i(0), i(0)]),
        Operation::new("l", vec![i(36), i(0)]),
        Operation::new("l", vec![i(18), i(36)]),
        Operation::new("h", vec![]),
        Operation::new("S", vec![]),
    ];
    let form_id = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![i(0), i(0), i(36), i(36)], "Matrix" => vec![i(1), i(0), i(0), i(1), i(36), i(200)] },
        Content { operations: form_ops }.encode().unwrap(),
    ));
    let res_id = doc.add_object(dictionary! { "XObject" => dictionary! { "F1" => form_id } });
    let page_id = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => content_id });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1, "Resources" => res_id, "MediaBox" => vec![i(0), i(0), i(612), i(792)] }),
    );
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    doc.compress();
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();

    assert_eq!(import::pdf::page_count(&buf).unwrap(), 1);
    let r = import::pdf::import(&buf, 1).unwrap();
    let paths: Vec<&Path> = r.groups.iter().flat_map(|g| g.1.iter()).collect();
    assert_eq!(paths.len(), 3, "square, circle, triangle — no page background: {:?}", paths.iter().map(|p| size(p)).collect::<Vec<_>>());
    let mm = 25.4;
    let sq = paths.iter().find(|p| near(size(p).0, mm, 0.01) && near(size(p).1, mm, 0.01)).expect("1 in square");
    assert!(sq.closed && near(area(sq), mm * mm, 0.01));
    let circle = paths.iter().find(|p| near(size(p).0, mm, 0.05) && p.nodes.is_some()).expect("1 in circle as curves");
    assert!(near(area(circle), std::f64::consts::PI * (mm / 2.0).powi(2), 1.0), "circle area {}", area(circle));
    let tri = paths.iter().find(|p| near(size(p).0, mm, 0.01) && near(size(p).1, mm, 0.01) && near(area(p), mm * mm / 2.0, 0.05)).expect("form triangle scaled ×2 = 72 pt");
    assert!(tri.closed);
    assert!(r.warnings.iter().any(|w| w.contains("white background")), "{:?}", r.warnings);
    assert!(r.warnings.iter().any(|w| w.contains("text")), "{:?}", r.warnings);
}

#[test]
fn pdf_multi_page_selection() {
    // page 1: 1 in square · page 2: text only · page 3: 2 in square
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let page = |doc: &mut Document, ops: Vec<Operation>| {
        let c = doc.add_object(Stream::new(dictionary! {}, Content { operations: ops }.encode().unwrap()));
        doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c })
    };
    let p1 = page(&mut doc, vec![Operation::new("re", vec![i(72), i(72), i(72), i(72)]), Operation::new("S", vec![])]);
    let p2 = page(&mut doc, vec![Operation::new("BT", vec![]), Operation::new("ET", vec![])]);
    let p3 = page(&mut doc, vec![Operation::new("re", vec![i(72), i(72), i(144), i(144)]), Operation::new("S", vec![])]);
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![p1.into(), p2.into(), p3.into()], "Count" => 3, "MediaBox" => vec![i(0), i(0), i(612), i(792)] }),
    );
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    let mut buf = Vec::new();
    doc.save_to(&mut buf).unwrap();

    assert_eq!(import::pdf::page_count(&buf).unwrap(), 3);
    let a = import::pdf::import(&buf, 1).unwrap();
    assert!(near(a.width_mm, 25.4, 0.01), "page 1 {}", a.width_mm);
    assert!(a.warnings.iter().any(|w| w.contains("page 1 of 3")), "{:?}", a.warnings);
    let e = import::pdf::import(&buf, 2).unwrap_err();
    assert!(e.contains("No vector shapes"), "{e}");
    let c = import::pdf::import(&buf, 3).unwrap();
    assert!(near(c.width_mm, 50.8, 0.01), "page 3 {}", c.width_mm);
    assert!(import::pdf::import(&buf, 4).unwrap_err().contains("no page 4"));
}
