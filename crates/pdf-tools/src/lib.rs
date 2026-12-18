//! PDF security (unlock + AES-256 protect) and metadata inspection/editing/stripping for
//! Hotsauce Files, built on `craft-pdf::cos`.
//!
//! Glue-free WebAssembly exports:
//! - `pdf_alloc`, `pdf_free`
//! - `pdf_inspect`
//! - `pdf_unlock`
//! - `pdf_protect`
//! - `pdf_update_metadata`

use std::sync::Arc;

use craft_pdf::cos::{
    Algorithm, CosError, Dict, Document, NewEncryption, Object, PdfString, SaveOptions, write_full,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Default, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfMetadata {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub keywords: String,
    #[serde(default)]
    pub creator: String,
    #[serde(default)]
    pub producer: String,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PdfInspectInfo {
    pub version: String,
    pub encrypted: bool,
    pub has_xmp: bool,
    pub has_info: bool,
    pub metadata: PdfMetadata,
}

#[derive(Serialize)]
struct InfoReply {
    ok: bool,
    info: PdfInspectInfo,
}

#[derive(Serialize)]
struct PdfReply {
    ok: bool,
    pdf: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProtectRequest {
    pub user_password: String,
    #[serde(default)]
    pub owner_password: Option<String>,
    #[serde(default)]
    pub open_password: Option<String>,
    /// 64–96 hex chars (32 random bytes for key seed + optional 16 bytes for file ID entropy).
    pub seed_hex: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadataRequest {
    #[serde(default)]
    pub open_password: Option<String>,
    #[serde(default)]
    pub strip_all: bool,
    #[serde(default)]
    pub metadata: Option<PdfMetadata>,
    /// 32+ hex chars (16+ random bytes from browser `crypto.getRandomValues`).
    pub seed_hex: String,
}

#[derive(Debug)]
struct ToolError {
    message: String,
    code: Option<&'static str>,
}

impl ToolError {
    fn password_required() -> Self {
        Self {
            message: "This PDF is locked with a password.".into(),
            code: Some("password_required"),
        }
    }
    fn wrong_password() -> Self {
        Self {
            message: "The password is incorrect.".into(),
            code: Some("wrong_password"),
        }
    }
    fn other(msg: impl Into<String>) -> Self {
        Self { message: msg.into(), code: None }
    }
}

fn open_doc(bytes: &[u8], password: Option<&str>) -> Result<Document, ToolError> {
    if bytes.is_empty() {
        return Err(ToolError::other("This file is empty."));
    }
    Document::open_with_password(Arc::new(bytes.to_vec()), password).map_err(|e| match e {
        CosError::NeedsPassword => ToolError::password_required(),
        CosError::WrongPassword => ToolError::wrong_password(),
        other => ToolError::other(format!("Couldn’t read this PDF ({other}).")),
    })
}

fn decode_hex(hex: &str) -> Result<Vec<u8>, ToolError> {
    let clean = hex.trim();
    if clean.len() % 2 != 0 {
        return Err(ToolError::other("invalid entropy seed"));
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    let bytes = clean.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let s = std::str::from_utf8(pair).map_err(|_| ToolError::other("invalid entropy seed"))?;
        let val = u8::from_str_radix(s, 16).map_err(|_| ToolError::other("invalid entropy seed"))?;
        out.push(val);
    }
    Ok(out)
}

fn read_info_str(doc: &Document, dict: &Dict, key: &[u8]) -> String {
    let Some(val) = dict.get(key) else {
        return String::new();
    };
    match doc.resolve(val).as_ref() {
        Object::String(s) => s.text_chars().collect::<String>().trim().to_string(),
        _ => String::new(),
    }
}

fn set_or_remove_info(dict: &mut Dict, key: &[u8], value: &str) {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        dict.remove(key);
    } else {
        dict.set(key.to_vec(), Object::String(PdfString::text(trimmed)));
    }
}

fn read_metadata(doc: &Document) -> (PdfMetadata, bool) {
    let info_obj = doc.trailer().get(b"Info").map(|v| doc.resolve(v));
    let Some(obj) = info_obj else {
        return (PdfMetadata::default(), false);
    };
    let Object::Dict(dict) = obj.as_ref() else {
        return (PdfMetadata::default(), false);
    };
    let has_info = !dict.is_empty();
    let meta = PdfMetadata {
        title: read_info_str(doc, dict, b"Title"),
        author: read_info_str(doc, dict, b"Author"),
        subject: read_info_str(doc, dict, b"Subject"),
        keywords: read_info_str(doc, dict, b"Keywords"),
        creator: read_info_str(doc, dict, b"Creator"),
        producer: read_info_str(doc, dict, b"Producer"),
    };
    (meta, has_info)
}

// Indirect references are visited once by the bounded COS reader, using their actual
// generation. Inspect direct dictionaries too (e.g. a page's inline resource dictionaries).
fn contains_metadata(value: &Object) -> bool {
    if let Object::Array(items) = value {
        return items.iter().any(contains_metadata);
    }
    value.as_dict().is_some_and(|dict| {
        dict.contains(b"Metadata")
            || dict.name(b"Type") == Some(b"Metadata".as_slice())
            || dict.iter().any(|(_, child)| contains_metadata(child))
    })
}

fn remove_metadata(value: &mut Object) {
    if let Object::Array(items) = value {
        for item in items {
            remove_metadata(item);
        }
        return;
    }
    let Some(dict) = value.as_dict_mut() else {
        return;
    };
    if dict.name(b"Type") == Some(b"Metadata".as_slice()) {
        // A stream can have a second reference outside a /Metadata entry.
        *value = Object::Null;
        return;
    }
    dict.remove(b"Metadata");
    let nested: Vec<_> = dict.iter()
        .filter(|(_, child)| contains_metadata(child))
        .map(|(key, _)| key.clone())
        .collect();
    for key in nested {
        if let Some(child) = dict.get_mut(&key) {
            remove_metadata(child);
        }
    }
}

fn metadata_error(e: CosError) -> ToolError {
    ToolError::other(format!("Couldn’t check all the metadata in this PDF ({e})."))
}

fn has_xmp_metadata(doc: &Document) -> Result<bool, ToolError> {
    let reachable = craft_pdf::cos::reachable_objects(doc).map_err(metadata_error)?;
    for (_, object) in doc.scan_objects_subset(reachable.into_iter().collect()) {
        if contains_metadata(object.map_err(metadata_error)?.as_ref()) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn strip_catalog_xmp(doc: &mut Document) {
    if let Some(root_ref) = doc.root() {
        if let Object::Dict(mut catalog) = doc.get(root_ref).as_ref().clone() {
            if catalog.remove(b"Metadata").is_some() {
                doc.set(root_ref, Object::Dict(catalog));
            }
        }
    }
}

fn strip_all_metadata_streams(doc: &mut Document) -> Result<(), ToolError> {
    let reachable = craft_pdf::cos::reachable_objects(doc).map_err(metadata_error)?;
    for (reference, item) in doc.scan_objects_subset(reachable.into_iter().collect()) {
        let object = item.map_err(metadata_error)?;
        if contains_metadata(&object) {
            let mut clean = object.as_ref().clone();
            remove_metadata(&mut clean);
            doc.set_existing(reference, clean).map_err(metadata_error)?;
        }
    }
    Ok(())
}

fn save_opts(entropy: &[u8]) -> SaveOptions {
    let mut id_entropy = [0u8; 16];
    let n = entropy.len().min(16);
    id_entropy[..n].copy_from_slice(&entropy[..n]);
    SaveOptions { id_entropy: Some(id_entropy), ..Default::default() }
}

fn format_err(err: ToolError) -> String {
    match err.code {
        Some(code) => serde_json::json!({ "ok": false, "error": err.message, "code": code }).to_string(),
        None => serde_json::json!({ "ok": false, "error": err.message }).to_string(),
    }
}

pub fn inspect(bytes: &[u8], password: Option<&str>) -> String {
    match inspect_inner(bytes, password) {
        Ok(info) => serde_json::to_string(&InfoReply { ok: true, info })
            .unwrap_or_else(|e| format_err(ToolError::other(e.to_string()))),
        Err(e) => format_err(e),
    }
}

fn inspect_inner(bytes: &[u8], password: Option<&str>) -> Result<PdfInspectInfo, ToolError> {
    let doc = open_doc(bytes, password)?;
    let (metadata, has_info) = read_metadata(&doc);
    Ok(PdfInspectInfo {
        version: doc.version().to_string(),
        encrypted: doc.security().is_some(),
        has_xmp: has_xmp_metadata(&doc)?,
        has_info,
        metadata,
    })
}

pub fn unlock(bytes: &[u8], password: Option<&str>, seed_hex: &str) -> String {
    match unlock_inner(bytes, password, seed_hex) {
        Ok(pdf) => serde_json::to_string(&PdfReply { ok: true, pdf: base64(&pdf) })
            .unwrap_or_else(|e| format_err(ToolError::other(e.to_string()))),
        Err(e) => format_err(e),
    }
}

fn unlock_inner(bytes: &[u8], password: Option<&str>, seed_hex: &str) -> Result<Vec<u8>, ToolError> {
    let mut doc = open_doc(bytes, password)?;
    doc.remove_encryption();
    doc.require_full_save_with_new_id();
    let entropy = decode_hex(seed_hex)?;
    if entropy.len() < 16 {
        return Err(ToolError::other("entropy seed must be at least 16 bytes"));
    }
    write_full(&doc, &save_opts(&entropy))
        .map_err(|e| ToolError::other(format!("Couldn’t write unlocked PDF ({e}).")))
}

pub fn protect(bytes: &[u8], req_json: &[u8]) -> String {
    match protect_inner(bytes, req_json) {
        Ok(pdf) => serde_json::to_string(&PdfReply { ok: true, pdf: base64(&pdf) })
            .unwrap_or_else(|e| format_err(ToolError::other(e.to_string()))),
        Err(e) => format_err(e),
    }
}

fn protect_inner(bytes: &[u8], req_json: &[u8]) -> Result<Vec<u8>, ToolError> {
    let req: ProtectRequest = serde_json::from_slice(req_json)
        .map_err(|e| ToolError::other(format!("invalid protect request ({e})")))?;
    if req.user_password.is_empty()
        || craft_pdf::crypt::effective_password(Algorithm::Aes256, &req.user_password).is_empty()
    {
        return Err(ToolError::other("Enter a password to protect this PDF."));
    }
    let raw_seed = decode_hex(&req.seed_hex)?;
    if raw_seed.len() < 32 {
        return Err(ToolError::other("encryption seed must be 32 bytes"));
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&raw_seed[..32]);
    // Domain-separate file ID entropy from the AES-256 key seed when 48+ bytes are supplied.
    let id_entropy = if raw_seed.len() >= 48 { &raw_seed[32..48] } else { &raw_seed[16..32] };

    let mut doc = open_doc(bytes, req.open_password.as_deref())?;
    let owner = req
        .owner_password
        .as_deref()
        .filter(|s| !craft_pdf::crypt::effective_password(Algorithm::Aes256, s).is_empty())
        .unwrap_or(&req.user_password);
    doc.set_encryption(&NewEncryption {
        algorithm: Algorithm::Aes256,
        user_password: &req.user_password,
        owner_password: owner,
        permissions: -1,
        encrypt_metadata: true,
        seed,
    })
    .map_err(|e| ToolError::other(format!("Couldn’t encrypt this PDF ({e}).")))?;
    doc.require_full_save_with_new_id();

    write_full(&doc, &save_opts(id_entropy))
        .map_err(|e| ToolError::other(format!("Couldn’t write protected PDF ({e}).")))
}

pub fn update_metadata(bytes: &[u8], req_json: &[u8]) -> String {
    match update_metadata_inner(bytes, req_json) {
        Ok(pdf) => serde_json::to_string(&PdfReply { ok: true, pdf: base64(&pdf) })
            .unwrap_or_else(|e| format_err(ToolError::other(e.to_string()))),
        Err(e) => format_err(e),
    }
}

fn update_metadata_inner(bytes: &[u8], req_json: &[u8]) -> Result<Vec<u8>, ToolError> {
    let req: UpdateMetadataRequest = serde_json::from_slice(req_json)
        .map_err(|e| ToolError::other(format!("invalid metadata request ({e})")))?;
    let entropy = decode_hex(&req.seed_hex)?;
    if entropy.len() < 16 {
        return Err(ToolError::other("entropy seed must be at least 16 bytes"));
    }

    let mut doc = open_doc(bytes, req.open_password.as_deref())?;

    if req.strip_all {
        doc.trailer_mut().remove(b"Info");
        strip_all_metadata_streams(&mut doc)?;
        doc.require_full_save_with_new_id();
    } else if let Some(meta) = req.metadata {
        let existing_info_ref = match doc.trailer().get(b"Info") {
            Some(Object::Ref(r)) if matches!(doc.get(*r).as_ref(), Object::Dict(_)) => Some(*r),
            _ => None,
        };
        let mut dict = match doc.trailer().get(b"Info").map(|v| doc.resolve(v)) {
            Some(obj) => match obj.as_ref() {
                Object::Dict(d) => d.clone(),
                _ => Dict::new(),
            },
            None => Dict::new(),
        };
        set_or_remove_info(&mut dict, b"Title", &meta.title);
        set_or_remove_info(&mut dict, b"Author", &meta.author);
        set_or_remove_info(&mut dict, b"Subject", &meta.subject);
        set_or_remove_info(&mut dict, b"Keywords", &meta.keywords);
        set_or_remove_info(&mut dict, b"Creator", &meta.creator);
        set_or_remove_info(&mut dict, b"Producer", &meta.producer);

        // Remove stale catalog XMP so edited Info properties are authoritative across PDF viewers.
        strip_catalog_xmp(&mut doc);

        if dict.is_empty() {
            doc.trailer_mut().remove(b"Info");
        } else if let Some(r) = existing_info_ref {
            doc.set(r, Object::Dict(dict));
        } else {
            let r = doc.add(Object::Dict(dict));
            doc.trailer_mut().set(b"Info".to_vec(), Object::Ref(r));
        }
    }

    write_full(&doc, &save_opts(&entropy))
        .map_err(|e| ToolError::other(format!("Couldn’t write updated PDF ({e}).")))
}

// ---------------------------------------------------------------------------------------------
// Base64 encoder (zero extra dependency, matches crates/office).

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as u32;
        let b = chunk.get(1).copied().unwrap_or(0) as u32;
        let c = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (a << 16) | (b << 8) | c;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

// ---------------------------------------------------------------------------------------------
// WebAssembly entry points (identical convention to crates/office).

#[unsafe(no_mangle)]
pub extern "C" fn pdf_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must have come from `pdf_alloc(len)` or a packed reply of length `len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        // SAFETY: len=0 with cap=len is sound for both uninitialized pdf_alloc and boxed replies.
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, len);
        }
    }
}

fn pack_json(payload: String) -> u64 {
    let bytes = payload.into_bytes().into_boxed_slice();
    let len = bytes.len() as u64;
    let ptr = Box::into_raw(bytes) as *mut u8 as usize as u64;
    (ptr << 32) | len
}

unsafe fn slice_of<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        // SAFETY: caller copied `len` bytes into `ptr`.
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

/// # Safety
/// Callers must pass valid pointers and lengths allocated via `pdf_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_inspect(
    ptr: *const u8,
    len: usize,
    pw_ptr: *const u8,
    pw_len: usize,
) -> u64 {
    let bytes = unsafe { slice_of(ptr, len) };
    let pw_bytes = unsafe { slice_of(pw_ptr, pw_len) };
    let pw = if pw_bytes.is_empty() { None } else { std::str::from_utf8(pw_bytes).ok() };
    pack_json(inspect(bytes, pw))
}

/// # Safety
/// Callers must pass valid pointers and lengths allocated via `pdf_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_unlock(
    ptr: *const u8,
    len: usize,
    pw_ptr: *const u8,
    pw_len: usize,
    seed_ptr: *const u8,
    seed_len: usize,
) -> u64 {
    let bytes = unsafe { slice_of(ptr, len) };
    let pw_bytes = unsafe { slice_of(pw_ptr, pw_len) };
    // Preserve explicit empty string ("") when pw_ptr is passed for owner-only encrypted PDFs.
    let pw = if pw_bytes.is_empty() { Some("") } else { std::str::from_utf8(pw_bytes).ok() };
    let seed = std::str::from_utf8(unsafe { slice_of(seed_ptr, seed_len) }).unwrap_or("");
    pack_json(unlock(bytes, pw, seed))
}

/// # Safety
/// Callers must pass valid pointers and lengths allocated via `pdf_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_protect(
    ptr: *const u8,
    len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> u64 {
    let bytes = unsafe { slice_of(ptr, len) };
    let req = unsafe { slice_of(req_ptr, req_len) };
    pack_json(protect(bytes, req))
}

/// # Safety
/// Callers must pass valid pointers and lengths allocated via `pdf_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_update_metadata(
    ptr: *const u8,
    len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> u64 {
    let bytes = unsafe { slice_of(ptr, len) };
    let req = unsafe { slice_of(req_ptr, req_len) };
    pack_json(update_metadata(bytes, req))
}

#[cfg(test)]
mod tests;
