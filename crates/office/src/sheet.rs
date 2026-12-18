//! Reads spreadsheet files (.xlsx, .xlsm, .xlsb, .xls, .ods, .ots, .fods) into a plain 2D grid
//! of cell strings for Hotsauce Tables, preserving formulas and resolving Excel/ODF dates.

use std::collections::BTreeMap;

use craft_sheet::{CellRef, Value, Visibility};
use serde::Serialize;

use crate::OfficeError;

/// Matches Hotsauce Tables' own limits (`packages/format/src/tables.ts`).
const MAX_ROWS: usize = 5_001;
const MAX_COLS: usize = 52;

#[derive(Serialize, Debug, Default)]
pub struct SheetOut {
    pub name: String,
    #[serde(rename = "sheetCount")]
    pub sheet_count: usize,
    pub rows: Vec<Vec<String>>,
}

pub fn read_xlsx(
    bytes: &[u8],
    password: Option<&str>,
    for_import: bool,
) -> Result<SheetOut, OfficeError> {
    let owned;
    let package_bytes = if craft_offcrypto::is_encrypted(bytes) {
        owned = craft_offcrypto::decrypt(bytes, password).map_err(|e| match e {
            craft_offcrypto::Error::PasswordRequired => {
                OfficeError::password_required("this spreadsheet is protected with a password")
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

    let mut pkg = craft_xlsx::Package::open(package_bytes, &craft_xlsx::Limits::default())
        .map_err(|e| OfficeError::other(format!("this isn’t a readable Excel file ({e})")))?;
    let wb = pkg
        .workbook()
        .map_err(|e| OfficeError::other(e.to_string()))?;
    let strings = pkg.shared_strings().unwrap_or_default();
    let styles = pkg.styles().ok().flatten();

    let first = wb
        .sheets
        .iter()
        .find(|s| s.visibility == Visibility::Visible && s.kind == craft_xlsx::SheetKind::Worksheet)
        .or_else(|| wb.sheets.first())
        .ok_or_else(|| OfficeError::other("this spreadsheet has no sheets"))?;

    let mut grid: Vec<Vec<String>> = Vec::new();
    // XLSX/XLSM store a shared formula once. Resolve followers after the whole sheet
    // so even a cached result or a follower preceding its master keeps a live formula.
    let mut masters = BTreeMap::new();
    let mut followers = Vec::new();
    let mut missing_group = false;

    pkg.sheet(first, |row| {
        if row.index as usize >= MAX_ROWS {
            return Ok(());
        }
        let r = row.index as usize;
        if grid.len() <= r {
            grid.resize_with(r + 1, Vec::new);
        }
        let dest = &mut grid[r];
        for cell in &row.cells {
            let c = cell.at.col as usize;
            if c >= MAX_COLS {
                continue;
            }
            let is_date = styles
                .as_ref()
                .is_some_and(|st| is_xlsx_date_style(st, cell.style));
            let text = if let Some(formula) = cell.formula.as_ref().filter(|_| for_import) {
                if formula.kind == craft_xlsx::FormulaKind::Shared {
                    let at = CellRef::new(row.index, cell.at.col);
                    if let Some(group) = formula.shared_index {
                        if formula.text.is_empty() {
                            followers.push((at, group));
                            continue;
                        }
                        masters.insert(group, (at, format_formula(&formula.text)));
                    } else if formula.text.is_empty() {
                        missing_group = true;
                    }
                }
                if !formula.text.trim().is_empty() {
                    format_formula(&formula.text)
                } else {
                    format_value(
                        &cell.value.resolve(&strings, wb.date_1904),
                        is_date,
                        wb.date_1904,
                    )
                }
            } else {
                format_value(
                    &cell.value.resolve(&strings, wb.date_1904),
                    is_date,
                    wb.date_1904,
                )
            };
            if text.is_empty() {
                continue;
            }
            if dest.len() <= c {
                dest.resize_with(c + 1, String::new);
            }
            dest[c] = text;
        }
        Ok(())
    })
    .map_err(|e| OfficeError::other(e.to_string()))?;

    if missing_group {
        return Err(OfficeError::other(
            "This spreadsheet has an incomplete shared formula. Save a new copy in Excel and try again.",
        ));
    }
    // Bound amplification when a single long formula is shared across a large range.
    let mut remaining = 2 * 1024 * 1024usize;
    for (at, group) in followers {
        let (from, formula) = masters.get(&group).ok_or_else(|| {
            OfficeError::other(format!(
                "Cell {at} has an incomplete shared formula. Save a new copy in Excel and try again."
            ))
        })?;
        let input = shifted_formula(formula, *from, at);
        remaining = remaining
            .checked_sub(input.len())
            .ok_or_else(|| OfficeError::other("This table is too big (2 MB at most)"))?;
        let row = &mut grid[at.row as usize];
        if row.len() <= at.col as usize {
            row.resize_with(at.col as usize + 1, String::new);
        }
        row[at.col as usize] = input;
    }
    trim_grid(&mut grid);
    Ok(SheetOut {
        name: first.name.clone(),
        sheet_count: wb.sheets.len(),
        rows: grid,
    })
}

pub fn read_xls(bytes: &[u8], password: Option<&str>) -> Result<SheetOut, OfficeError> {
    let limits = craft_xls::Limits::default();
    let read = match password.filter(|p| !p.is_empty()) {
        Some(pw) => craft_xls::read_with_password(bytes, limits, pw),
        None => craft_xls::read_with(bytes, limits),
    }
    .map_err(|e| match e {
        craft_xls::Error::Encrypted => {
            OfficeError::password_required("this spreadsheet is protected with a password")
        }
        craft_xls::Error::WrongPassword => OfficeError::wrong_password("the password is incorrect"),
        other => OfficeError::other(other.to_string()),
    })?;
    let wb = &read.workbook;
    let first = wb
        .sheets
        .iter()
        .find(|s| s.visibility == Visibility::Visible)
        .or_else(|| wb.sheets.first())
        .ok_or_else(|| OfficeError::other("this spreadsheet has no sheets"))?;

    let mut grid: Vec<Vec<String>> = Vec::new();
    for (pos, cell) in &first.cells {
        let r = pos.row as usize;
        let c = pos.col as usize;
        if r >= MAX_ROWS || c >= MAX_COLS {
            continue;
        }
        let is_date = cell
            .format
            .and_then(|idx| wb.formats.get(idx as usize))
            .is_some_and(|f| is_date_format_code(&f.number_format));
        let text = if let Some(formula) = &cell.formula {
            if !formula.text.trim().is_empty() {
                format_formula(&formula.text)
            } else {
                format_value(&cell.value, is_date, wb.date_1904)
            }
        } else {
            format_value(&cell.value, is_date, wb.date_1904)
        };
        if text.is_empty() {
            continue;
        }
        if grid.len() <= r {
            grid.resize_with(r + 1, Vec::new);
        }
        if grid[r].len() <= c {
            grid[r].resize_with(c + 1, String::new);
        }
        grid[r][c] = text;
    }

    trim_grid(&mut grid);
    Ok(SheetOut {
        name: first.name.clone(),
        sheet_count: wb.sheets.len(),
        rows: grid,
    })
}

pub fn read_ods(
    bytes: &[u8],
    password: Option<&str>,
    for_import: bool,
) -> Result<SheetOut, OfficeError> {
    let without_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let trimmed = without_bom
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map_or(without_bom, |i| &without_bom[i..]);
    let owned;
    let package = if trimmed.starts_with(b"<") {
        owned = craft_odf::flat::to_package(
            without_bom,
            craft_odf::mime::SPREADSHEET,
            &craft_odf::Limits::DEFAULT,
        )
        .map_err(|e| {
            OfficeError::other(format!(
                "this isn’t a readable OpenDocument spreadsheet ({e})"
            ))
        })?;
        owned.as_slice()
    } else if craft_odf::crypt::is_encrypted(bytes) {
        let Some(pw) = password.filter(|p| !p.is_empty()) else {
            return Err(OfficeError::password_required(
                "this spreadsheet is protected with a password",
            ));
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

    let opts = craft_ods::Options {
        only_sheet: Some(0),
        ..Default::default()
    };
    let wb = craft_ods::read(package, &opts).map_err(|e| match e {
        craft_ods::Error::Encrypted => {
            OfficeError::password_required("this spreadsheet is protected with a password")
        }
        other => OfficeError::other(other.to_string()),
    })?;
    let first = wb
        .sheets
        .first()
        .ok_or_else(|| OfficeError::other("this spreadsheet has no sheets"))?;

    let mut grid: Vec<Vec<String>> = Vec::new();
    for (pos, cell) in &first.cells {
        let r = pos.row as usize;
        let c = pos.col as usize;
        if r >= MAX_ROWS || c >= MAX_COLS || cell.covered {
            continue;
        }
        // Files indexes the displayed value even when Tables cannot translate the formula.
        let text = if !for_import {
            if cell.text.is_empty() {
                ods_value(cell)
            } else {
                cell.text.clone()
            }
        } else if let Some(formula) = &cell.formula {
            open_formula(formula).ok_or_else(|| OfficeError::other(format!(
                "Tables can’t convert the formula in {pos}. Save a copy as .xlsx and check that it uses only the first sheet."
            )))?
        } else {
            ods_value(cell)
        };
        if text.is_empty() {
            continue;
        }
        if grid.len() <= r {
            grid.resize_with(r + 1, Vec::new);
        }
        if grid[r].len() <= c {
            grid[r].resize_with(c + 1, String::new);
        }
        grid[r][c] = text;
    }

    trim_grid(&mut grid);
    Ok(SheetOut {
        name: first.name.clone(),
        sheet_count: wb.sheets.len(),
        rows: grid,
    })
}

fn format_formula(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('=') {
        trimmed.to_string()
    } else {
        format!("={trimmed}")
    }
}

fn format_value(value: &Value, is_date: bool, date_1904: bool) -> String {
    match value {
        Value::Empty => String::new(),
        Value::Text(s) => literal_text(s),
        Value::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Value::Error(e) => e.as_str().to_string(),
        Value::Number(n) => {
            if is_date && *n >= 1.0 && *n < 2_958_466.0 {
                if let Some(iso) = serial_to_iso_date(*n, date_1904) {
                    return iso;
                }
            }
            if n.fract() == 0.0 && n.abs() < 1e15 {
                format!("{}", *n as i64)
            } else {
                n.to_string()
            }
        }
    }
}

fn is_xlsx_date_style(styles: &craft_xlsx::Styles, style_idx: u32) -> bool {
    let Some(xf) = styles.cell_xfs.get(style_idx as usize) else {
        return false;
    };
    let fmt_id = xf.num_fmt_id;
    // Built-in Excel date format IDs: 14..=17 and 22 (exclude time-only 18..=21 and 45..=47).
    if (14..=17).contains(&fmt_id) || fmt_id == 22 {
        return true;
    }
    styles
        .num_fmts
        .iter()
        .find(|(id, _)| *id == fmt_id)
        .is_some_and(|(_, code)| is_date_format_code(code))
}

fn is_date_format_code(code: &str) -> bool {
    let mut in_quotes = false;
    let mut in_bracket = false;
    let mut escaped = false;
    let mut has_ymd = false;
    for ch in code.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if in_quotes {
            continue;
        }
        if ch == '[' {
            in_bracket = true;
            continue;
        }
        if ch == ']' {
            in_bracket = false;
            continue;
        }
        if in_bracket {
            continue;
        }
        if ch == ';' {
            break;
        }
        match ch {
            'y' | 'Y' | 'd' | 'D' => has_ymd = true,
            '0' | '#' | '%' => return false,
            _ => {}
        }
    }
    has_ymd
}

/// Converts an Excel serial day number to a date with optional time (Howard Hinnant's civil-from-days).
fn serial_to_iso_date(serial: f64, date_1904: bool) -> Option<String> {
    let total_ms = (serial * 86_400_000.0).round() as i64;
    let days = total_ms.div_euclid(86_400_000);
    let ms = total_ms.rem_euclid(86_400_000);
    // Days since 1970-01-01:
    // 1900 epoch: 1899-12-31 is -25568; Excel's 1900 leap-year bug shifts days >= 60 by -1.
    // 1904 epoch: 1904-01-01 is -24107.
    let unix_days = if date_1904 {
        days - 24_107
    } else {
        let adjusted = if days >= 60 { days - 1 } else { days };
        adjusted - 25_568
    };
    let z = unix_days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    if !(1..=9999).contains(&year) {
        return None;
    }
    let mut result = format!("{year:04}-{m:02}-{d:02}");
    if ms != 0 {
        result.push_str(&format!(" {:02}:{:02}", ms / 3_600_000, ms / 60_000 % 60));
        if ms % 60_000 != 0 {
            result.push_str(&format!(":{:02}", ms / 1_000 % 60));
            if ms % 1_000 != 0 {
                result.push_str(&format!(".{:03}", ms % 1_000));
            }
        }
    }
    Some(result)
}

fn trim_grid(grid: &mut Vec<Vec<String>>) {
    for row in grid.iter_mut() {
        while row.last().is_some_and(String::is_empty) {
            row.pop();
        }
    }
    while grid.last().is_some_and(Vec::is_empty) {
        grid.pop();
    }
}

// Tables interprets a leading '=' as a formula and strips a leading apostrophe.
fn literal_text(s: &str) -> String {
    if s.starts_with(['=', '\'']) {
        format!("'{s}")
    } else {
        s.to_string()
    }
}

fn ods_value(cell: &craft_ods::Cell) -> String {
    use craft_ods::ValueType::*;
    // The displayed paragraph is often rounded, localized or currency-formatted.
    if let Some(raw) = cell.raw.as_deref().filter(|s| !s.is_empty()) {
        match cell.value_type {
            Some(Date) => return literal_text(&raw.replacen('T', " ", 1)),
            Some(Float | Currency | Percentage) if cell.value().is_some() => return raw.to_owned(),
            Some(String) => return literal_text(raw),
            _ => {}
        }
    }
    match cell.value() {
        Some(value) => format_value(&value, false, false),
        None => literal_text(&cell.text),
    }
}

/// Convert local OpenFormula A1 references and argument separators. Quoted strings,
/// including doubled quotes, are literal. Never substitute an unrelated cached value.
fn open_formula(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let formula = raw
        .strip_prefix("of:")
        .or_else(|| raw.strip_prefix("oooc:"))
        .unwrap_or(raw);
    if !formula.starts_with('=') || formula.len() <= 1 {
        return None;
    }
    let mut out = String::new();
    let mut quoted = false;
    let mut rest = formula;
    while let Some(ch) = rest.chars().next() {
        rest = &rest[ch.len_utf8()..];
        match ch {
            '"' => {
                quoted = !quoted;
                out.push(ch);
            }
            '[' if !quoted => {
                let (range, after) = rest.split_once(']')?;
                for (i, end) in range.split(':').enumerate() {
                    if i > 1 {
                        return None;
                    }
                    if i == 1 {
                        out.push(':');
                    }
                    let address = end.strip_prefix('.')?;
                    CellRef::parse(address)?;
                    out.push_str(address);
                }
                rest = after;
            }
            ';' if !quoted => out.push(','),
            '{' | '}' | ']' if !quoted => return None,
            _ => out.push(ch),
        }
    }
    (!quoted).then_some(out)
}

/// Copy a shared formula by its row and column delta. Absolute axes, quoted names,
/// string literals, structured references, functions (e.g. LOG10) and sheet names stay put.
fn shifted_formula(formula: &str, from: CellRef, to: CellRef) -> String {
    let mut out = String::with_capacity(formula.len());
    let mut rest = formula;
    let mut quote = None;
    let mut brackets = 0usize;
    while let Some(ch) = rest.chars().next() {
        if quote.is_some() {
            if quote == Some(ch) {
                quote = None;
            }
        } else if ch == '[' {
            brackets += 1;
        } else if ch == ']' {
            brackets = brackets.saturating_sub(1);
        } else if brackets == 0 {
            if ch == '"' || ch == '\'' {
                quote = Some(ch);
            } else if is_word(ch) {
                let n = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
                let word = &rest[..n];
                rest = &rest[n..];
                if !rest.starts_with(['(', '!'])
                    && let Some(cell) = CellRef::parse(word)
                {
                    let fixed_col = word.starts_with('$');
                    let fixed_row = word.trim_start_matches('$').contains('$');
                    let col = cell.col as i64
                        + if fixed_col {
                            0
                        } else {
                            to.col as i64 - from.col as i64
                        };
                    let row = cell.row as i64
                        + if fixed_row {
                            0
                        } else {
                            to.row as i64 - from.row as i64
                        };
                    if !(0..craft_sheet::MAX_COLS as i64).contains(&col)
                        || !(0..craft_sheet::MAX_ROWS as i64).contains(&row)
                    {
                        out.push_str("#REF!");
                    } else {
                        if fixed_col {
                            out.push('$');
                        }
                        craft_sheet::push_col(&mut out, col as u32);
                        if fixed_row {
                            out.push('$');
                        }
                        out.push_str(&(row + 1).to_string());
                    }
                } else if (rest.trim_start().starts_with(':') || out.trim_end().ends_with(':'))
                    && !word.starts_with('$')
                    && !rest.starts_with('!')
                    && let Some(shifted) = shift_axis(word, from, to)
                {
                    out.push_str(&shifted);
                } else {
                    out.push_str(word);
                }
                continue;
            }
        }
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

// A:A and 1:1 are relative references too. Parse a temporary cell to apply
// the same column and row limits as an ordinary two-axis reference.
fn shift_axis(word: &str, from: CellRef, to: CellRef) -> Option<String> {
    if word.len() <= 3 && word.bytes().all(|c| c.is_ascii_alphabetic()) {
        let cell = CellRef::parse(&format!("{word}1"))?;
        let col = cell.col as i64 + to.col as i64 - from.col as i64;
        if !(0..craft_sheet::MAX_COLS as i64).contains(&col) {
            return Some("#REF!".into());
        }
        let mut name = String::new();
        craft_sheet::push_col(&mut name, col as u32);
        Some(name)
    } else if word.len() <= 7 && word.bytes().all(|c| c.is_ascii_digit()) {
        let cell = CellRef::parse(&format!("A{word}"))?;
        let row = cell.row as i64 + to.row as i64 - from.row as i64;
        Some(if (0..craft_sheet::MAX_ROWS as i64).contains(&row) {
            (row + 1).to_string()
        } else {
            "#REF!".into()
        })
    } else {
        None
    }
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '$' | '_' | '.')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_only_relative_axes_in_a_shared_formula() {
        assert_eq!(
            shifted_formula(
                r#"=SUM(A1:$B2)+LOG10(A$3)+$B$4&"A1"&'Page 1'!B2"#,
                CellRef::new(0, 0),
                CellRef::new(2, 1)
            ),
            r#"=SUM(B3:$B4)+LOG10(B$3)+$B$4&"A1"&'Page 1'!C4"#
        );
    }

    #[test]
    fn translates_whole_axes_but_preserves_absolute_endpoints() {
        assert_eq!(
            shifted_formula(
                "=SUM(A:A,$A:B,1:1,$2:3)",
                CellRef::new(1, 1),
                CellRef::new(3, 2)
            ),
            "=SUM(B:B,$A:C,3:3,$2:5)"
        );
    }

    #[test]
    fn preserves_excel_time_and_epoch() {
        assert_eq!(
            serial_to_iso_date(46357.5, false).as_deref(),
            Some("2026-12-01 12:00")
        );
        assert_eq!(serial_to_iso_date(1.0, true).as_deref(), Some("1904-01-02"));
        assert_eq!(
            serial_to_iso_date(1.0 + 1.25 / 86400.0, true).as_deref(),
            Some("1904-01-02 00:00:01.250")
        );
    }

    #[test]
    fn translates_only_local_open_formula_addresses_and_leaves_literals_alone() {
        assert_eq!(
            open_formula(r#"of:=IF([.A2];SUM([.B2:.$C$4]);"a;b[.A1]")"#).as_deref(),
            Some(r#"=IF(A2,SUM(B2:$C$4),"a;b[.A1]")"#)
        );
        assert!(open_formula("of:=[OtherTab.A1]").is_none());
    }

    #[test]
    fn escapes_literals_including_malformed_date_values() {
        assert_eq!(literal_text("'budget"), "''budget");
        let date = craft_ods::Cell {
            value_type: Some(craft_ods::ValueType::Date),
            raw: Some("=1+1".into()),
            ..Default::default()
        };
        assert_eq!(ods_value(&date), "'=1+1");
    }

    #[test]
    fn encrypted_ods_keeps_precise_values_and_uncached_formulas() {
        let xml = r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
          xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
          xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
          xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.3">
          <office:body><office:spreadsheet><table:table table:name="Budget"><table:table-row>
            <table:table-cell office:value-type="currency" office:currency="USD" office:value="2.545"><text:p>$2.55</text:p></table:table-cell>
            <table:table-cell table:formula="of:=[.A1]*3" office:value-type="float" office:value="7.635"><text:p>7.64</text:p></table:table-cell>
            <table:table-cell table:formula="of:=SUM([.A1:.B1])"/>
          </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#;
        let mut pkg = craft_odf::PackageWriter::new(craft_odf::mime::SPREADSHEET);
        pkg.file("content.xml", "text/xml", xml.as_bytes());
        let encrypted = craft_odf::crypt::encrypt(&pkg.finish().unwrap(), "pepper").unwrap();
        let sheet = read_ods(&encrypted, Some("pepper"), true).unwrap();
        assert_eq!(sheet.rows[0], ["2.545", "=A1*3", "=SUM(A1:B1)"]);
    }
}
