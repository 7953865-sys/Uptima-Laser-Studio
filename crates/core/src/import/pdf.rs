//! PDF (and PDF-based Adobe Illustrator .ai) import: interprets a page's
//! drawing operators — paths, transforms, form XObjects — into Bézier paths.
//! Text and images are counted and reported, not imported. White fill-only
//! shapes (page backgrounds, artboards) are skipped.

use std::collections::BTreeMap;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId};

use super::{finish, node, summarize_skipped, Affine, Imported, Piece};
use crate::model::Pt;

const PT_MM: f64 = 25.4 / 72.0;

struct Gs {
    ctm: Affine,
    fill_white: bool,
}

struct Run<'a> {
    doc: &'a Document,
    pieces: Vec<Piece>,
    skipped: BTreeMap<String, usize>,
    depth: usize,
}

fn num(o: &Object) -> f64 {
    match o {
        Object::Integer(i) => *i as f64,
        Object::Real(r) => *r as f64,
        _ => 0.0,
    }
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map(|(_, o)| o).unwrap_or(o)
}

fn dict<'a>(doc: &'a Document, o: &'a Object) -> Option<&'a Dictionary> {
    match deref(doc, o) {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

/// Look a key up on the page, walking up the page tree (inheritable keys).
fn inherited<'a>(doc: &'a Document, page: ObjectId, key: &[u8]) -> Option<&'a Object> {
    let mut d = doc.get_dictionary(page).ok()?;
    for _ in 0..32 {
        if let Ok(v) = d.get(key) {
            return Some(deref(doc, v));
        }
        let parent = d.get(b"Parent").ok()?;
        d = dict(doc, parent)?;
    }
    None
}

impl Run<'_> {
    fn content(&mut self, ops: &Content, resources: Option<&Dictionary>, start: Affine) {
        let mut stack: Vec<Gs> = vec![Gs { ctm: start, fill_white: false }];
        let mut path: Vec<Piece> = Vec::new();
        let mut cur: Option<Piece> = None;
        let mut current = Pt::new(0.0, 0.0);
        let mut start_pt = current;
        let gs = |s: &Vec<Gs>| s.last().unwrap().ctm;
        for op in &ops.operations {
            let a = &op.operands;
            let n = |i: usize| a.get(i).map(num).unwrap_or(0.0);
            let ctm = gs(&stack);
            let tp = |x: f64, y: f64| ctm.apply(Pt::new(x, y));
            match op.operator.as_str() {
                "q" => {
                    let top = stack.last().unwrap();
                    stack.push(Gs { ctm: top.ctm, fill_white: top.fill_white });
                }
                "Q" => {
                    if stack.len() > 1 {
                        stack.pop();
                    }
                }
                "cm" => {
                    let m = Affine::new(n(0), n(1), n(2), n(3), n(4), n(5));
                    stack.last_mut().unwrap().ctm = ctm.then(&m);
                }
                // fill colour: remember if it is white (to skip backgrounds)
                "g" => stack.last_mut().unwrap().fill_white = n(0) >= 0.99,
                "rg" => stack.last_mut().unwrap().fill_white = n(0) >= 0.99 && n(1) >= 0.99 && n(2) >= 0.99,
                "k" => stack.last_mut().unwrap().fill_white = n(0) + n(1) + n(2) + n(3) <= 0.01,
                "m" => {
                    if let Some(p) = cur.take() {
                        path.push(p);
                    }
                    current = Pt::new(n(0), n(1));
                    start_pt = current;
                    cur = Some(Piece { nodes: vec![node(tp(n(0), n(1)))], closed: false });
                }
                "l" => {
                    current = Pt::new(n(0), n(1));
                    if let Some(p) = cur.as_mut() {
                        p.line_to(tp(n(0), n(1)));
                    }
                }
                "c" | "v" | "y" => {
                    let (c1, c2, e) = match op.operator.as_str() {
                        "c" => (Pt::new(n(0), n(1)), Pt::new(n(2), n(3)), Pt::new(n(4), n(5))),
                        "v" => (current, Pt::new(n(0), n(1)), Pt::new(n(2), n(3))),
                        _ => (Pt::new(n(0), n(1)), Pt::new(n(2), n(3)), Pt::new(n(2), n(3))),
                    };
                    current = e;
                    if let Some(p) = cur.as_mut() {
                        p.cubic_to(tp(c1.x, c1.y), tp(c2.x, c2.y), tp(e.x, e.y));
                    }
                }
                "h" => {
                    if let Some(mut p) = cur.take() {
                        p.close_if_ends_meet(1e-6);
                        p.closed = true;
                        path.push(p);
                    }
                    current = start_pt;
                }
                "re" => {
                    if let Some(p) = cur.take() {
                        path.push(p);
                    }
                    let (x, y, w, h) = (n(0), n(1), n(2), n(3));
                    let mut p = Piece { nodes: vec![node(tp(x, y))], closed: true };
                    p.line_to(tp(x + w, y));
                    p.line_to(tp(x + w, y + h));
                    p.line_to(tp(x, y + h));
                    path.push(p);
                    current = Pt::new(x, y);
                }
                "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => {
                    if let Some(mut p) = cur.take() {
                        if matches!(op.operator.as_str(), "s" | "b" | "b*") {
                            p.close_if_ends_meet(1e-6);
                            p.closed = true;
                        }
                        path.push(p);
                    }
                    let fill_only = matches!(op.operator.as_str(), "f" | "F" | "f*");
                    let skip = op.operator == "n" || (fill_only && stack.last().unwrap().fill_white);
                    if !skip {
                        self.pieces.extend(path.drain(..).filter(|p| p.nodes.len() >= 2));
                    } else {
                        if op.operator != "n" && !path.is_empty() {
                            *self.skipped.entry("white background fill(s)".into()).or_default() += 1;
                        }
                        path.clear();
                    }
                }
                "BT" => *self.skipped.entry("text block(s)".into()).or_default() += 1,
                "BI" => *self.skipped.entry("inline image(s)".into()).or_default() += 1,
                "Do" => {
                    let Some(Object::Name(name)) = a.first() else { continue };
                    let Some(res) = resources else { continue };
                    let Some(xobjs) = res.get(b"XObject").ok().and_then(|o| dict(self.doc, o)) else { continue };
                    let Ok(xo) = xobjs.get(name) else { continue };
                    let Object::Stream(stream) = deref(self.doc, xo) else { continue };
                    let subtype = stream.dict.get(b"Subtype").ok().map(|o| deref(self.doc, o));
                    if !matches!(subtype, Some(Object::Name(s)) if s == b"Form") {
                        *self.skipped.entry("image(s)".into()).or_default() += 1;
                        continue;
                    }
                    if self.depth > 16 {
                        continue;
                    }
                    let m = match stream.dict.get(b"Matrix").ok().map(|o| deref(self.doc, o)) {
                        Some(Object::Array(v)) if v.len() == 6 => Affine::new(num(&v[0]), num(&v[1]), num(&v[2]), num(&v[3]), num(&v[4]), num(&v[5])),
                        _ => Affine::ID,
                    };
                    let data = stream.decompressed_content().unwrap_or_else(|_| stream.content.clone());
                    let Ok(sub) = Content::decode(&data) else { continue };
                    let sub_res = stream.dict.get(b"Resources").ok().and_then(|o| dict(self.doc, o)).or(resources);
                    self.depth += 1;
                    self.content(&sub, sub_res, ctm.then(&m));
                    self.depth -= 1;
                }
                _ => {}
            }
        }
    }
}

