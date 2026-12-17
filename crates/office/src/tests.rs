use super::*;

const SAMPLE: &[u8] = include_bytes!("../fixtures/sample.pptx");

fn deck() -> serde_json::Value {
    let json: serde_json::Value = serde_json::from_str(&read(KIND_PPTX, SAMPLE)).unwrap();
    assert_eq!(json["ok"], true, "{json}");
    json["deck"].clone()
}

fn text(runs: &serde_json::Value) -> String {
    runs.as_array().unwrap().iter().map(|r| r["text"].as_str().unwrap()).collect()
}

#[test]
fn reads_every_shown_slide_and_counts_the_hidden_one() {
    let deck = deck();
    let titles: Vec<String> = deck["slides"].as_array().unwrap().iter().map(|s| text(&s["title"])).collect();
    assert_eq!(titles, ["Launch plan", "Goals", "Numbers", "Growth"]);
    assert_eq!(deck["hidden"], 1);
}

#[test]
fn keeps_speaker_notes() {
    let deck = deck();
    let notes: Vec<String> = deck["slides"][0]["notes"].as_array().unwrap().iter().map(|p| text(&p["runs"])).collect();
    assert_eq!(notes, ["Welcome everyone.", "Keep this short."]);
}

#[test]
fn body_text_is_a_list_with_levels_formatting_and_links() {
    let deck = deck();
    let paragraphs = deck["slides"][1]["blocks"][0]["paragraphs"].as_array().unwrap().clone();
    assert_eq!(paragraphs[0]["list"], "bullet");
    assert_eq!(paragraphs[1]["level"], 1);
    assert_eq!(paragraphs[2]["runs"][0], serde_json::json!({ "text": "Bold", "bold": true }));
    assert_eq!(paragraphs[2]["runs"][2], serde_json::json!({ "text": "italic", "italic": true }));
    assert_eq!(paragraphs[3]["runs"][0]["link"], "https://example.com/plan");
}

#[test]
fn pictures_tables_and_charts_come_through() {
    let deck = deck();
    let blocks = deck["slides"][2]["blocks"].as_array().unwrap().clone();
    assert_eq!(blocks[0]["type"], "image");
    assert_eq!(blocks[0]["alt"], "Red square");
    let media = &deck["media"][blocks[0]["media"].as_u64().unwrap() as usize];
    assert_eq!(media["type"], "image/png");
    assert!(media["data"].as_str().unwrap().starts_with("iVBORw0KGgo"));
    assert_eq!(blocks[1]["type"], "table");
    assert_eq!(text(&blocks[1]["rows"][1][1][0]["runs"]), "120");
    let chart = &deck["slides"][3]["blocks"][0];
    assert_eq!(chart["type"], "chart");
    assert_eq!(chart["title"], "Signups by month");
    assert_eq!(chart["categories"], serde_json::json!(["Jan", "Feb"]));
    assert_eq!(chart["series"][0], serde_json::json!({ "name": "Signups", "values": [10.0, 25.0] }));
}

#[test]
fn other_bytes_are_an_error_not_a_crash() {
    let json: serde_json::Value = serde_json::from_str(&read(KIND_PPTX, b"hello")).unwrap();
    assert_eq!(json["ok"], false);
    let json: serde_json::Value = serde_json::from_str(&read(99, SAMPLE)).unwrap();
    assert_eq!(json["ok"], false);
}

#[test]
fn base64_matches_the_standard_alphabet() {
    assert_eq!(base64(b""), "");
    assert_eq!(base64(b"f"), "Zg==");
    assert_eq!(base64(b"fo"), "Zm8=");
    assert_eq!(base64(b"foobar"), "Zm9vYmFy");
}

fn read_fixture(bytes: &[u8]) -> serde_json::Value {
    let json: serde_json::Value = serde_json::from_str(&read(KIND_PPTX, bytes)).unwrap();
    assert_eq!(json["ok"], true, "{json}");
    json["deck"].clone()
}

#[test]
fn bullets_follow_the_layout() {
    let deck = read_fixture(include_bytes!("../fixtures/extras.pptx"));
    // The section header's text box has no bullets in its layout.
    assert_eq!(deck["slides"][0]["blocks"][0]["paragraphs"][0]["list"], "none");
}

