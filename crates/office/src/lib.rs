//! Reads office files into plain JSON the web app turns into Hotsauce documents and tables, and
//! writes branded PowerPoint (.pptx) decks from Hotsauce slides Docs.
//!
//! One entry point, [`read_with_password`], takes a file kind, the file's bytes and an optional
//! password. [`write_pptx`] builds a `.pptx` from JSON.
//!
//! The WebAssembly interface has no glue code: `office_alloc`, `office_free`, `office_read`,
//! `office_read_with_password` and `office_write_pptx` (see the bottom of this file).

use std::collections::HashMap;

use craft_pptx::{
    Paragraph, PhType, Presentation, Run, Shape, ShapeKind, TextBody,
    chart::Chart,
    placeholder::{Owner, parents},
    text::{Action, Bullet, ListStyle, RunKind},
};
use serde::Serialize;

mod doc;
mod pptx_write;
mod sheet;

/// A PowerPoint file (.pptx, .ppsx, .potx), including password-protected OOXML.
pub const KIND_PPTX: u32 = 1;
/// A legacy PowerPoint 95/97-2003 binary file (.ppt, .pps, .pot).
pub const KIND_PPT: u32 = 2;
/// A Word document (.docx), including password-protected OOXML.
pub const KIND_DOCX: u32 = 3;
/// A legacy Word 97-2003 binary document (.doc), including password-protected.
pub const KIND_DOC: u32 = 4;
/// A Rich Text Format document (.rtf).
pub const KIND_RTF: u32 = 5;
/// An OpenDocument Text file (.odt, .fodt), including password-protected.
pub const KIND_ODT: u32 = 6;
/// An Excel workbook (.xlsx, .xlsm, .xlsb), including password-protected OOXML.
pub const KIND_XLSX: u32 = 7;
/// A legacy Excel 97-2003 binary workbook (.xls), including password-protected.
pub const KIND_XLS: u32 = 8;
/// An OpenDocument spreadsheet (.ods, .ots, .fods), including password-protected.
pub const KIND_ODS: u32 = 9;

#[derive(Debug)]
pub(crate) struct OfficeError {
    pub message: String,
    pub code: Option<&'static str>,
}

impl OfficeError {
    pub fn password_required(msg: impl Into<String>) -> Self {
        Self { message: msg.into(), code: Some("password_required") }
    }
    pub fn wrong_password(msg: impl Into<String>) -> Self {
        Self { message: msg.into(), code: Some("wrong_password") }
    }
    pub fn other(msg: impl Into<String>) -> Self {
        Self { message: msg.into(), code: None }
    }
}

/// The result of [`read`], as JSON: `{"ok":true,"deck"|"doc"|"sheet":…}` or
/// `{"ok":false,"error":"…","code":…}`.
pub fn read(kind: u32, bytes: &[u8]) -> String {
    read_inner(kind, bytes, None, true)
}

/// Reads `bytes` as `kind`, skipping embedded media extraction/base64 (for server search indexing).
pub fn read_text_only(kind: u32, bytes: &[u8]) -> String {
    read_inner(kind, bytes, None, false)
}

/// Reads `bytes` as `kind`, decrypting with `password` when the file is password-protected.
pub fn read_with_password(kind: u32, bytes: &[u8], password: Option<&str>) -> String {
    read_inner(kind, bytes, password, true)
}

