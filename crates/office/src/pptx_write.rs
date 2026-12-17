//! Builds a branded 16:9 PowerPoint (.pptx) presentation from a Hotsauce slides Doc using
//! `craft-pptx::export`, keeping titles, bullets, formatting, tables, code blocks, images and
//! speaker notes.

use std::sync::Arc;

use craft_drawingml::{
    MediaId, SlideId, Xfrm,
    color::{Rgba, SchemeSlot},
    style::{ColorRef, Fill, Line, PictureFill},
    table::{Cell, Row, Table},
    text::{Action, Align, Anchor, BodyProps, Bullet, Hyperlink, ListStyle, ParaProps, Paragraph, Run, RunKind, RunProps, Spacing, Strike, TextBody},
    theme::{FontScheme, FontSet, Theme},
};
use craft_pptx::{
    Background, Defaults, Geom, Layout, LayoutId, LayoutType, Master, MasterId, PhType, Placeholder,
    Presentation, Shape, ShapeId, ShapeKind, Slide,
};
use kurbo::Size;
use serde::Deserialize;

use crate::base64;

const SLIDE_W: f64 = 960.0;
const SLIDE_H: f64 = 540.0;
const MARGIN_X: f64 = 64.0;
const CONTENT_W: f64 = SLIDE_W - MARGIN_X * 2.0;

#[derive(Deserialize, Debug)]
pub struct ExportRequest {
    pub title: String,
    #[serde(default)]
    pub brand: BrandIn,
    pub slides: Vec<SlideIn>,
    #[serde(default)]
    pub media: Vec<MediaIn>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrandIn {
    #[serde(default)]
    pub org_name: String,
    #[serde(default)]
    pub primary: String,
    #[serde(default)]
    pub display_font: String,
    #[serde(default)]
    pub ui_font: String,
    #[serde(default)]
    pub logo: Option<usize>,
}

#[derive(Deserialize, Debug)]
pub struct MediaIn {
    pub name: String,
    #[serde(rename = "type")]
    pub content_type: String,
    pub data: String,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize, Debug, Default)]
