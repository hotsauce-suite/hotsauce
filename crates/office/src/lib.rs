//! Reads office files into plain JSON the web app turns into Hotsauce documents.
//!
//! One entry point, [`read`], takes a file kind and the file's bytes. Today the only kind is
//! [`KIND_PPTX`] (PowerPoint, through craft-pptx); spreadsheets (.xls, .ods) and word-processing
//! files (.doc, .odt, .rtf) can be added as new kinds without changing the WebAssembly interface.
//!
//! The WebAssembly interface is three functions with no glue code: `office_alloc`,
//! `office_free` and `office_read` (see the bottom of this file).

use std::collections::HashMap;

use craft_pptx::{
    Paragraph, PhType, Presentation, Run, Shape, ShapeKind, TextBody,
    chart::Chart,
    placeholder::{Owner, parents},
    text::{Action, Bullet, ListStyle, RunKind},
};
use serde::Serialize;

/// A PowerPoint file (.pptx, .ppsx, .potx).
pub const KIND_PPTX: u32 = 1;

/// The result of [`read`], as JSON: `{"ok":true,"deck":…}` or `{"ok":false,"error":"…"}`.
pub fn read(kind: u32, bytes: &[u8]) -> String {
    let result = match kind {
        // Serialized straight to text: a deck's pictures can be large, and a `serde_json::Value`
        // would hold a second copy of them.
        KIND_PPTX => read_pptx(bytes).and_then(|deck| {
            serde_json::to_string(&Answer { ok: true, deck }).map_err(|e| e.to_string())
        }),
        _ => Err(format!("unknown file kind {kind}")),
    };
    match result {
        Ok(value) => value,
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    }
}

#[derive(Serialize)]
struct Answer<T: Serialize> {
    ok: bool,
    deck: T,
}

// ---------------------------------------------------------------------------------------------
// The deck, as the web app sees it.

#[derive(Serialize, Debug, Default)]
pub struct Deck {
    pub slides: Vec<SlideOut>,
    /// Pictures the slides use, in order; a slide's `image` block points into this list.
    pub media: Vec<MediaOut>,
    /// Slides PowerPoint hides in a show, left out of `slides`.
    pub hidden: usize,
    /// Slides the file lists but that couldn't be read, left out of `slides`.
    pub unreadable: usize,
}

#[derive(Serialize, Debug, Default)]
pub struct SlideOut {
    /// The slide's title placeholder, empty when it has none.
    pub title: Vec<RunOut>,
    pub blocks: Vec<Block>,
    pub notes: Vec<ParaOut>,
}

#[derive(Serialize, Debug)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Block {
    Text { paragraphs: Vec<ParaOut> },
    Image { media: usize, alt: String },
    Table { rows: Vec<Vec<Vec<ParaOut>>> },
    Chart { title: String, categories: Vec<String>, series: Vec<SeriesOut> },
}

