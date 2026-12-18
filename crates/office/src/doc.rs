//! Reads word-processing documents (.docx, .doc, .rtf, .odt, .fodt) into a neutral JSON model
//! the web app turns into Markdown Docs, with embedded images extracted as base64 media.

use craft_flow::{FBlock, Flow, Inline, Kind, Para, from_doc};
use serde::Serialize;

use crate::{MediaOut, OfficeError, base64, is_picture, one_line};

#[derive(Serialize, Debug, Default)]
pub struct DocOut {
    pub title: String,
    pub blocks: Vec<DocBlock>,
    pub media: Vec<MediaOut>,
}

#[derive(Serialize, Debug)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DocBlock {
    Heading {
        level: u8,
        runs: Vec<DocRun>,
    },
    Para {
        level: u8,
        list: &'static str,
        runs: Vec<DocRun>,
    },
    Quote {
        runs: Vec<DocRun>,
    },
    Code {
        text: String,
    },
    Rule,
    Table {
        rows: Vec<Vec<Vec<DocRun>>>,
    },
    Image {
        media: usize,
        alt: String,
    },
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct DocRun {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub code: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

pub fn read_docx(
    bytes: &[u8],
    password: Option<&str>,
    include_media: bool,
) -> Result<DocOut, OfficeError> {
    let doc = craft_docx::read_with_password(bytes, password).map_err(|e| match e {
        craft_docx::DocxError::PasswordRequired => {
            OfficeError::password_required("this document is protected with a password")
        }
        craft_docx::DocxError::WrongPassword => {
            OfficeError::wrong_password("the password is incorrect")
        }
        other => OfficeError::other(other.to_string()),
    })?;
    let flow = from_doc(&doc);
    Ok(flow_to_out(&flow, include_media))
}

pub fn read_doc_binary(
    bytes: &[u8],
    password: Option<&str>,
    include_media: bool,
) -> Result<DocOut, OfficeError> {
    let doc = craft_doc_binary::read_with_password(bytes, password).map_err(|e| match e {
        craft_doc_binary::DocbinError::PasswordRequired => {
            OfficeError::password_required("this document is protected with a password")
        }
        craft_doc_binary::DocbinError::WrongPassword => {
            OfficeError::wrong_password("the password is incorrect")
        }
        other => OfficeError::other(other.to_string()),
    })?;
    let flow = from_doc(&doc);
    Ok(flow_to_out(&flow, include_media))
}

pub fn read_odt(
    bytes: &[u8],
    password: Option<&str>,
    include_media: bool,
) -> Result<DocOut, OfficeError> {
    let without_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let trimmed = without_bom
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map_or(without_bom, |i| &without_bom[i..]);
    let owned;
    let package = if trimmed.starts_with(b"<") {
        owned = craft_odf::flat::to_package(
            without_bom,
            craft_odf::mime::TEXT,
            &craft_odf::Limits::DEFAULT,
        )
        .map_err(|e| OfficeError::other(format!("this isn’t a readable OpenDocument file ({e})")))?;
        owned.as_slice()
    } else if craft_odf::crypt::is_encrypted(bytes) {
        let Some(pw) = password.filter(|p| !p.is_empty()) else {
            return Err(OfficeError::password_required("this document is protected with a password"));
        };
        owned = craft_odf::crypt::decrypt(bytes, pw).map_err(|e| match e {
            craft_odf::crypt::CryptError::WrongPassword => {
                OfficeError::wrong_password("the password is incorrect")
            }
            craft_odf::crypt::CryptError::Unsupported(why) => OfficeError::other(why),
        })?;
        owned.as_slice()
    } else {
        bytes
    };
    let flow = craft_odf::text::parse(package).map_err(OfficeError::other)?;
    Ok(flow_to_out(&flow, include_media))
}

fn clean_rtf_text(text: &str, in_table: bool) -> String {
    let line_sep = if in_table { " " } else { "\n" };
    text.replace(craft_rtf::LINE_BREAK, line_sep)
        .replace([craft_rtf::PAGE_BREAK, craft_rtf::COLUMN_BREAK], "")
}

pub fn read_rtf(bytes: &[u8]) -> Result<DocOut, OfficeError> {
    if !craft_rtf::is_rtf(bytes) {
        return Err(OfficeError::other("this isn’t an RTF file"));
    }
    let doc = craft_rtf::read(bytes).map_err(|e| OfficeError::other(e.to_string()))?;
    let mut out = DocOut::default();
    for block in &doc.blocks {
        match block {
            craft_rtf::Block::Para(p) => {
                let runs: Vec<DocRun> = p
                    .runs
                    .iter()
                    .filter_map(|r| {
                        let cleaned = clean_rtf_text(&r.text, false);
                        if cleaned.is_empty() {
                            return None;
                        }
                        Some(DocRun {
                            text: cleaned,
                            bold: r.fmt.bold,
                            italic: r.fmt.italic,
                            strike: r.fmt.strike,
                            code: false,
                            link: None,
                        })
                    })
                    .collect();
                if runs.iter().all(|r| r.text.trim().is_empty()) {
                    continue;
                }
                if let Some(level) = p.outline_level {
                    out.blocks.push(DocBlock::Heading {
                        level: level.saturating_add(1).clamp(1, 6),
                        runs,
                    });
                } else {
                    out.blocks.push(DocBlock::Para { level: 0, list: "none", runs });
                }
            }
            craft_rtf::Block::Table(t) => {
                let rows: Vec<Vec<Vec<DocRun>>> = t
                    .rows
                    .iter()
                    .map(|row| {
                        row.iter()
                            .map(|cell| {
                                let mut runs = Vec::new();
                                for (pi, p) in cell.paras.iter().enumerate() {
                                    if pi > 0 && !runs.is_empty() {
                                        runs.push(DocRun { text: " ".into(), ..Default::default() });
                                    }
                                    for r in &p.runs {
                                        let cleaned = clean_rtf_text(&r.text, true);
                                        if !cleaned.is_empty() {
                                            runs.push(DocRun {
                                                text: cleaned,
                                                bold: r.fmt.bold,
                                                italic: r.fmt.italic,
                                                strike: r.fmt.strike,
                                                code: false,
                                                link: None,
                                            });
                                        }
                                    }
                                }
                                runs
                            })
                            .collect()
                    })
                    .collect();
                if !rows.is_empty() {
                    out.blocks.push(DocBlock::Table { rows });
                }
            }
        }
    }
    Ok(out)
}

fn flow_to_out(flow: &Flow, include_media: bool) -> DocOut {
    let mut out = DocOut { title: one_line(&flow.meta.title), ..Default::default() };
    let mut code_lines: Vec<String> = Vec::new();

    let flush_code = |code_lines: &mut Vec<String>, blocks: &mut Vec<DocBlock>| {
        if !code_lines.is_empty() {
            let text = code_lines.join("\n");
            code_lines.clear();
            if !text.trim().is_empty() {
                blocks.push(DocBlock::Code { text });
            }
        }
    };

    for block in &flow.blocks {
        match block {
            FBlock::Para(p) => {
                if p.kind == Kind::Code {
                    code_lines.push(p.text());
                    continue;
                }
                flush_code(&mut code_lines, &mut out.blocks);
                if p.kind == Kind::Rule {
                    out.blocks.push(DocBlock::Rule);
                    continue;
                }
                push_flow_para(p, &mut out, include_media);
            }
            FBlock::Table(t) => {
                flush_code(&mut code_lines, &mut out.blocks);
                let mut rows = Vec::new();
                let mut padding_left = craft_flow::MAX_TABLE_CELLS;
                for row in &t.rows {
                    let mut cells = Vec::new();
                    for cell in row {
                        let mut runs = Vec::new();
                        if !cell.covered {
                            for (bi, cb) in cell.blocks.iter().enumerate() {
                                if bi > 0 && !runs.is_empty() {
                                    runs.push(DocRun { text: " ".into(), ..Default::default() });
                                }
                                if let FBlock::Para(cp) = cb {
                                    collect_inlines(&cp.inlines, &mut runs, None, &mut out.media);
                                }
                            }
                        }
                        cells.push(runs);
                        // Flow represents horizontal merges by colspan, vertical ones by covered
                        // cells. Match its grid width clamp and bound expansion for hostile spans.
                        let extra = (cell.colspan.clamp(1, 63) as usize - 1).min(padding_left);
                        cells.resize_with(cells.len() + extra, Vec::new);
                        padding_left -= extra;
                    }
                    if !cells.is_empty() {
                        rows.push(cells);
                    }
                }
                if !rows.is_empty() {
                    out.blocks.push(DocBlock::Table { rows });
                }
            }
        }
    }
    flush_code(&mut code_lines, &mut out.blocks);
    out
}

fn push_flow_para(p: &Para, out: &mut DocOut, include_media: bool) {
    let mut runs = Vec::new();
    let mut images = Vec::new();
    collect_inlines(
        &p.inlines,
        &mut runs,
        if include_media { Some(&mut images) } else { None },
        &mut out.media,
    );

    let has_text = runs.iter().any(|r| !r.text.trim().is_empty());
    if has_text {
        match p.kind {
            Kind::Title => out.blocks.push(DocBlock::Heading { level: 1, runs }),
            Kind::Heading(n) => {
                out.blocks.push(DocBlock::Heading { level: n.clamp(1, 6), runs });
            }
            Kind::Quote => out.blocks.push(DocBlock::Quote { runs }),
            _ => {
                let (level, list) = match p.list {
                    Some(info) => (info.level.min(8), if info.ordered { "number" } else { "bullet" }),
                    None => (0, "none"),
                };
                out.blocks.push(DocBlock::Para { level, list, runs });
            }
        }
    }
    for (media, alt) in images {
        out.blocks.push(DocBlock::Image { media, alt });
    }
}

fn collect_inlines(
    inlines: &[Inline],
    runs: &mut Vec<DocRun>,
    mut images: Option<&mut Vec<(usize, String)>>,
    media: &mut Vec<MediaOut>,
) {
    for inline in inlines {
        match inline {
            Inline::Text(text, fmt) => {
                if text.is_empty() {
                    continue;
                }
                let link = fmt
                    .link
                    .as_deref()
                    .filter(|u| !u.trim().is_empty())
                    .map(str::to_string);
                runs.push(DocRun {
                    text: text.clone(),
                    bold: fmt.bold,
                    italic: fmt.italic,
                    strike: fmt.strike,
                    code: fmt.code,
                    link,
                });
            }
            Inline::Image(img) => {
                if let Some(imgs) = images.as_deref_mut() {
                    let mime = craft_flow::mime_of(&img.ext);
                    if !img.data.is_empty() && is_picture(mime) {
                        let idx = media.len();
                        let ext = if img.ext.is_empty() { "png" } else { img.ext.as_str() };
                        media.push(MediaOut {
                            name: format!("image-{}.{ext}", idx + 1),
                            content_type: mime.to_string(),
                            data: base64(&img.data),
                        });
                        imgs.push((idx, one_line(&img.alt)));
                    }
                }
            }
            Inline::Equation { linear, .. } if !linear.trim().is_empty() => {
                runs.push(DocRun { text: linear.clone(), code: true, ..Default::default() });
            }
            Inline::Control { text, fmt, .. } if !text.is_empty() => {
                runs.push(DocRun {
                    text: text.clone(),
                    bold: fmt.bold,
                    italic: fmt.italic,
                    strike: fmt.strike,
                    code: fmt.code,
                    link: None,
                });
            }
            _ => {}
        }
    }
}

#[test]
fn keeps_the_cost_column_after_a_merged_odt_cell() {
    let xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">
  <office:body><office:text>
    <table:table table:name="Budget">
    <table:table-column table:number-columns-repeated="3"/>
      <table:table-row>
        <table:table-cell office:value-type="string"><text:p>Vendor</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Item</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Cost</text:p></table:table-cell>
      </table:table-row>
      <table:table-row>
        <table:table-cell table:number-columns-spanned="2" office:value-type="string"><text:p>Monthly fee</text:p></table:table-cell>
        <table:covered-table-cell/>
        <table:table-cell office:value-type="string"><text:p>500</text:p></table:table-cell>
      </table:table-row>
    </table:table>
  </office:text></office:body>
</office:document>"#;
    let doc = read_odt(xml, None, false).expect("read flat OpenDocument");
    let DocBlock::Table { rows } = &doc.blocks[0] else {
        panic!("expected a table");
    };
    assert_eq!(rows[1].len(), 3);
    assert!(rows[1][1].is_empty());
    assert_eq!(rows[1][2][0].text, "500");
}