/// Number of pages in a PDF (for a page picker).
pub fn page_count(bytes: &[u8]) -> Result<usize, String> {
    let doc = Document::load_mem(bytes).map_err(|e| format!("Could not read the PDF: {e}"))?;
    Ok(doc.get_pages().len())
}

/// Import one page (1-based) of a PDF / AI file.
pub fn import(bytes: &[u8], page: usize) -> Result<Imported, String> {
    let doc = Document::load_mem(bytes).map_err(|e| {
        format!("Could not read the file as PDF ({e}). Older Illustrator files must be re-saved with “Create PDF Compatible File” on.")
    })?;
    let pages = doc.get_pages();
    let (_, &pid) = pages.iter().nth(page.saturating_sub(1)).ok_or_else(|| format!("The PDF has no page {page}."))?;
    let content = doc.get_page_content_with_limit(pid, 256 * 1024 * 1024).map_err(|e| format!("Could not read page {page}: {e}"))?;
    let ops = Content::decode(&content).map_err(|e| format!("Could not parse page {page}: {e}"))?;
    let resources = inherited(&doc, pid, b"Resources").and_then(|o| match o {
        Object::Dictionary(d) => Some(d),
        _ => None,
    });
    let mut run = Run { doc: &doc, pieces: vec![], skipped: BTreeMap::new(), depth: 0 };
    // points → mm (Y stays up; `finish` flips it)
    run.content(&ops, resources, Affine::scale(PT_MM, PT_MM));
    let mut warnings = Vec::new();
    if pages.len() > 1 {
        warnings.push(format!("Imported page {page} of {}.", pages.len()));
    }
    if let Some(s) = summarize_skipped(&run.skipped, "text and images aren't imported — outline text before exporting") {
        warnings.push(s);
    }
    let mut groups = BTreeMap::new();
    groups.insert(format!("Page {page}"), std::mem::take(&mut run.pieces));
    // PDFs often draw shapes as touching open segments too
    let (groups, w, h) = finish(groups, Some(0.01));
    if groups.is_empty() {
        return Err("No vector shapes were found on that page (it may be text or a scanned image only).".into());
    }
    Ok(Imported { groups, width_mm: w, height_mm: h, warnings })
}
