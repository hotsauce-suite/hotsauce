use super::*;

fn sample_pdf_with_info_and_xmp() -> Vec<u8> {
    // Minimal valid PDF 1.7 with /Info and catalog /Metadata (XMP).
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.7\n");
    let mut offsets = vec![0usize];

    let xmp = b"<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?><x:xmpmeta/>" as &[u8];
    let objects: Vec<Vec<u8>> = vec![
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>\nendobj\n".to_vec(),
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_vec(),
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n".to_vec(),
        b"4 0 obj\n<< /Title (Q4 Plan) /Author (Morgan) /Producer (SecretTool) >>\nendobj\n".to_vec(),
        [
            format!("5 0 obj\n<< /Type /Metadata /Subtype /XML /Length {} >>\nstream\n", xmp.len())
                .into_bytes(),
            xmp.to_vec(),
            b"\nendstream\nendobj\n".to_vec(),
        ]
        .concat(),
    ];
    for obj in &objects {
        offsets.push(out.len());
        out.extend_from_slice(obj);
    }
    let xref_pos = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for &off in &offsets[1..] {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    out
}

fn decode_b64(input: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = 0u32;
    let mut bits = 0u8;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => continue,
        };
        buf = (buf << 6) | val as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    out
}

const SEED_HEX: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

#[test]
fn inspects_metadata_and_xmp() {
    let pdf = sample_pdf_with_info_and_xmp();
    let res: serde_json::Value = serde_json::from_str(&inspect(&pdf, None)).unwrap();
    assert_eq!(res["ok"], true, "{res}");
    assert_eq!(res["info"]["version"], "1.7");
    assert_eq!(res["info"]["encrypted"], false);
    assert_eq!(res["info"]["hasXmp"], true);
    assert_eq!(res["info"]["metadata"]["title"], "Q4 Plan");
    assert_eq!(res["info"]["metadata"]["author"], "Morgan");
    assert_eq!(res["info"]["metadata"]["producer"], "SecretTool");
}

#[test]
fn protects_with_aes256_requires_password_and_unlocks() {
    let pdf = sample_pdf_with_info_and_xmp();
    let req = serde_json::json!({
        "userPassword": "spicy-password",
        "seedHex": SEED_HEX,
    });
    let protected: serde_json::Value =
        serde_json::from_str(&protect(&pdf, req.to_string().as_bytes())).unwrap();
    assert_eq!(protected["ok"], true, "{protected}");
    let locked_bytes = decode_b64(protected["pdf"].as_str().unwrap());

    // Without password -> password_required
    let no_pw: serde_json::Value = serde_json::from_str(&inspect(&locked_bytes, None)).unwrap();
    assert_eq!(no_pw["ok"], false);
    assert_eq!(no_pw["code"], "password_required");

    // Wrong password -> wrong_password
    let bad_pw: serde_json::Value =
        serde_json::from_str(&inspect(&locked_bytes, Some("nope"))).unwrap();
    assert_eq!(bad_pw["ok"], false);
    assert_eq!(bad_pw["code"], "wrong_password");

    // Right password -> succeeds and reports encrypted = true
    let good_pw: serde_json::Value =
        serde_json::from_str(&inspect(&locked_bytes, Some("spicy-password"))).unwrap();
    assert_eq!(good_pw["ok"], true, "{good_pw}");
    assert_eq!(good_pw["info"]["encrypted"], true);
    assert_eq!(good_pw["info"]["metadata"]["title"], "Q4 Plan");

    // Unlock -> writes an unencrypted copy readable without any password
    let unlocked: serde_json::Value =
        serde_json::from_str(&unlock(&locked_bytes, Some("spicy-password"), SEED_HEX)).unwrap();
    assert_eq!(unlocked["ok"], true, "{unlocked}");
    let clean_bytes = decode_b64(unlocked["pdf"].as_str().unwrap());
    let inspected: serde_json::Value = serde_json::from_str(&inspect(&clean_bytes, None)).unwrap();
    assert_eq!(inspected["ok"], true, "{inspected}");
    assert_eq!(inspected["info"]["encrypted"], false);
    assert_eq!(inspected["info"]["metadata"]["title"], "Q4 Plan");
}

#[test]
fn updates_and_strips_metadata_including_xmp() {
    let pdf = sample_pdf_with_info_and_xmp();

    // Update specific fields (Unicode title included)
    let update_req = serde_json::json!({
        "metadata": {
            "title": "Plan — 2026",
            "author": "Team Hotsauce",
            "subject": "Roadmap",
            "keywords": "launch, q4",
            "creator": "",
            "producer": ""
        },
        "seedHex": SEED_HEX,
    });
    let updated: serde_json::Value =
        serde_json::from_str(&update_metadata(&pdf, update_req.to_string().as_bytes())).unwrap();
    assert_eq!(updated["ok"], true, "{updated}");
    let updated_bytes = decode_b64(updated["pdf"].as_str().unwrap());

    let info: serde_json::Value = serde_json::from_str(&inspect(&updated_bytes, None)).unwrap();
    assert_eq!(info["ok"], true, "{info}");
    assert_eq!(info["info"]["metadata"]["title"], "Plan — 2026");
    assert_eq!(info["info"]["metadata"]["author"], "Team Hotsauce");
    assert_eq!(info["info"]["metadata"]["subject"], "Roadmap");
    assert_eq!(info["info"]["metadata"]["keywords"], "launch, q4");
    assert_eq!(info["info"]["metadata"]["producer"], "");

    // Strip all metadata (both Info dictionary and catalog XMP /Metadata)
    let strip_req = serde_json::json!({
        "stripAll": true,
        "seedHex": SEED_HEX,
    });
    let stripped: serde_json::Value =
        serde_json::from_str(&update_metadata(&updated_bytes, strip_req.to_string().as_bytes()))
            .unwrap();
    assert_eq!(stripped["ok"], true, "{stripped}");
    let stripped_bytes = decode_b64(stripped["pdf"].as_str().unwrap());

    let after: serde_json::Value = serde_json::from_str(&inspect(&stripped_bytes, None)).unwrap();
    assert_eq!(after["ok"], true, "{after}");
    assert_eq!(after["info"]["hasXmp"], false);
    assert_eq!(after["info"]["metadata"]["title"], "");
    assert_eq!(after["info"]["metadata"]["author"], "");
    assert_eq!(after["info"]["metadata"]["subject"], "");
}