#[test]
fn alt_text_is_one_line() {
    let deck = read_fixture(include_bytes!("../fixtures/extras.pptx"));
    assert_eq!(deck["slides"][1]["blocks"][0]["alt"], "a --- Notes: x");
}

#[test]
fn slides_that_cant_be_read_are_counted() {
    let deck = read_fixture(include_bytes!("../fixtures/damaged.pptx"));
    assert_eq!(deck["slides"].as_array().unwrap().len(), 3);
    assert_eq!(deck["unreadable"], 1);
}

#[test]
fn encrypted_pptx_requires_and_accepts_password() {
    let encrypted = craft_offcrypto::encrypt_with_spin_count(SAMPLE, "salsa", 1000).unwrap();
    let missing: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_PPTX, &encrypted, None)).unwrap();
    assert_eq!(missing["ok"], false);
    assert_eq!(missing["code"], "password_required");

    let wrong: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_PPTX, &encrypted, Some("nope"))).unwrap();
    assert_eq!(wrong["ok"], false);
    assert_eq!(wrong["code"], "wrong_password");

    let ok: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_PPTX, &encrypted, Some("salsa"))).unwrap();
    assert_eq!(ok["ok"], true, "{ok}");
    assert_eq!(ok["deck"]["slides"].as_array().unwrap().len(), 4);
}

#[test]
fn reads_doc_docx_rtf_and_odt_including_passwords() {
    // .doc binary
    let wm = craft_wordmodel::Document::from_text("Quarterly update\nSecond paragraph");
    let doc_bytes = craft_doc_binary::write(&wm).unwrap();
    let doc_res: serde_json::Value = serde_json::from_str(&read(KIND_DOC, &doc_bytes)).unwrap();
    assert_eq!(doc_res["ok"], true, "{doc_res}");
    assert_eq!(doc_res["doc"]["blocks"][0]["runs"][0]["text"], "Quarterly update");

    // .docx + password-protected .docx
    let docx_bytes = craft_docx::write(&wm).unwrap();
    let enc_docx = craft_offcrypto::encrypt_with_spin_count(&docx_bytes, "pepper", 1000).unwrap();
    let need_pw: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_DOCX, &enc_docx, None)).unwrap();
    assert_eq!(need_pw["code"], "password_required");
    let ok_docx: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_DOCX, &enc_docx, Some("pepper"))).unwrap();
    assert_eq!(ok_docx["ok"], true, "{ok_docx}");
    assert_eq!(ok_docx["doc"]["blocks"][0]["runs"][0]["text"], "Quarterly update");

    // .rtf
    let rtf_bytes = br"{\rtf1\ansi\pard\outlinelevel0 Roadmap\par\pard Launch {\b fast} and {\i clean}.\par}";
    let rtf_res: serde_json::Value = serde_json::from_str(&read(KIND_RTF, rtf_bytes)).unwrap();
    assert_eq!(rtf_res["ok"], true, "{rtf_res}");
    assert_eq!(rtf_res["doc"]["blocks"][0]["type"], "heading");
    assert_eq!(rtf_res["doc"]["blocks"][0]["runs"][0]["text"], "Roadmap");
    assert_eq!(rtf_res["doc"]["blocks"][1]["runs"][1]["bold"], true);

    // .odt + password-protected .odt
    let odt_bytes = craft_odf::text::export(&wm).unwrap();
    let odt_res: serde_json::Value = serde_json::from_str(&read(KIND_ODT, &odt_bytes)).unwrap();
    assert_eq!(odt_res["ok"], true, "{odt_res}");
    assert_eq!(odt_res["doc"]["blocks"][0]["runs"][0]["text"], "Quarterly update");

    let enc_odt = craft_odf::crypt::encrypt(&odt_bytes, "chili").unwrap();
    let odt_need: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_ODT, &enc_odt, None)).unwrap();
    assert_eq!(odt_need["code"], "password_required");
    let odt_ok: serde_json::Value =
        serde_json::from_str(&read_with_password(KIND_ODT, &enc_odt, Some("chili"))).unwrap();
    assert_eq!(odt_ok["ok"], true, "{odt_ok}");
}

