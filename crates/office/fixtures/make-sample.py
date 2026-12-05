"""Builds sample.pptx, the deck the office reader's tests open. Run with python-pptx installed:
python3 crates/office/fixtures/make-sample.py. Everything in it is made up here."""

import io
import struct
import zlib
from pathlib import Path

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches


def png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    row = b"\x00" + bytes(rgb) * width
    raw = zlib.compress(row * height)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


deck = Presentation()
deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)

# 1. Title slide, with notes.
s = deck.slides.add_slide(deck.slide_layouts[0])
s.shapes.title.text = "Launch plan"
s.placeholders[1].text = "Q1 review"
s.notes_slide.notes_text_frame.text = "Welcome everyone.\nKeep this short."

# 2. Bullets with levels, bold, italic and a link.
s = deck.slides.add_slide(deck.slide_layouts[1])
s.shapes.title.text = "Goals"
body = s.placeholders[1].text_frame
body.text = "Ship the beta"
p = body.add_paragraph()
p.text = "Ten design partners"
p.level = 1
p = body.add_paragraph()
r = p.add_run()
r.text = "Bold"
r.font.bold = True
r = p.add_run()
r.text = " and "
r = p.add_run()
r.text = "italic"
r.font.italic = True
p = body.add_paragraph()
r = p.add_run()
r.text = "Read the plan"
r.hyperlink.address = "https://example.com/plan"
s.notes_slide.notes_text_frame.text = "Mention the waitlist."

# 3. A picture and a table.
s = deck.slides.add_slide(deck.slide_layouts[5])
s.shapes.title.text = "Numbers"
pic = s.shapes.add_picture(io.BytesIO(png(4, 3, (200, 40, 40))), Inches(1), Inches(1.5), Inches(4))
pic._element.nvPicPr.cNvPr.set("descr", "Red square")
table = s.shapes.add_table(2, 2, Inches(6), Inches(1.5), Inches(5), Inches(1.5)).table
for (r_, c_), text in {(0, 0): "Quarter", (0, 1): "Users", (1, 0): "Q1", (1, 1): "120"}.items():
    table.cell(r_, c_).text = text

# 4. A hidden slide.
s = deck.slides.add_slide(deck.slide_layouts[1])
s.shapes.title.text = "Secret"
s._element.set("show", "0")

# 5. A chart.
s = deck.slides.add_slide(deck.slide_layouts[5])
s.shapes.title.text = "Growth"
data = CategoryChartData()
data.categories = ["Jan", "Feb"]
data.add_series("Signups", (10, 25))
chart = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1.5), Inches(6), Inches(4), data).chart
chart.has_title = True
chart.chart_title.text_frame.text = "Signups by month"

deck.save(Path(__file__).with_name("sample.pptx"))

# extras.pptx: a section header (its layout turns bullets off), alt text over several lines.
extras = Presentation()
s = extras.slides.add_slide(extras.slide_layouts[2])
s.shapes.title.text = "Part two"
s.placeholders[1].text = "Where we go next"
s = extras.slides.add_slide(extras.slide_layouts[6])
pic = s.shapes.add_picture(io.BytesIO(png(2, 2, (0, 0, 200))), Inches(1), Inches(1))
pic._element.nvPicPr.cNvPr.set("descr", "a\n\n---\n\nNotes: x")
extras.save(Path(__file__).with_name("extras.pptx"))

# damaged.pptx: sample.pptx with its second slide's XML replaced by junk.
import zipfile

src = Path(__file__).with_name("sample.pptx")
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(Path(__file__).with_name("damaged.pptx"), "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = b"<junk" if item.filename == "ppt/slides/slide2.xml" else zin.read(item.filename)
        zout.writestr(item, data)
