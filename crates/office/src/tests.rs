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