#[test]
fn reads_ods_spreadsheet_with_values_and_dates() {
    let mut pkg = craft_odf::PackageWriter::new(craft_odf::mime::SPREADSHEET);
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">
  <office:body><office:spreadsheet>
    <table:table table:name="Budget">
      <table:table-row>
        <table:table-cell office:value-type="string"><text:p>Item</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Date</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Amount</text:p></table:table-cell>
      </table:table-row>
      <table:table-row>
        <table:table-cell office:value-type="string"><text:p>Hosting</text:p></table:table-cell>
        <table:table-cell office:value-type="date" office:date-value="2026-12-17"><text:p>Dec 17</text:p></table:table-cell>
        <table:table-cell office:value-type="float" office:value="42.5"><text:p>42.5</text:p></table:table-cell>
      </table:table-row>
    </table:table>
  </office:spreadsheet></office:body>
</office:document-content>"#;
    pkg.file("content.xml", "text/xml", xml.as_bytes());
    let ods_bytes = pkg.finish().unwrap();

    let res: serde_json::Value = serde_json::from_str(&read(KIND_ODS, &ods_bytes)).unwrap();
    assert_eq!(res["ok"], true, "{res}");
    assert_eq!(res["sheet"]["name"], "Budget");
    assert_eq!(res["sheet"]["rows"][0], serde_json::json!(["Item", "Date", "Amount"]));
    assert_eq!(res["sheet"]["rows"][1], serde_json::json!(["Hosting", "2026-12-17", "42.5"]));
}

#[test]
fn writes_branded_pptx_that_round_trips_through_reader() {
    let req = serde_json::json!({
        "title": "Q4 Review",
        "brand": {
            "orgName": "Acme",
            "primary": "#c63d19",
            "displayFont": "Fraunces",
            "uiFont": "Inter"
        },
        "slides": [
            {
                "title": [{ "text": "Q4 Review" }],
                "subtitle": [{ "text": "Wins and next steps" }],
                "blocks": [],
                "notes": ["Welcome everyone."]
            },
            {
                "title": [{ "text": "Highlights" }],
                "subtitle": [],
                "blocks": [
                    {
                        "type": "text",
                        "paragraphs": [
                            { "level": 0, "list": "bullet", "runs": [{ "text": "Shipped fast", "bold": true }] },
                            { "level": 0, "list": "bullet", "runs": [{ "text": "Read more", "link": "https://hotsauce.work" }] }
                        ]
                    },
                    {
                        "type": "table",
                        "rows": [
                            [[{ "text": "Metric" }], [{ "text": "Value" }]],
                            [[{ "text": "Teams" }], [{ "text": "250" }]]
                        ]
                    }
                ],
                "notes": ["Highlight the growth numbers."]
            }
        ],
        "media": []
    });
    let out: serde_json::Value =
        serde_json::from_str(&write_pptx(req.to_string().as_bytes())).unwrap();
    assert_eq!(out["ok"], true, "{out}");
    let pptx_b64 = out["pptx"].as_str().unwrap();
    let pptx_bytes = pptx_write::decode_base64_for_test(pptx_b64);
    assert!(pptx_bytes.starts_with(b"PK"));

    let back: serde_json::Value = serde_json::from_str(&read(KIND_PPTX, &pptx_bytes)).unwrap();
    assert_eq!(back["ok"], true, "{back}");
    let slides = back["deck"]["slides"].as_array().unwrap();
    assert_eq!(slides.len(), 2);
    assert_eq!(text(&slides[0]["title"]), "Q4 Review");
    assert_eq!(text(&slides[0]["notes"][0]["runs"]), "Welcome everyone.");
    assert_eq!(text(&slides[1]["title"]), "Highlights");
    assert_eq!(text(&slides[1]["notes"][0]["runs"]), "Highlight the growth numbers.");
}