fn read_inner(kind: u32, bytes: &[u8], password: Option<&str>, for_import: bool) -> String {
    let include_media = for_import;
    let result = match kind {
        // Serialized straight to text: pictures can be large, and a `serde_json::Value` would hold
        // a second copy of them.
        KIND_PPTX => read_pptx(bytes, password, include_media).and_then(|deck| {
            serde_json::to_string(&DeckAnswer { ok: true, deck })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_PPT => read_ppt_binary(bytes, include_media).and_then(|deck| {
            serde_json::to_string(&DeckAnswer { ok: true, deck })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_DOCX => doc::read_docx(bytes, password, include_media).and_then(|doc| {
            serde_json::to_string(&DocAnswer { ok: true, doc })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_DOC => doc::read_doc_binary(bytes, password, include_media).and_then(|doc| {
            serde_json::to_string(&DocAnswer { ok: true, doc })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_RTF => doc::read_rtf(bytes).and_then(|doc| {
            serde_json::to_string(&DocAnswer { ok: true, doc })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_ODT => doc::read_odt(bytes, password, include_media).and_then(|doc| {
            serde_json::to_string(&DocAnswer { ok: true, doc })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_XLSX => sheet::read_xlsx(bytes, password, for_import).and_then(|sheet| {
            serde_json::to_string(&SheetAnswer { ok: true, sheet })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_XLS => sheet::read_xls(bytes, password).and_then(|sheet| {
            serde_json::to_string(&SheetAnswer { ok: true, sheet })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        KIND_ODS => sheet::read_ods(bytes, password, for_import).and_then(|sheet| {
            serde_json::to_string(&SheetAnswer { ok: true, sheet })
                .map_err(|e| OfficeError::other(e.to_string()))
        }),
        _ => Err(OfficeError::other(format!("unknown file kind {kind}"))),
    };
    match result {
        Ok(value) => value,
        Err(err) => match err.code {
            Some(code) => serde_json::json!({ "ok": false, "error": err.message, "code": code }).to_string(),
            None => serde_json::json!({ "ok": false, "error": err.message }).to_string(),
        },
    }
}

/// Builds a PowerPoint (.pptx) deck from a JSON [`pptx_write::ExportRequest`].
/// Returns `{"ok":true,"pptx":"<base64>"}` or `{"ok":false,"error":"…"}`.
pub fn write_pptx(json_bytes: &[u8]) -> String {
    match pptx_write::build_pptx_base64(json_bytes) {
        Ok(pptx) => serde_json::json!({ "ok": true, "pptx": pptx }).to_string(),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    }
}

#[derive(Serialize)]
struct DeckAnswer<T: Serialize> {
    ok: bool,
    deck: T,
}

#[derive(Serialize)]
struct DocAnswer<T: Serialize> {
    ok: bool,
    doc: T,
}

#[derive(Serialize)]
struct SheetAnswer<T: Serialize> {
    ok: bool,
    sheet: T,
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

fn read_pptx(bytes: &[u8], password: Option<&str>, include_media: bool) -> Result<Deck, OfficeError> {
    let owned;
    let package = if craft_offcrypto::is_encrypted(bytes) {
        owned = craft_offcrypto::decrypt(bytes, password).map_err(|e| match e {
            craft_offcrypto::Error::PasswordRequired => {
                OfficeError::password_required("this presentation is protected with a password")
            }
            craft_offcrypto::Error::WrongPassword => {
                OfficeError::wrong_password("the password is incorrect")
            }
            other => OfficeError::other(other.to_string()),
        })?;
        owned.as_slice()
    } else {
        bytes
    };
    if !craft_pptx::sniff(package) {
        return Err(OfficeError::other(if package.starts_with(b"PK") {
            "the file is damaged"
        } else {
            "this isn’t a PowerPoint file"
        }));
    }
    let (pres, missing) = craft_pptx::import_checked(package, &craft_pptx::Plain)
        .map_err(|e| OfficeError::other(e.to_string()))?;
    let mut deck = deck_of_opts(&pres, include_media);
    deck.unreadable = missing.len();
    Ok(deck)
}

fn read_ppt_binary(bytes: &[u8], include_media: bool) -> Result<Deck, OfficeError> {
    if !craft_ppt_binary::sniff(bytes) {
        return Err(OfficeError::other("this isn’t a PowerPoint file"));
    }
    let (pres, missing) = craft_ppt_binary::import_checked(bytes, &craft_pptx::Plain).map_err(|e| {
        match e {
            craft_ppt_binary::PptError::Encrypted => OfficeError::other(
                "password-protected older .ppt files can’t be opened here; save it as .pptx in PowerPoint first",
            ),
            other => OfficeError::other(other.to_string()),
        }
    })?;
    let mut deck = deck_of_opts(&pres, include_media);
    deck.unreadable = missing.len();
    Ok(deck)
}

/// Maximum nesting depth for ShapeKind::Group to prevent stack overflow on crafted PPTX files.
const MAX_GROUP_DEPTH: usize = 64;

/// Pictures used so far: each media id once, in the order slides first use it.
struct Pictures<'a> {
    pres: &'a Presentation,
    include_media: bool,
    by_id: HashMap<u32, usize>,
    index: HashMap<u32, usize>,
    out: Vec<MediaOut>,
}

impl<'a> Pictures<'a> {
    fn new(pres: &'a Presentation, include_media: bool) -> Self {
        let by_id = pres.media.iter().enumerate().map(|(i, m)| (m.id.0, i)).collect();
        Self { pres, include_media, by_id, index: HashMap::new(), out: Vec::new() }
    }

    fn add(&mut self, id: craft_pptx::MediaId) -> Option<usize> {
        if !self.include_media {
            return None;
        }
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
pub(crate) fn is_picture(content_type: &str) -> bool {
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
    deck_of_opts(pres, true)
}

fn deck_of_opts(pres: &Presentation, include_media: bool) -> Deck {
    let mut pictures = Pictures::new(pres, include_media);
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
pub(crate) fn one_line(text: &str) -> String {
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

pub(crate) fn base64(bytes: &[u8]) -> String {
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

fn pack_json(payload: String) -> u64 {
    let json = payload.into_bytes().into_boxed_slice();
    let out_len = json.len();
    let out_ptr = Box::into_raw(json) as *mut u8;
    ((out_ptr as usize as u64) << 32) | out_len as u64
}

// ---------------------------------------------------------------------------------------------
// The WebAssembly interface: the caller allocates `len` bytes with `office_alloc`, copies the
// file in, calls `office_read` / `office_read_with_password` / `office_write_pptx`, reads the
// JSON from the returned pointer and length, then frees the buffers with `office_free`.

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
    // SAFETY: caller upholds pointer/length validity.
    unsafe { office_read_with_password(kind, ptr, len, std::ptr::null(), 0) }
}

/// Reads `len` bytes at `ptr` as a file of `kind`, optionally decrypting with UTF-8 password
/// bytes at `pw_ptr`/`pw_len`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes, and `pw_ptr` (when non-null) to `pw_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn office_read_with_password(
    kind: u32,
    ptr: *const u8,
    len: usize,
    pw_ptr: *const u8,
    pw_len: usize,
) -> u64 {
    let payload = if ptr.is_null() && len > 0 {
        serde_json::json!({ "ok": false, "error": "null input buffer" }).to_string()
    } else {
        // SAFETY: the caller copied `len` bytes there (or `len == 0`).
        let bytes = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
        let pw_str = if !pw_ptr.is_null() && pw_len > 0 {
            // SAFETY: the caller copied `pw_len` UTF-8 bytes there.
            let pw_bytes = unsafe { std::slice::from_raw_parts(pw_ptr, pw_len) };
            std::str::from_utf8(pw_bytes).ok()
        } else {
            None
        };
        read_with_password(kind, bytes, pw_str)
    };
    pack_json(payload)
}

/// Reads `len` bytes at `ptr` as a file of `kind`, skipping embedded pictures (for search indexing).
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn office_read_text_only(kind: u32, ptr: *const u8, len: usize) -> u64 {
    let payload = if ptr.is_null() && len > 0 {
        serde_json::json!({ "ok": false, "error": "null input buffer" }).to_string()
    } else {
        // SAFETY: the caller copied `len` bytes there (or `len == 0`).
        let bytes = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
        read_text_only(kind, bytes)
    };
    pack_json(payload)
}

/// Builds a PowerPoint (.pptx) presentation from a UTF-8 JSON request at `ptr`/`len`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn office_write_pptx(ptr: *const u8, len: usize) -> u64 {
    let payload = if ptr.is_null() && len > 0 {
        serde_json::json!({ "ok": false, "error": "null input buffer" }).to_string()
    } else {
        // SAFETY: the caller copied `len` bytes there (or `len == 0`).
        let bytes = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
        write_pptx(bytes)
    };
    pack_json(payload)
}

#[cfg(test)]
mod tests;