#[derive(Serialize, Debug)]
pub struct SeriesOut {
    pub name: String,
    pub values: Vec<Option<f64>>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ParaOut {
    /// Outline level 0–8.
    pub level: u8,
    /// `"bullet"`, `"number"` or `"none"`.
    pub list: &'static str,
    pub runs: Vec<RunOut>,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct RunOut {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct MediaOut {
    pub name: String,
    #[serde(rename = "type")]
    pub content_type: String,
    /// The picture's bytes, base64.
    pub data: String,
}

// ---------------------------------------------------------------------------------------------
// PowerPoint.

fn read_pptx(bytes: &[u8]) -> Result<Deck, String> {
    if !craft_pptx::sniff(bytes) {
        return Err(if bytes.starts_with(b"PK") {
            "the file is damaged".into()
        } else {
            "this isn’t a PowerPoint file".into()
        });
    }
    let (pres, missing) =
        craft_pptx::import_checked(bytes, &craft_pptx::Plain).map_err(|e| e.to_string())?;
    let mut deck = deck_of(&pres);
    deck.unreadable = missing.len();
    Ok(deck)
}

/// Maximum nesting depth for ShapeKind::Group to prevent stack overflow on crafted PPTX files.
const MAX_GROUP_DEPTH: usize = 64;

/// Pictures used so far: each media id once, in the order slides first use it.
struct Pictures<'a> {
    pres: &'a Presentation,
    by_id: HashMap<u32, usize>,
    index: HashMap<u32, usize>,
    out: Vec<MediaOut>,
}

impl<'a> Pictures<'a> {
    fn new(pres: &'a Presentation) -> Self {
        let by_id = pres.media.iter().enumerate().map(|(i, m)| (m.id.0, i)).collect();
        Self { pres, by_id, index: HashMap::new(), out: Vec::new() }
    }

    fn add(&mut self, id: craft_pptx::MediaId) -> Option<usize> {
        if let Some(&i) = self.index.get(&id.0) {
            return Some(i);
        }
        let &pos = self.by_id.get(&id.0)?;
        let item = self.pres.media.get(pos)?;
        if item.link.is_some() || item.data.is_empty() || !is_picture(&item.content_type) {
            return None;
        }
        let i = self.out.len();
        self.out.push(MediaOut {
            name: item.name.clone(),
            content_type: item.content_type.clone(),
            data: base64(&item.data),
        });
        self.index.insert(id.0, i);
        Some(i)
    }
}

/// Pictures a browser shows. EMF/WMF and TIFF don't render on the web, so they're left out.
fn is_picture(content_type: &str) -> bool {
    matches!(
        content_type,
        "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp" | "image/svg+xml" | "image/bmp"
    )
}

/// Where a slide's placeholders take their bullets from: its layout and master.
struct Context<'a> {
    pres: &'a Presentation,
    slide: &'a craft_pptx::Slide,
}

impl<'a> Context<'a> {
    /// The list styles a shape's paragraphs inherit, nearest first: its own, its layout and
    /// master placeholders', and for body text the master's body style.
    fn styles(&self, shape: &'a Shape) -> (Vec<&'a ListStyle>, bool) {
        let mut styles = Vec::new();
        if let Some(text) = &shape.text {
            styles.push(&text.list_style);
        }
        let Some(ph) = &shape.ph else { return (styles, false) };
        let mut body = matches!(ph.kind, PhType::Body | PhType::Obj);
        if let Some((master, layout)) = self.pres.layout(self.slide.layout) {
            let (lp, mp) = parents(master, Some(layout), Owner::Slide, shape);
            for parent in [lp, mp].into_iter().flatten() {
                if let Some(text) = &parent.text {
                    styles.push(&text.list_style);
                }
            }
            // A placeholder inherits by type: a body box on a layout can become a subtitle.
            if let Some(kind) = lp.and_then(Shape::ph_type) {
                body = matches!(kind, PhType::Body | PhType::Obj);
            }
            if body {
                styles.push(&master.body_style);
            }
        }
        (styles, body)
    }
}

pub fn deck_of(pres: &Presentation) -> Deck {
    let mut pictures = Pictures::new(pres);
    let mut deck = Deck::default();
    for slide in &pres.slides {
        if slide.hidden {
            deck.hidden += 1;
            continue;
        }
        let mut out = SlideOut::default();
        let cx = Context { pres, slide };
        for shape in &slide.shapes {
            shape_into(shape, &mut out, &mut pictures, &cx, 0);
        }
        out.notes = notes_of(&slide.notes);
        deck.slides.push(out);
    }
    deck.media = pictures.out;
    deck
}

fn is_title(shape: &Shape) -> bool {
    shape.ph.as_ref().is_some_and(|ph| matches!(ph.kind, PhType::Title | PhType::CtrTitle))
}

/// Placeholders PowerPoint fills itself (date, footer, slide number): not the slide's content.
fn is_furniture(shape: &Shape) -> bool {
    shape.ph.as_ref().is_some_and(|ph| {
        matches!(ph.kind, PhType::Date | PhType::Footer | PhType::SlideNum | PhType::Header | PhType::SlideImage)
    })
}

fn shape_into<'a>(
    shape: &'a Shape,
    slide: &mut SlideOut,
    pictures: &mut Pictures,
    cx: &Context<'a>,
    depth: usize,
) {
    if depth > MAX_GROUP_DEPTH || shape.hidden || is_furniture(shape) {
        return;
    }
    if is_title(shape) && slide.title.is_empty() {
        if let Some(text) = &shape.text {
            let runs: Vec<RunOut> = text
                .paragraphs
                .iter()
                .enumerate()
                .flat_map(|(i, p)| {
                    let mut runs = runs_of(p);
                    if i > 0 {
                        runs.insert(0, RunOut { text: " ".into(), ..Default::default() });
                    }
                    runs
                })
                .collect();
            if runs.iter().any(|r| !r.text.trim().is_empty()) {
                slide.title = runs;
                return;
            }
        }
    }
    match &shape.kind {
        ShapeKind::Group { children, .. } => {
            for child in children {
                shape_into(child, slide, pictures, cx, depth + 1);
            }
            return;
        }
        ShapeKind::Picture { fill } => {
            if let Some(media) = pictures.add(fill.media) {
                slide.blocks.push(Block::Image { media, alt: alt_of(shape) });
            }
        }
        ShapeKind::Media(clip) => {
            if let Some(media) = clip.poster.and_then(|p| pictures.add(p)) {
                slide.blocks.push(Block::Image { media, alt: alt_of(shape) });
            }
        }
        ShapeKind::Opaque { preview: Some(p), .. } | ShapeKind::Model3d { poster: Some(p), .. } => {
            if let Some(media) = pictures.add(*p) {
                slide.blocks.push(Block::Image { media, alt: alt_of(shape) });
            }
        }
        ShapeKind::Table(table) => {
            let rows: Vec<Vec<Vec<ParaOut>>> = table
                .rows
                .iter()
                .map(|row| row.cells.iter().map(|cell| paragraphs_of(&cell.text, &[], false)).collect())
                .collect();
            if !rows.is_empty() {
                slide.blocks.push(Block::Table { rows });
            }
        }
        ShapeKind::Chart(chart) => slide.blocks.push(chart_of(chart)),
        _ => {}
    }
    if let Some(text) = &shape.text {
        let (styles, body) = cx.styles(shape);
        let paragraphs = paragraphs_of(text, &styles, body);
        if !paragraphs.is_empty() {
            slide.blocks.push(Block::Text { paragraphs });
        }
    }
}