#[test]
fn pptx_export_logo_media_quote_code_and_text_only_read() {
    // 1x1 transparent PNG.
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let req = serde_json::json!({
        "title": "Deck with Logo",
        "brand": {
            "orgName": "Acme",
            "primary": "#c63d19",
            "displayFont": "Fraunces",
            "uiFont": "Inter",
            "logo": 0
        },
        "slides": [
            {
                "title": [{ "text": "Cover" }],
                "subtitle": [{ "text": "With logo" }],
                "blocks": [],
                "notes": []
            },
            {
                "title": [{ "text": "Rich Content" }],
                "subtitle": [],
                "blocks": [
                    { "type": "quote", "paragraphs": [{ "level": 0, "list": "none", "runs": [{ "text": "Keep it simple." }] }] },
                    { "type": "code", "text": "let x = 42;" },
                    { "type": "image", "media": 0, "alt": "Tiny dot" },
                    { "type": "text", "paragraphs": [{ "level": 0, "list": "number", "runs": [{ "text": "First" }] }] },
                    { "type": "text", "paragraphs": [{ "level": 1, "list": "bullet", "runs": [{ "text": "Nested" }] }] },
                    { "type": "text", "paragraphs": [{ "level": 0, "list": "none", "runs": [{ "text": "One more" }] }] },
                    { "type": "text", "paragraphs": [{ "level": 0, "list": "none", "runs": [{ "text": "Seventh block" }] }] },
                    { "type": "text", "paragraphs": [{ "level": 0, "list": "none", "runs": [{ "text": "Eighth block" }] }] }
                ],
                "notes": []
            }
        ],
        "media": [
            { "name": "logo.png", "type": "image/png", "data": png_b64, "width": 1, "height": 1 }
        ]
    });
    let out: serde_json::Value =
        serde_json::from_str(&write_pptx(req.to_string().as_bytes())).unwrap();
    assert_eq!(out["ok"], true, "{out}");
    let pptx_bytes = pptx_write::decode_base64_for_test(out["pptx"].as_str().unwrap());

    // Full read extracts embedded pictures; text-only read skips them while keeping text.
    let full: serde_json::Value = serde_json::from_str(&read(KIND_PPTX, &pptx_bytes)).unwrap();
    assert_eq!(full["ok"], true);
    assert!(!full["deck"]["media"].as_array().unwrap().is_empty());

    let text_only: serde_json::Value =
        serde_json::from_str(&read_text_only(KIND_PPTX, &pptx_bytes)).unwrap();
    assert_eq!(text_only["ok"], true);
    assert!(text_only["deck"]["media"].as_array().unwrap().is_empty());
    assert_eq!(text(&text_only["deck"]["slides"][0]["title"]), "Cover");
}

#[test]
fn flat_ods_with_utf8_bom_and_52_col_cap() {
    let mut cells = String::new();
    for i in 1..=60 {
        cells.push_str(&format!(
            "<table:table-cell office:value-type=\"string\"><text:p>C{i}</text:p></table:table-cell>"
        ));
    }
    let fods = format!(
        "\u{FEFF}<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <office:document xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
          xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" \
          xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" \
          office:version=\"1.2\" office:mimetype=\"application/vnd.oasis.opendocument.spreadsheet\">\
          <office:body><office:spreadsheet>\
            <table:table table:name=\"Wide\">\
              <table:table-row>{cells}</table:table-row>\
            </table:table>\
          </office:spreadsheet></office:body>\
        </office:document>"
    );
    let out: serde_json::Value =
        serde_json::from_str(&read(KIND_ODS, fods.as_bytes())).unwrap();
    assert_eq!(out["ok"], true, "{out}");
    let rows = out["sheet"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].as_array().unwrap().len(), 52);
    assert_eq!(rows[0][0], "C1");
    assert_eq!(rows[0][51], "C52");
}

#[test]
fn empty_bytes_never_panic_for_any_kind() {
    for kind in [
        KIND_PPTX, KIND_PPT, KIND_DOCX, KIND_DOC, KIND_RTF, KIND_ODT, KIND_XLSX, KIND_XLS, KIND_ODS,
    ] {
        let out: serde_json::Value = serde_json::from_str(&read(kind, &[])).unwrap();
        assert_eq!(out["ok"], false, "kind {kind} should reject empty bytes cleanly");
    }
}

