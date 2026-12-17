use super::*;

#[test]
fn detects_spelling_and_suggests_fixes() {
    let reply = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: true,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "This documnt has a typo.".into(),
            offset: 10,
            list_item: false,
            masked_ranges: vec![],
        }],
    });
    assert!(reply.ok);
    let issues = reply.issues.expect("issues");
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].kind, "spelling");
    assert_eq!(issues[0].word, "documnt");
    assert_eq!(issues[0].start, 15);
    assert_eq!(issues[0].end, 22);

    let sug = suggest_impl(SuggestRequest {
        word: "documnt".into(),
        lang: Some("en-US".into()),
        max: 5,
    });
    assert!(sug.ok);
    let list = sug.suggestions.expect("suggestions");
    assert!(
        list.iter().any(|w| w == "document"),
        "expected 'document' in suggestions: {list:?}"
    );
}

#[test]
fn respects_english_dialects_us_vs_gb() {
    let us = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: false,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "The colour is nice.".into(),
            offset: 0,
            list_item: false,
            masked_ranges: vec![],
        }],
    });
    assert!(
        us.issues.as_ref().unwrap().iter().any(|i| i.word == "colour"),
        "en-US should flag 'colour'"
    );

    let gb = check_impl(CheckRequest {
        lang: Some("en-GB".into()),
        grammar: false,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "The colour is nice.".into(),
            offset: 0,
            list_item: false,
            masked_ranges: vec![],
        }],
    });
    assert!(
        gb.issues.as_ref().unwrap().is_empty(),
        "en-GB should accept 'colour', got {:?}",
        gb.issues.unwrap().iter().map(|i| &i.word).collect::<Vec<_>>()
    );
}

#[test]
fn detects_grammar_issues_and_respects_list_item() {
    let reply = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: true,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "This is the the report with a apple.".into(),
            offset: 0,
            list_item: false,
            masked_ranges: vec![],
        }],
    });
    let issues = reply.issues.expect("issues");
    assert!(
        issues.iter().any(|i| i.kind == "grammar" && i.word.contains("the")),
        "expected repeated-word grammar issue"
    );
    assert!(
        issues
            .iter()
            .any(|i| i.kind == "grammar" && i.word == "a" && i.suggestions.iter().any(|s| s == "an")),
        "expected a/an grammar issue, got: {:?}",
        issues.iter().map(|i| (&i.kind, &i.word, &i.message, &i.suggestions)).collect::<Vec<_>>()
    );

    let list_reply = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: true,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "ship the release".into(),
            offset: 0,
            list_item: true,
            masked_ranges: vec![],
        }],
    });
    assert!(
        list_reply.issues.unwrap().is_empty(),
        "list item starting lowercase should not be flagged"
    );
}

#[test]
fn honors_user_words_and_multiword_team_names_and_possessives() {
    let reply = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: false,
        user_words: vec!["Hotsauce".into(), "HavenReady Corp".into()],
        ignore_words: vec!["blargle".into()],
        segments: vec![CheckSegment {
            text: "Hotsauce's workspace for HavenReady and blargle works great.".into(),
            offset: 0,
            list_item: false,
            masked_ranges: vec![],
        }],
    });
    assert!(reply.issues.unwrap().is_empty());
}

#[test]
fn computes_accurate_utf16_offsets_after_emoji_and_skips_masked_ranges() {
    // "🔥 " is 3 UTF-16 code units (2 for surrogate pair + 1 for space).
    let reply = check_impl(CheckRequest {
        lang: Some("en-US".into()),
        grammar: true,
        user_words: vec![],
        ignore_words: vec![],
        segments: vec![CheckSegment {
            text: "🔥 Helo an X1 world.".into(),
            offset: 100,
            list_item: true,
            // X1 sits at UTF-16 indices 11..13; the adjacent "an" grammar warning must be skipped.
            masked_ranges: vec![[11, 13]],
        }],
    });
    let issues = reply.issues.expect("issues");
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].word, "Helo");
    assert_eq!(issues[0].start, 103);
    assert_eq!(issues[0].end, 107);
}