fn alt_of(shape: &Shape) -> String {
    let alt = if shape.descr.trim().is_empty() { &shape.title } else { &shape.descr };
    one_line(alt)
}

/// Alt text and chart labels go on one line of Markdown, so any line breaks become spaces.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn chart_of(chart: &Chart) -> Block {
    Block::Chart {
        title: one_line(chart.title.as_deref().unwrap_or_default()),
        categories: chart.categories.iter().map(|c| one_line(c)).collect(),
        series: chart
            .series
            .iter()
            .map(|s| SeriesOut { name: one_line(&s.name), values: s.values.clone() })
            .collect(),
    }
}

/// A text body's paragraphs, without empty ones. A paragraph without a bullet of its own takes
/// the first one `styles` give for its level; with none, body placeholders are bulleted.
fn paragraphs_of(text: &TextBody, styles: &[&ListStyle], body: bool) -> Vec<ParaOut> {
    text.paragraphs
        .iter()
        .filter_map(|p| {
            let runs = runs_of(p);
            if runs.iter().all(|r| r.text.trim().is_empty()) {
                return None;
            }
            let level = usize::from(p.level.min(8));
            let inherited = || {
                styles.iter().find_map(|style| {
                    let at_level = style.levels.get(level).and_then(Option::as_ref);
                    at_level.and_then(|l| l.para.bullet.as_ref())
                })
            };
            let list = match p.props.bullet.as_ref().or_else(inherited) {
                Some(Bullet::None) => "none",
                Some(Bullet::AutoNum { .. }) => "number",
                Some(Bullet::Char { .. } | Bullet::Picture { .. }) => "bullet",
                None if body => "bullet",
                None => "none",
            };
            Some(ParaOut { level: p.level.min(8), list, runs })
        })
        .collect()
}

/// Notes are plain paragraphs: the slide-image and slide-number placeholders aren't in them.
fn notes_of(notes: &TextBody) -> Vec<ParaOut> {
    paragraphs_of(notes, &[], false)
}

fn runs_of(p: &Paragraph) -> Vec<RunOut> {
    p.runs.iter().filter_map(run_of).collect()
}

fn run_of(run: &Run) -> Option<RunOut> {
    let text = match &run.kind {
        RunKind::Break => "\n".to_string(),
        // A slide-number or date field shows its last value; the show will be elsewhere.
        RunKind::Field { field } if field == "slidenum" || field.starts_with("datetime") => return None,
        _ => run.text.clone(),
    };
    if text.is_empty() {
        return None;
    }
    let link = run.props.link.as_ref().and_then(|l| match &l.action {
        Action::Url { url } if !url.trim().is_empty() => Some(url.clone()),
        _ => None,
    });
    Some(RunOut {
        text,
        bold: run.props.bold.unwrap_or(false),
        italic: run.props.italic.unwrap_or(false),
        link,
    })
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

// ---------------------------------------------------------------------------------------------
// The WebAssembly interface: the caller allocates `len` bytes with `office_alloc`, copies the
// file in, calls `office_read`, reads the JSON from the returned pointer and length, then frees
// both buffers with `office_free`.

/// # Safety
/// Returns a buffer of `len` bytes the caller must free with `office_free(ptr, len)`.
#[unsafe(no_mangle)]
pub extern "C" fn office_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from `office_alloc`, or from `office_read`'s result.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn office_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        // SAFETY: allocated by office_alloc/office_read with this capacity.
        unsafe { drop(Vec::from_raw_parts(ptr, 0, len)) };
    }
}

/// Reads `len` bytes at `ptr` as a file of `kind`. Returns the JSON's pointer in the high 32 bits
/// and its length in the low 32 bits.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn office_read(kind: u32, ptr: *const u8, len: usize) -> u64 {
    let payload = if ptr.is_null() && len > 0 {
        serde_json::json!({ "ok": false, "error": "null input buffer" }).to_string()
    } else {
        // SAFETY: the caller copied `len` bytes there (or `len == 0`).
        let bytes = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
        read(kind, bytes)
    };
    let json = payload.into_bytes().into_boxed_slice();
    let out_len = json.len();
    let out_ptr = Box::into_raw(json) as *mut u8;
    ((out_ptr as usize as u64) << 32) | out_len as u64
}

#[cfg(test)]
mod tests;

