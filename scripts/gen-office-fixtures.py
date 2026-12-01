#!/usr/bin/env python3
"""Regenerate the Office fixtures used by electron/__tests__/office-*.test.ts.

These files are authored by real Office libraries (not RayuCode), so the
tests prove that RayuCode keeps parts it does not model (charts, conditional
formatting, headers/footers, styles, themes, pictures, notes).

Usage:
  python3 -m venv /tmp/offvenv
  /tmp/offvenv/bin/pip install openpyxl python-pptx python-docx
  /tmp/offvenv/bin/python scripts/gen-office-fixtures.py
"""

from __future__ import annotations

import base64
import datetime as dt
import io
import pathlib

from docx import Document
from docx.shared import Pt, RGBColor
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Font, PatternFill
from pptx import Presentation
from pptx.util import Inches

OUT = pathlib.Path(__file__).resolve().parent.parent / "electron" / "__tests__" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)

# 1x1 red PNG
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"
)


def make_xlsx() -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "Data"
    ws.append(["Name", "Date", "Units", "Total", "Pct"])
    ws.append(["Alpha", dt.date(2026, 1, 15), 10, "=C2*2", 0.15])
    ws.append(["Beta", dt.date(2026, 2, 15), 5, "=C3*2", 0.2])
    ws.append(["Gamma", dt.date(2026, 3, 15), 7, "=C4*2", 0.25])
    for r in range(2, 5):
        ws.cell(row=r, column=2).number_format = "yyyy-mm-dd"
        ws.cell(row=r, column=5).number_format = "0%"
    ws["A1"].font = Font(bold=True, color="FFFFFF")
    ws["A1"].fill = PatternFill("solid", fgColor="1F2937")
    ws["A6"] = "Merged note"
    ws.merge_cells("A6:C6")
    ws["A7"] = True
    ws.conditional_formatting.add(
        "C2:C4", CellIsRule(operator="greaterThan", formula=["6"], fill=PatternFill("solid", fgColor="FFC7CE"))
    )
    chart = BarChart()
    chart.title = "Units"
    chart.add_data(Reference(ws, min_col=3, min_row=1, max_row=4), titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=4))
    ws.add_chart(chart, "G2")
    other = wb.create_sheet("Other")
    other["A1"] = "keep me"
    wb.save(OUT / "chart.xlsx")


def make_docx() -> None:
    doc = Document()
    section = doc.sections[0]
    section.header.paragraphs[0].text = "ACME Confidential Header"
    section.footer.paragraphs[0].text = "Page footer text"
    style = doc.styles.add_style("BrandBody", 1)  # WD_STYLE_TYPE.PARAGRAPH
    style.font.name = "Georgia"
    style.font.size = Pt(13)
    style.font.color.rgb = RGBColor(0x11, 0x33, 0x66)
    doc.add_heading("Quarterly Report", level=1)
    doc.add_paragraph("Intro paragraph in brand style.", style="BrandBody")
    p = doc.add_paragraph("Second paragraph with ")
    p.add_run("bold").bold = True
    p.add_run(" text.")
    doc.add_paragraph("First bullet", style="List Bullet")
    doc.add_paragraph("Second bullet", style="List Bullet")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Name"
    table.cell(0, 1).text = "Qty"
    table.cell(1, 0).text = "A"
    table.cell(1, 1).text = "1"
    doc.add_picture(io.BytesIO(PNG), width=Inches(0.5))
    doc.save(OUT / "header-footer.docx")


def make_pptx() -> None:
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[0])
    s1.shapes.title.text = "Themed Deck"
    s1.placeholders[1].text = "Original subtitle"
    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "Agenda"
    body = s2.placeholders[1].text_frame
    body.text = "First point"
    body.add_paragraph().text = "Second point"
    s2.shapes.add_picture(io.BytesIO(PNG), Inches(8), Inches(5), Inches(1), Inches(1))
    s2.notes_slide.notes_text_frame.text = "Original speaker notes"
    prs.core_properties.author = "Jane Analyst"
    prs.save(OUT / "themed.pptx")


if __name__ == "__main__":
    make_xlsx()
    make_docx()
    make_pptx()
    print(f"wrote fixtures to {OUT}")