pub struct SlideIn {
    #[serde(default)]
    pub title: Vec<RunIn>,
    #[serde(default)]
    pub subtitle: Vec<RunIn>,
    #[serde(default)]
    pub blocks: Vec<BlockIn>,
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum BlockIn {
    Text {
        paragraphs: Vec<ParaIn>,
    },
    Quote {
        paragraphs: Vec<ParaIn>,
    },
    Code {
        text: String,
    },
    Table {
        rows: Vec<Vec<Vec<RunIn>>>,
    },
    Image {
        media: usize,
        #[serde(default)]
        alt: String,
    },
}

#[derive(Deserialize, Debug)]
pub struct ParaIn {
    #[serde(default)]
    pub level: u8,
    #[serde(default = "default_list")]
    pub list: String,
    #[serde(default)]
    pub runs: Vec<RunIn>,
}

fn default_list() -> String {
    "none".to_string()
}

#[derive(Deserialize, Debug, Default)]
pub struct RunIn {
    pub text: String,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    #[serde(default)]
    pub strike: bool,
    #[serde(default)]
    pub code: bool,
    #[serde(default)]
    pub link: Option<String>,
}

struct HotsauceDefaults {
    primary: Rgba,
    display_font: String,
    ui_font: String,
}

impl HotsauceDefaults {
    fn build_master(&self, after: u32) -> (Master, u32) {
        let mut id = after;
        let mut next = || {
            id += 1;
            id
        };
        let master_id = MasterId(next());
        let title_layout_id = LayoutId(next());
        let content_layout_id = LayoutId(next());

        let mut theme = Theme::default();
        theme.name = "Hotsauce".into();
        theme.colors.set(SchemeSlot::Dk1, Rgba::rgb(0x1E, 0x1B, 0x18));
        theme.colors.set(SchemeSlot::Lt1, Rgba::rgb(0xFF, 0xFC, 0xF7));
        theme.colors.set(SchemeSlot::Dk2, Rgba::rgb(0x5B, 0x54, 0x4C));
        theme.colors.set(SchemeSlot::Lt2, Rgba::rgb(0xF4, 0xF0, 0xEA));
        theme.colors.set(SchemeSlot::Accent1, self.primary);
        theme.colors.set(SchemeSlot::Hlink, self.primary);
        theme.fonts = FontScheme {
            name: "Hotsauce".into(),
            major: FontSet { latin: self.display_font.clone(), ..Default::default() },
            minor: FontSet { latin: self.ui_font.clone(), ..Default::default() },
        };

        let title_layout = Layout {
            id: title_layout_id,
            name: "Title Slide".into(),
            kind: LayoutType::Title,
            show_master_shapes: true,
            ..Default::default()
        };
        let content_layout = Layout {
            id: content_layout_id,
            name: "Title and Content".into(),
            kind: LayoutType::TitleAndContent,
            show_master_shapes: true,
            ..Default::default()
        };

        let master = Master {
            id: master_id,
            name: "Hotsauce".into(),
            theme,
            background: Some(Background::Fill {
                fill: Fill::Solid { color: ColorRef::rgb(Rgba::rgb(0xFF, 0xFC, 0xF7)) },
            }),
            layouts: vec![title_layout, content_layout],
            ..Default::default()
        };
        (master, id)
    }
}

impl Defaults for HotsauceDefaults {
    fn master(&self, _size: Size, after: u32) -> (Master, u32) {
        self.build_master(after)
    }
    fn application(&self) -> &str {
        "Hotsauce"
    }
}

pub fn build_pptx_base64(json_bytes: &[u8]) -> Result<String, String> {
    let req: ExportRequest =
        serde_json::from_slice(json_bytes).map_err(|e| format!("invalid export request: {e}"))?;

    let primary = parse_hex(&req.brand.primary).unwrap_or(Rgba::rgb(0xC6, 0x3D, 0x19));
    let display_font = clean_font(&req.brand.display_font, "Georgia");
    let ui_font = clean_font(&req.brand.ui_font, "Calibri");
    let ink = Rgba::rgb(0x1E, 0x1B, 0x18);
    let ink_soft = Rgba::rgb(0x5B, 0x54, 0x4C);
    let paper = Rgba::rgb(0xFF, 0xFC, 0xF7);
    let code_bg = Rgba::rgb(0xF4, 0xF0, 0xEA);
    let accent_wash = mix_with_white(primary, 0.88);
    let rule_color = Rgba::rgb(0xD9, 0xD1, 0xC7);

    let defaults = HotsauceDefaults {
        primary,
        display_font: display_font.clone(),
        ui_font: ui_font.clone(),
    };

    let mut pres = Presentation {
        slide_size: Size::new(SLIDE_W, SLIDE_H),
        ..Default::default()
    };
    pres.props.title = req.title.clone();
    if !req.brand.org_name.is_empty() {
        pres.props.company = req.brand.org_name.clone();
    }

    let (master, last_id) = defaults.build_master(1);
    let title_layout_id = master.layouts[0].id;
    let content_layout_id = master.layouts[1].id;
    pres.masters.push(Arc::new(master));
    pres.next_id = last_id;

    // Register media items so image blocks can reference them by MediaId.
    let mut media_ids: Vec<Option<(MediaId, f64, f64)>> = Vec::with_capacity(req.media.len());
    for item in &req.media {
        let decoded = decode_base64(&item.data);
        if decoded.is_empty() {
            media_ids.push(None);
            continue;
        }
        let id = pres.add_media(&item.name, &item.content_type, decoded);
        media_ids.push(id.map(|mid| (mid, item.width.max(1.0), item.height.max(1.0))));
    }

    let slides_in: Vec<SlideIn> = if req.slides.is_empty() {
        vec![SlideIn {
            title: vec![RunIn { text: req.title.clone(), ..Default::default() }],
            ..Default::default()
        }]
    } else {
        req.slides
    };

    for (slide_idx, slide_in) in slides_in.iter().enumerate() {
        let is_cover = slide_idx == 0 && slide_in.blocks.is_empty();
        let slide_id = SlideId(pres.alloc_id().ok_or("too many ids")?);
        let mut shapes: Vec<Shape> = Vec::new();

        // Subtle brand accent bar at the top edge of every slide.
        shapes.push(Shape {
            id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
            name: "Accent bar".into(),
            xfrm: Some(Xfrm { x: 0.0, y: 0.0, w: SLIDE_W, h: 6.0, ..Default::default() }),
            kind: ShapeKind::Shape,
            geom: Geom::preset("rect"),
            fill: Some(Fill::Solid { color: ColorRef::rgb(primary) }),
            line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
            ..Default::default()
        });

        // Render the organisation logo at the top-left of the first slide when supplied.
        let mut first_slide_logo_bottom = 0.0_f64;
        if slide_idx == 0 {
            if let Some(logo_idx) = req.brand.logo {
                if let Some(Some((mid, img_w, img_h))) = media_ids.get(logo_idx) {
                    let max_w = 180.0_f64;
                    let max_h = 44.0_f64;
                    let scale = (max_w / img_w).min(max_h / img_h).min(0.75);
                    let draw_w = (img_w * scale).max(16.0);
                    let draw_h = (img_h * scale).max(16.0);
                    shapes.push(Shape {
                        id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                        name: "Logo".into(),
                        descr: if req.brand.org_name.is_empty() {
                            "Logo".into()
                        } else {
                            req.brand.org_name.clone()
                        },
                        xfrm: Some(Xfrm {
                            x: MARGIN_X,
                            y: 28.0,
                            w: draw_w,
                            h: draw_h,
                            ..Default::default()
                        }),
                        kind: ShapeKind::Picture {
                            fill: PictureFill { media: *mid, ..Default::default() },
                        },
                        ..Default::default()
                    });
                    first_slide_logo_bottom = 28.0 + draw_h + 12.0;
                }
            }
        }

        if is_cover {
            if !slide_in.title.is_empty() {
                let mut para = make_para(&slide_in.title, &display_font, 44.0, true, ink, primary);
                para.props.align = Some(Align::Left);
                shapes.push(Shape {
                    id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                    name: "Title".into(),
                    xfrm: Some(Xfrm {
                        x: MARGIN_X,
                        y: 170.0,
                        w: CONTENT_W,
                        h: 120.0,
                        ..Default::default()
                    }),
                    kind: ShapeKind::Shape,
                    ph: Some(Placeholder { kind: PhType::CtrTitle, idx: 0, ..Default::default() }),
                    fill: Some(Fill::None),
                    line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                    text: Some(TextBody {
                        body: BodyProps { anchor: Some(Anchor::Bottom), ..Default::default() },
                        list_style: ListStyle::default(),
                        paragraphs: vec![para],
                    }),
                    ..Default::default()
                });
            }
            if !slide_in.subtitle.is_empty() {
                let para = make_para(&slide_in.subtitle, &ui_font, 22.0, false, ink_soft, primary);
                shapes.push(Shape {
                    id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                    name: "Subtitle".into(),
                    xfrm: Some(Xfrm {
                        x: MARGIN_X,
                        y: 304.0,
                        w: CONTENT_W,
                        h: 80.0,
                        ..Default::default()
                    }),
                    kind: ShapeKind::Shape,
                    ph: Some(Placeholder { kind: PhType::SubTitle, idx: 1, ..Default::default() }),
                    fill: Some(Fill::None),
                    line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                    text: Some(TextBody {
                        body: BodyProps::default(),
                        list_style: ListStyle::default(),
                        paragraphs: vec![para],
                    }),
                    ..Default::default()
                });
            }
        } else {
            let mut cursor_y = first_slide_logo_bottom.max(42.0);

            if !slide_in.title.is_empty() {
                let title_size = if slide_idx == 0 { 36.0 } else { 30.0 };
                let title_h = 56.0;
                let para = make_para(&slide_in.title, &display_font, title_size, true, ink, primary);
                shapes.push(Shape {
                    id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                    name: "Title".into(),
                    xfrm: Some(Xfrm {
                        x: MARGIN_X,
                        y: cursor_y,
                        w: CONTENT_W,
                        h: title_h,
                        ..Default::default()
                    }),
                    kind: ShapeKind::Shape,
                    ph: Some(Placeholder { kind: PhType::Title, idx: 0, ..Default::default() }),
                    fill: Some(Fill::None),
                    line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                    text: Some(TextBody {
                        body: BodyProps::default(),
                        list_style: ListStyle::default(),
                        paragraphs: vec![para],
                    }),
                    ..Default::default()
                });
                cursor_y += title_h + 10.0;
            }

            if !slide_in.subtitle.is_empty() {
                let para = make_para(&slide_in.subtitle, &ui_font, 18.0, false, ink_soft, primary);
                shapes.push(Shape {
                    id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                    name: "Subtitle".into(),
                    xfrm: Some(Xfrm {
                        x: MARGIN_X,
                        y: cursor_y,
                        w: CONTENT_W,
                        h: 34.0,
                        ..Default::default()
                    }),
                    kind: ShapeKind::Shape,
                    text_box: true,
                    fill: Some(Fill::None),
                    line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                    text: Some(TextBody {
                        body: BodyProps::default(),
                        list_style: ListStyle::default(),
                        paragraphs: vec![para],
                    }),
                    ..Default::default()
                });
                cursor_y += 40.0;
            }

            let available_h = (SLIDE_H - 36.0 - cursor_y).max(120.0);
            let block_count = slide_in.blocks.len().max(1);
            let gap_count = block_count.saturating_sub(1) as f64;
            let gap = if gap_count > 0.0 {
                14.0_f64.min((available_h * 0.25) / gap_count)
            } else {
                0.0
            };
            let usable_h = (available_h - gap * gap_count).max(40.0);
            let weights: Vec<f64> = slide_in.blocks.iter().map(block_weight).collect();
            let weight_sum: f64 = weights.iter().sum::<f64>().max(1.0);
            let raw_heights: Vec<f64> = weights
                .iter()
                .map(|w| (usable_h * (*w / weight_sum)).max(24.0))
                .collect();
            let raw_sum: f64 = raw_heights.iter().sum::<f64>().max(1.0);
            let height_scale = if raw_sum > usable_h { usable_h / raw_sum } else { 1.0 };

            for (bi, block) in slide_in.blocks.iter().enumerate() {
                let block_h = raw_heights[bi] * height_scale;
                match block {
                    BlockIn::Text { paragraphs } => {
                        let paras: Vec<Paragraph> = paragraphs
                            .iter()
                            .map(|p| make_body_para(p, &ui_font, 18.0, ink, primary))
                            .collect();
                        if !paras.is_empty() {
                            shapes.push(Shape {
                                id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                                name: format!("Content {}", bi + 1),
                                xfrm: Some(Xfrm {
                                    x: MARGIN_X,
                                    y: cursor_y,
                                    w: CONTENT_W,
                                    h: block_h,
                                    ..Default::default()
                                }),
                                kind: ShapeKind::Shape,
                                ph: if bi == 0 {
                                    Some(Placeholder {
                                        kind: PhType::Body,
                                        idx: 1,
                                        ..Default::default()
                                    })
                                } else {
                                    None
                                },
                                text_box: bi > 0,
                                fill: Some(Fill::None),
                                line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                                text: Some(TextBody {
                                    body: BodyProps::default(),
                                    list_style: ListStyle::default(),
                                    paragraphs: paras,
                                }),
                                ..Default::default()
                            });
                        }
                    }
                    BlockIn::Quote { paragraphs } => {
                        // Left accent stripe + italic quote text.
                        shapes.push(Shape {
                            id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                            name: format!("Quote rule {}", bi + 1),
                            xfrm: Some(Xfrm {
                                x: MARGIN_X,
                                y: cursor_y + 4.0,
                                w: 4.0,
                                h: (block_h - 8.0).max(16.0),
                                ..Default::default()
                            }),
                            kind: ShapeKind::Shape,
                            geom: Geom::preset("rect"),
                            fill: Some(Fill::Solid { color: ColorRef::rgb(primary) }),
                            line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                            ..Default::default()
                        });
                        let paras: Vec<Paragraph> = paragraphs
                            .iter()
                            .map(|p| make_quote_para(p, &display_font, 18.0, ink_soft, primary))
                            .collect();
                        shapes.push(Shape {
                            id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                            name: format!("Quote {}", bi + 1),
                            xfrm: Some(Xfrm {
                                x: MARGIN_X + 18.0,
                                y: cursor_y,
                                w: CONTENT_W - 18.0,
                                h: block_h,
                                ..Default::default()
                            }),
                            kind: ShapeKind::Shape,
                            text_box: true,
                            fill: Some(Fill::None),
                            line: Some(Line { fill: Some(Fill::None), ..Default::default() }),
                            text: Some(TextBody {
                                body: BodyProps::default(),
                                list_style: ListStyle::default(),
                                paragraphs: paras,
                            }),
                            ..Default::default()
                        });
                    }
                    BlockIn::Code { text } => {
                        let paras: Vec<Paragraph> = text
                            .lines()
                            .map(|line| Paragraph {
                                level: 0,
                                props: ParaProps::default(),
                                runs: vec![Run {
                                    text: line.to_string(),
                                    props: RunProps {
                                        font: Some("Courier New".into()),
                                        size: Some(13.0),
                                        fill: Some(Fill::Solid { color: ColorRef::rgb(ink) }),
                                        ..Default::default()
                                    },
                                    kind: RunKind::Text,
                                }],
                                ..Default::default()
                            })
                            .collect();
                        shapes.push(Shape {
                            id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                            name: format!("Code {}", bi + 1),
                            xfrm: Some(Xfrm {
                                x: MARGIN_X,
                                y: cursor_y,
                                w: CONTENT_W,
                                h: block_h,
                                ..Default::default()
                            }),
                            kind: ShapeKind::Shape,
                            geom: Geom::preset("roundRect"),
                            fill: Some(Fill::Solid { color: ColorRef::rgb(code_bg) }),
                            line: Some(Line {
                                fill: Some(Fill::Solid { color: ColorRef::rgb(rule_color) }),
                                width: Some(0.75),
                                ..Default::default()
                            }),
                            text: Some(TextBody {
                                body: BodyProps::default(),
                                list_style: ListStyle::default(),
                                paragraphs: paras,
                            }),
                            ..Default::default()
                        });
                    }
                    BlockIn::Table { rows } => {
                        if let Some(table) = build_table(
                            rows,
                            CONTENT_W,
                            block_h,
                            &ui_font,
                            ink,
                            primary,
                            accent_wash,
                            rule_color,
                        ) {
                            shapes.push(Shape {
                                id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                                name: format!("Table {}", bi + 1),
                                xfrm: Some(Xfrm {
                                    x: MARGIN_X,
                                    y: cursor_y,
                                    w: CONTENT_W,
                                    h: table.height().min(block_h),
                                    ..Default::default()
                                }),
                                kind: ShapeKind::Table(table),
                                ..Default::default()
                            });
                        }
                    }
                    BlockIn::Image { media, alt } => {
                        if let Some(Some((mid, img_w, img_h))) = media_ids.get(*media) {
                            // Never upscale small icons past native size (96px/in -> 72pt/in = 0.75).
                            let scale = (CONTENT_W / img_w).min(block_h / img_h).min(0.75);
                            let draw_w = (img_w * scale).max(16.0);
                            let draw_h = (img_h * scale).max(16.0);
                            let draw_x = MARGIN_X + (CONTENT_W - draw_w) / 2.0;
                            let draw_y = cursor_y + (block_h - draw_h) / 2.0;
                            shapes.push(Shape {
                                id: ShapeId(pres.alloc_id().ok_or("too many ids")?),
                                name: if alt.is_empty() {
                                    format!("Picture {}", bi + 1)
                                } else {
                                    alt.clone()
                                },
                                descr: alt.clone(),
                                xfrm: Some(Xfrm {
                                    x: draw_x,
                                    y: draw_y,
                                    w: draw_w,
                                    h: draw_h,
                                    ..Default::default()
                                }),
                                kind: ShapeKind::Picture {
                                    fill: PictureFill { media: *mid, ..Default::default() },
                                },
                                ..Default::default()
                            });
                        }
                    }
                }
                cursor_y += block_h + gap;
            }
        }

        // Speaker notes.
        let note_paras: Vec<Paragraph> = slide_in
            .notes
            .iter()
            .filter(|line| !line.trim().is_empty())
            .map(|line| Paragraph {
                level: 0,
                props: ParaProps::default(),
                runs: vec![Run {
                    text: line.clone(),
                    props: RunProps { size: Some(12.0), ..Default::default() },
                    kind: RunKind::Text,
                }],
                ..Default::default()
            })
            .collect();
        let has_notes = !note_paras.is_empty();

        pres.slides.push(Arc::new(Slide {
            id: slide_id,
            layout: if is_cover { title_layout_id } else { content_layout_id },
            shapes,
            background: Some(Background::Fill {
                fill: Fill::Solid { color: ColorRef::rgb(paper) },
            }),
            notes: TextBody {
                body: BodyProps::default(),
                list_style: ListStyle::default(),
                paragraphs: note_paras,
            },
            has_notes_slide: has_notes,
            ..Default::default()
        }));
    }

    let bytes = craft_pptx::export(&pres, &defaults).map_err(|e| e.to_string())?;
    Ok(base64(&bytes))
}

fn block_weight(block: &BlockIn) -> f64 {
    match block {
        BlockIn::Text { paragraphs } => (paragraphs.len() as f64).clamp(1.0, 6.0),
        BlockIn::Quote { paragraphs } => (paragraphs.len() as f64).clamp(1.0, 3.0),
        BlockIn::Code { text } => (text.lines().count() as f64 * 0.6).clamp(1.5, 4.5),
        BlockIn::Table { rows } => (rows.len() as f64 * 0.9).clamp(2.0, 6.0),
        BlockIn::Image { .. } => 4.0,
    }
}

fn make_para(
    runs: &[RunIn],
    font: &str,
    size: f64,
    default_bold: bool,
    color: Rgba,
    link_color: Rgba,
) -> Paragraph {
    Paragraph {
        level: 0,
        props: ParaProps {
            bullet: Some(Bullet::None),
            space_after: Some(Spacing::Pts(6.0)),
            ..Default::default()
        },
        runs: runs
            .iter()
            .map(|r| make_run(r, font, size, default_bold, false, color, link_color))
            .collect(),
        ..Default::default()
    }
}

fn make_body_para(
    para: &ParaIn,
    font: &str,
    size: f64,
    color: Rgba,
    link_color: Rgba,
) -> Paragraph {
    let level = para.level.min(5);
    let (bullet, margin_left, indent) = match para.list.as_str() {
        "bullet" => (
            Some(Bullet::Char { char: "•".into() }),
            Some(22.0 + f64::from(level) * 20.0),
            Some(-16.0),
        ),
        "number" => (
            Some(Bullet::AutoNum { scheme: "arabicPeriod".into(), start_at: 1 }),
            Some(24.0 + f64::from(level) * 20.0),
            Some(-18.0),
        ),
        _ => (Some(Bullet::None), None, None),
    };
    Paragraph {
        level,
        props: ParaProps {
            bullet,
            margin_left,
            indent,
            space_after: Some(Spacing::Pts(8.0)),
            ..Default::default()
        },
        runs: para
            .runs
            .iter()
            .map(|r| make_run(r, font, size, false, false, color, link_color))
            .collect(),
        ..Default::default()
    }
}

fn make_quote_para(
    para: &ParaIn,
    font: &str,
    size: f64,
    color: Rgba,
    link_color: Rgba,
) -> Paragraph {
    Paragraph {
        level: 0,
        props: ParaProps {
            bullet: Some(Bullet::None),
            space_after: Some(Spacing::Pts(6.0)),
            ..Default::default()
        },
        runs: para
            .runs
            .iter()
            .map(|r| make_run(r, font, size, false, true, color, link_color))
            .collect(),
        ..Default::default()
    }
}

fn make_run(
    run: &RunIn,
    font: &str,
    size: f64,
    default_bold: bool,
    default_italic: bool,
    color: Rgba,
    link_color: Rgba,
) -> Run {
    let link = run.link.as_deref().filter(|u| !u.trim().is_empty()).map(|url| Hyperlink {
        action: Action::Url { url: url.to_string() },
        tooltip: String::new(),
        highlight_click: false,
        sound: None,
        stop_sound: false,
        zoom_return: None,
    });
    let run_color = if link.is_some() { link_color } else { color };
    Run {
        text: run.text.clone(),
        props: RunProps {
            font: Some(if run.code { "Courier New".into() } else { font.to_string() }),
            size: Some(if run.code { (size - 2.0).max(11.0) } else { size }),
            bold: Some(default_bold || run.bold),
            italic: Some(default_italic || run.italic),
            strike: if run.strike { Some(Strike::Single) } else { None },
            underline: if link.is_some() { Some("sng".into()) } else { None },
            fill: Some(Fill::Solid { color: ColorRef::rgb(run_color) }),
            link,
            ..Default::default()
        },
        kind: RunKind::Text,
    }
}

#[allow(clippy::too_many_arguments)]
fn build_table(
    rows_in: &[Vec<Vec<RunIn>>],
    width: f64,
    max_height: f64,
    font: &str,
    ink: Rgba,
    primary: Rgba,
    header_fill: Rgba,
    border_color: Rgba,
) -> Option<Table> {
    let n_cols = rows_in.iter().map(Vec::len).max().unwrap_or(0);
    if rows_in.is_empty() || n_cols == 0 {
        return None;
    }
    let col_w = width / n_cols as f64;
    let row_h = (max_height / rows_in.len() as f64).clamp(24.0, 40.0);
    let border = Line {
        fill: Some(Fill::Solid { color: ColorRef::rgb(border_color) }),
        width: Some(0.75),
        ..Default::default()
    };

    let mut rows = Vec::with_capacity(rows_in.len());
    for (ri, r) in rows_in.iter().enumerate() {
        let is_header = ri == 0;
        let mut cells = Vec::with_capacity(n_cols);
        for ci in 0..n_cols {
            let runs = r.get(ci).map(Vec::as_slice).unwrap_or(&[]);
            let para = make_para(runs, font, 14.0, is_header, ink, primary);
            cells.push(Cell {
                text: TextBody {
                    body: BodyProps::default(),
                    list_style: ListStyle::default(),
                    paragraphs: vec![para],
                },
                fill: if is_header {
                    Some(Fill::Solid { color: ColorRef::rgb(header_fill) })
                } else {
                    None
                },
                borders: [
                    Some(border.clone()),
                    Some(border.clone()),
                    Some(border.clone()),
                    Some(border.clone()),
                ],
                anchor: Some(Anchor::Middle),
                grid_span: 1,
                row_span: 1,
                ..Default::default()
            });
        }
        rows.push(Row { height: row_h, cells });
    }

    Some(Table {
        cols: vec![col_w; n_cols],
        rows,
        first_row: true,
        band_row: false,
        ..Default::default()
    })
}

fn clean_font(name: &str, fallback: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

fn parse_hex(hex: &str) -> Option<Rgba> {
    let s = hex.trim().strip_prefix('#')?;
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some(Rgba::rgb(r, g, b))
}

fn mix_with_white(c: Rgba, amount: f64) -> Rgba {
    let mix = |v: u8| -> u8 { ((f64::from(v)) + (255.0 - f64::from(v)) * amount).round() as u8 };
    Rgba::rgb(mix(c.r), mix(c.g), mix(c.b))
}

#[cfg(test)]
pub(crate) fn decode_base64_for_test(input: &str) -> Vec<u8> {
    decode_base64(input)
}

fn decode_base64(input: &str) -> Vec<u8> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf = [0u8; 4];
    let mut n = 0usize;
    for b in input.bytes() {
        if b == b'=' {
            break;
        }
        if let Some(v) = val(b) {
            buf[n] = v;
            n += 1;
            if n == 4 {
                out.push((buf[0] << 2) | (buf[1] >> 4));
                out.push((buf[1] << 4) | (buf[2] >> 2));
                out.push((buf[2] << 6) | buf[3]);
                n = 0;
            }
        }
    }
    if n == 2 {
        out.push((buf[0] << 2) | (buf[1] >> 4));
    } else if n == 3 {
        out.push((buf[0] << 2) | (buf[1] >> 4));
        out.push((buf[1] << 4) | (buf[2] >> 2));
    }
    out
}
