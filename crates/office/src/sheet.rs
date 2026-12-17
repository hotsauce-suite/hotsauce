//! Reads spreadsheet files (.xlsx, .xlsm, .xlsb, .xls, .ods, .ots, .fods) into a plain 2D grid
//! of cell strings for Hotsauce Tables, preserving formulas and resolving Excel/ODF dates.

use craft_sheet::{Value, Visibility};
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

pub fn read_xlsx(bytes: &[u8], password: Option<&str>) -> Result<SheetOut, OfficeError> {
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
    let wb = pkg.workbook().map_err(|e| OfficeError::other(e.to_string()))?;
    let strings = pkg.shared_strings().unwrap_or_default();
    let styles = pkg.styles().ok().flatten();

    let first = wb
        .sheets
        .iter()
        .find(|s| s.visibility == Visibility::Visible && s.kind == craft_xlsx::SheetKind::Worksheet)
        .or_else(|| wb.sheets.first())
        .ok_or_else(|| OfficeError::other("this spreadsheet has no sheets"))?;

    let mut grid: Vec<Vec<String>> = Vec::new();
    let mut row_limit_hit = false;

    pkg.sheet(first, |row| {
        if row.index as usize >= MAX_ROWS {
            row_limit_hit = true;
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
            let is_date = styles.as_ref().is_some_and(|st| is_xlsx_date_style(st, cell.style));
            let text = if let Some(formula) = &cell.formula {
                if !formula.text.trim().is_empty() {
                    format_formula(&formula.text)
                } else {
                    format_value(&cell.value.resolve(&strings, wb.date_1904), is_date, wb.date_1904)
                }
            } else {
                format_value(&cell.value.resolve(&strings, wb.date_1904), is_date, wb.date_1904)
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

    let _ = row_limit_hit;
    trim_grid(&mut grid);
    Ok(SheetOut { name: first.name.clone(), sheet_count: wb.sheets.len(), rows: grid })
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
        craft_xls::Error::WrongPassword => {
            OfficeError::wrong_password("the password is incorrect")
        }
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
    Ok(SheetOut { name: first.name.clone(), sheet_count: wb.sheets.len(), rows: grid })
}

pub fn read_ods(bytes: &[u8], password: Option<&str>) -> Result<SheetOut, OfficeError> {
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
        .map_err(|e| OfficeError::other(format!("this isn’t a readable OpenDocument spreadsheet ({e})")))?;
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

    let opts = craft_ods::Options { only_sheet: Some(0), ..Default::default() };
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
        let text = match cell.value_type {
            Some(craft_ods::ValueType::Date) => {
                if let Some(raw) = cell.raw.as_deref().filter(|s| !s.is_empty()) {
                    raw.split('T').next().unwrap_or(raw).to_string()
                } else {
                    cell.text.clone()
                }
            }
            _ => {
                if !cell.text.is_empty() {
                    cell.text.clone()
                } else if let Some(val) = cell.value() {
                    format_value(&val, false, false)
                } else {
                    String::new()
                }
            }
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
    Ok(SheetOut { name: first.name.clone(), sheet_count: wb.sheets.len(), rows: grid })
}

fn format_formula(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('=') { trimmed.to_string() } else { format!("={trimmed}") }
}

fn format_value(value: &Value, is_date: bool, date_1904: bool) -> String {
    match value {
        Value::Empty => String::new(),
        Value::Text(s) => s.to_string(),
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
    let Some(xf) = styles.cell_xfs.get(style_idx as usize) else { return false };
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

/// Converts an Excel serial day number to `YYYY-MM-DD` (Howard Hinnant's civil-from-days).
fn serial_to_iso_date(serial: f64, date_1904: bool) -> Option<String> {
    let days = serial.floor() as i64;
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
    Some(format!("{year:04}-{m:02}-{d:02}"))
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