#[test]
fn rejects_empty_and_corrupt_bytes_cleanly() {
    let empty: serde_json::Value = serde_json::from_str(&inspect(&[], None)).unwrap();
    assert_eq!(empty["ok"], false);
    let garbage: serde_json::Value = serde_json::from_str(&inspect(b"not a pdf", None)).unwrap();
    assert_eq!(garbage["ok"], false);
}

#[test]
fn rejects_saslprep_empty_password_and_handles_indirect_info_and_fresh_id() {
    // Soft hyphen maps to empty under SASLprep and must be rejected.
    let pdf = sample_pdf_with_info_and_xmp();
    let bad_req = serde_json::json!({
        "userPassword": "\u{00AD}",
        "seedHex": SEED_HEX,
    });
    let bad: serde_json::Value =
        serde_json::from_str(&protect(&pdf, bad_req.to_string().as_bytes())).unwrap();
    assert_eq!(bad["ok"], false);

    // Build a PDF with an indirect /Title and a /CreationDate-only /Info dict.
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.7\n");
    let mut offsets = vec![0usize];
    let objects: Vec<&[u8]> = vec![
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
        b"4 0 obj\n<< /Title 5 0 R /CreationDate (D:20260101000000Z) >>\nendobj\n",
        b"5 0 obj\n(Indirect Title)\nendobj\n",
    ];
    for obj in &objects {
        offsets.push(out.len());
        out.extend_from_slice(obj);
    }
    let xref_pos = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for &off in &offsets[1..] {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R /Info 4 0 R /ID [<aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa> <aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa>] >>\nstartxref\n{xref_pos}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );

    let inspected: serde_json::Value = serde_json::from_str(&inspect(&out, None)).unwrap();
    assert_eq!(inspected["ok"], true, "{inspected}");
    assert_eq!(inspected["info"]["hasInfo"], true);
    assert_eq!(inspected["info"]["metadata"]["title"], "Indirect Title");

    // Strip all metadata -> removes /Info and regenerates trailer /ID.
    let strip_req = serde_json::json!({ "stripAll": true, "seedHex": SEED_HEX });
    let stripped: serde_json::Value =
        serde_json::from_str(&update_metadata(&out, strip_req.to_string().as_bytes())).unwrap();
    assert_eq!(stripped["ok"], true, "{stripped}");
    let stripped_bytes = decode_b64(stripped["pdf"].as_str().unwrap());
    let raw_str = String::from_utf8_lossy(&stripped_bytes);
    assert!(!raw_str.contains("Indirect Title"));
    assert!(!raw_str.contains("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    let after: serde_json::Value = serde_json::from_str(&inspect(&stripped_bytes, None)).unwrap();
    assert_eq!(after["info"]["hasInfo"], false);
}

#[test]
fn detects_and_removes_xmp_on_reused_page_and_image_objects() {
    for target in ["page", "image", "resources"] {
        let link = |kind| if target == kind { "/Metadata 5 0 R" } else { "" };
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 1 R] /Count 1 >>".to_string(),
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 50] {} /Resources << {} /XObject << /Im 4 2 R >> >> >>",
                link("page"), link("resources")
            ),
            format!(
                "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Length 3 {} >>\nstream\nabc\nendstream",
                link("image")
            ),
            "<< /Type /Metadata /Subtype /XML /Length 16 >>\nstream\n<x>hidden-id</x>\nendstream".to_string(),
        ];
        let mut bytes = "%PDF-1.7\n".to_string();
        let mut xref = "xref\n0 6\n0000000000 65535 f \n".to_string();
        for (idx, obj) in objects.iter().enumerate() {
            let generation = [0, 0, 1, 2, 0][idx];
            xref.push_str(&format!("{:010} {generation:05} n \n", bytes.len()));
            bytes.push_str(&format!("{} {generation} obj\n{obj}\nendobj\n", idx + 1));
        }
        let pos = bytes.len();
        bytes.push_str(&format!("{xref}trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n{pos}\n%%EOF\n"));
        assert!(inspect_inner(bytes.as_bytes(), None).unwrap().has_xmp, "{target}");
        let req = serde_json::json!({"stripAll": true, "seedHex": SEED_HEX});
        let clean = update_metadata_inner(bytes.as_bytes(), req.to_string().as_bytes()).unwrap();
        assert!(!inspect_inner(&clean, None).unwrap().has_xmp);
        assert!(!String::from_utf8_lossy(&clean).contains("hidden-id"));
    }
}
