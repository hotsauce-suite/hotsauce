//! Glue-free WebAssembly offline spellcheck and grammar engine for Hotsauce Docs.
//!
//! Built on `craft-proof` (MIT/Apache-2.0, from `storytold/craft-libs`) with embedded
//! SCOWL English dictionaries (en-US, en-GB, en-CA, en-AU) + modern English supplement
//! from `storytold/craft-i18n` (permissive SCOWL/BSD/Public Domain).
//!
//! Exports four C ABI functions for direct instantiation from a Web Worker:
//! - `proof_alloc(len) -> *mut u8`
//! - `proof_free(ptr, len)`
//! - `proof_check(req_ptr, req_len) -> u64` (packed `(ptr << 32) | len` of UTF-8 JSON reply)
//! - `proof_suggest(req_ptr, req_len) -> u64` (packed `(ptr << 32) | len` of UTF-8 JSON reply)

use craft_proof::{IssueKind, Options, ProofLang, check_text_with, suggest_in};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckSegment {
    /// Prose text for a single paragraph, heading, or list item.
    text: String,
    /// UTF-16 offset of this segment in the host document (or 0 if caller maps itself).
    #[serde(default)]
    offset: usize,
    /// True for list items or headings where a lowercase opening word is acceptable.
    #[serde(default)]
    list_item: bool,
    /// Optional UTF-16 ranges inside `text` that represent masked inline syntax
    /// (code spans, links, wikilinks). Issues overlapping or adjacent to these are skipped.
    #[serde(default)]
    masked_ranges: Vec<[usize; 2]>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckRequest {
    #[serde(default)]
    lang: Option<String>,
    #[serde(default = "default_true")]
    grammar: bool,
    #[serde(default)]
    user_words: Vec<String>,
    #[serde(default)]
    ignore_words: Vec<String>,
    segments: Vec<CheckSegment>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuggestRequest {
    word: String,
    #[serde(default)]
    lang: Option<String>,
    #[serde(default = "default_max")]
    max: usize,
}

fn default_true() -> bool {
    true
}

fn default_max() -> usize {
    5
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProofIssueOut {
    /// Start offset in UTF-16 code units (including segment `offset`).
    start: usize,
    /// End offset in UTF-16 code units (including segment `offset`).
    end: usize,
    /// `"spelling"` or `"grammar"`.
    kind: &'static str,
    message: String,
    word: String,
    /// Pre-populated for grammar issues; spelling suggestions are fetched on demand via `proof_suggest`.
    suggestions: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckReply {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Vec<ProofIssueOut>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SuggestReply {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    suggestions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn parse_lang(tag: Option<&str>) -> ProofLang {
    match tag.map(str::trim).unwrap_or("en-US") {
        "en-GB" | "en-gb" | "en_GB" => ProofLang::EnGb,
        "en-CA" | "en-ca" | "en_CA" => ProofLang::EnCa,
        "en-AU" | "en-au" | "en_AU" => ProofLang::EnAu,
        _ => ProofLang::En,
    }
}

fn normalize_word(w: &str) -> String {
    w.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '’')
        .replace('’', "'")
        .to_lowercase()
}

fn build_word_set(user_words: &[String], ignore_words: &[String]) -> HashSet<String> {
    let mut set = HashSet::new();
    for raw in user_words.iter().chain(ignore_words.iter()) {
        let norm = normalize_word(raw);
        if !norm.is_empty() {
            set.insert(norm.clone());
            // Multi-word dictionary entries (e.g. "Morgan Holland" or "Haven Ready")
            // also allow each constituent token so individual name parts aren't flagged.
            if norm.contains(char::is_whitespace) {
                for part in norm.split_whitespace() {
                    let p = normalize_word(part);
                    if p.chars().count() >= 2 {
                        set.insert(p);
                    }
                }
            }
        }
    }
    set
}

fn is_in_custom_set(word: &str, custom: &HashSet<String>) -> bool {
    let norm = normalize_word(word);
    if norm.is_empty() {
        return false;
    }
    if custom.contains(&norm) {
        return true;
    }
    // Accept possessives (`Hotsauce's`) and simple plurals (`Hotsauces`) of custom words.
    if let Some(base) = norm.strip_suffix("'s") {
        if custom.contains(base) {
            return true;
        }
    }
    if let Some(base) = norm.strip_suffix('s') {
        if base.chars().count() >= 3 && custom.contains(base) {
            return true;
        }
    }
    // Hyphenated compounds where every part is custom or short.
    if norm.contains('-') && norm.split('-').all(|p| p.is_empty() || custom.contains(p)) {
        return true;
    }
    false
}

/// Converts a UTF-8 byte index in `text` to a UTF-16 code-unit index.
fn utf8_to_utf16(text: &str, byte_idx: usize) -> usize {
    let clamped = byte_idx.min(text.len());
    let mut idx = clamped;
    while idx > 0 && !text.is_char_boundary(idx) {
        idx -= 1;
    }
    text[..idx].encode_utf16().count()
}

fn touches_masked(start: usize, end: usize, masked: &[[usize; 2]], is_grammar: bool) -> bool {
    let pad = if is_grammar { 2 } else { 0 };
    for &[ms, me] in masked {
        let low = ms.saturating_sub(pad);
        let high = me.saturating_add(pad);
        if start < high && end > low {
            return true;
        }
    }
    false
}

fn check_impl(req: CheckRequest) -> CheckReply {
    let lang = parse_lang(req.lang.as_deref());
    let custom = build_word_set(&req.user_words, &req.ignore_words);
    let opts = Options::default();
    let mut out = Vec::new();
    const MAX_ISSUES: usize = 500;

    for seg in req.segments {
        if out.len() >= MAX_ISSUES {
            break;
        }
        if seg.text.trim().is_empty() {
            continue;
        }
        let span = [(0..seg.text.len(), lang)];
        let found = check_text_with(&seg.text, &span, &opts, req.grammar, seg.list_item);
        for issue in found {
            if out.len() >= MAX_ISSUES {
                break;
            }
            let Some(word) = seg.text.get(issue.start..issue.end) else {
                continue;
            };
            let local_start = utf8_to_utf16(&seg.text, issue.start);
            let local_end = utf8_to_utf16(&seg.text, issue.end);
            if local_start >= local_end {
                continue;
            }
            let is_grammar = issue.kind == IssueKind::Grammar;
            if touches_masked(local_start, local_end, &seg.masked_ranges, is_grammar) {
                continue;
            }
            if !is_grammar && is_in_custom_set(word, &custom) {
                continue;
            }
            out.push(ProofIssueOut {
                start: seg.offset + local_start,
                end: seg.offset + local_end,
                kind: if is_grammar { "grammar" } else { "spelling" },
                message: issue.message,
                word: word.to_string(),
                suggestions: issue.suggestions,
            });
        }
    }

    CheckReply {
        ok: true,
        issues: Some(out),
        error: None,
    }
}

fn suggest_impl(req: SuggestRequest) -> SuggestReply {
    let lang = parse_lang(req.lang.as_deref());
    let max = req.max.clamp(1, 10);
    let word = req.word.trim();
    if word.is_empty() {
        return SuggestReply {
            ok: true,
            suggestions: Some(Vec::new()),
            error: None,
        };
    }
    let suggestions = suggest_in(word, max, lang);
    SuggestReply {
        ok: true,
        suggestions: Some(suggestions),
        error: None,
    }
}

fn pack_json<T: Serialize>(value: &T) -> u64 {
    let bytes = serde_json::to_vec(value)
        .unwrap_or_else(|_| br#"{"ok":false,"error":"Serialization failed"}"#.to_vec());
    let len = bytes.len();
    let mut boxed = bytes.into_boxed_slice();
    let ptr = boxed.as_mut_ptr();
    std::mem::forget(boxed);
    ((ptr as u32 as u64) << 32) | (len as u32 as u64)
}

#[unsafe(no_mangle)]
pub extern "C" fn proof_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proof_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    let _ = unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proof_check(req_ptr: *const u8, req_len: usize) -> u64 {
    let slice = if req_ptr.is_null() || req_len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(req_ptr, req_len) }
    };
    let reply = match serde_json::from_slice::<CheckRequest>(slice) {
        Ok(req) => check_impl(req),
        Err(e) => CheckReply {
            ok: false,
            issues: None,
            error: Some(format!("Invalid request: {e}")),
        },
    };
    pack_json(&reply)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proof_suggest(req_ptr: *const u8, req_len: usize) -> u64 {
    let slice = if req_ptr.is_null() || req_len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(req_ptr, req_len) }
    };
    let reply = match serde_json::from_slice::<SuggestRequest>(slice) {
        Ok(req) => suggest_impl(req),
        Err(e) => SuggestReply {
            ok: false,
            suggestions: None,
            error: Some(format!("Invalid request: {e}")),
        },
    };
    pack_json(&reply)
}

#[cfg(test)]
mod tests;
