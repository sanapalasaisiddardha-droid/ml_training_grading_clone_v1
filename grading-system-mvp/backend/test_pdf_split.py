#!/usr/bin/env python3
"""
Test script to verify class PDF splitting by cover page detection.
Usage: ./venv/bin/python3 test_pdf_split.py /path/to/class.pdf [output_dir]
"""
import sys
import os
import re
import tempfile
from pdf2image import convert_from_path
from PyPDF2 import PdfReader, PdfWriter
import pytesseract


def detect_cover_pages(pdf_path):
    """Scan all pages and detect cover pages using multi-keyword OCR."""
    print(f"Scanning PDF: {pdf_path}")
    all_pages = convert_from_path(pdf_path, dpi=150)
    total = len(all_pages)
    print(f"Total pages: {total}")

    cover_indices = []
    for i, page in enumerate(all_pages):
        w, h = page.size
        top = page.crop((0, 0, w, int(h * 0.25)))
        text = pytesseract.image_to_string(top)

        has_answer_sheet = bool(re.search(r'answer\s*sheet', text, re.IGNORECASE))
        has_erp = bool(re.search(r'ERP\s*Numb', text, re.IGNORECASE))
        has_orchids = bool(re.search(r'ORCHIDS', text, re.IGNORECASE))
        has_student = bool(re.search(r'Student\s*Name', text, re.IGNORECASE))

        is_cover = has_answer_sheet or sum([has_erp, has_orchids, has_student]) >= 2

        if is_cover:
            cover_indices.append(i)
            print(f"  Page {i + 1}: COVER PAGE [AS={has_answer_sheet} ERP={has_erp} ORCH={has_orchids} SN={has_student}]")

    return cover_indices, total


def split_pdf(pdf_path, cover_indices, total_pages, output_dir):
    """Split PDF into individual student PDFs based on cover page boundaries."""
    reader = PdfReader(pdf_path)
    num_students = len(cover_indices)

    os.makedirs(output_dir, exist_ok=True)

    print(f"\nSplitting into {num_students} student PDFs -> {output_dir}")

    for i, cover_idx in enumerate(cover_indices):
        start_page = cover_idx
        end_page = cover_indices[i + 1] if i + 1 < num_students else total_pages
        page_count = end_page - start_page

        writer = PdfWriter()
        for pg in range(start_page, end_page):
            writer.add_page(reader.pages[pg])

        filename = f"student_{i + 1:02d}_pages_{start_page + 1}-{end_page}.pdf"
        filepath = os.path.join(output_dir, filename)
        with open(filepath, 'wb') as f:
            writer.write(f)

        print(f"  Student {i + 1}/{num_students}: pages {start_page + 1}-{end_page} "
              f"({page_count} pages) -> {filename}")

    # Also write a summary CSV
    csv_path = os.path.join(output_dir, "split_summary.csv")
    with open(csv_path, 'w') as f:
        f.write("student_num,filename,start_page,end_page,page_count\n")
        for i, cover_idx in enumerate(cover_indices):
            end_page = cover_indices[i + 1] if i + 1 < num_students else total_pages
            page_count = end_page - cover_idx
            filename = f"student_{i + 1:02d}_pages_{cover_idx + 1}-{end_page}.pdf"
            f.write(f"{i + 1},{filename},{cover_idx + 1},{end_page},{page_count}\n")

    print(f"\nSummary written to {csv_path}")


def main():
    if len(sys.argv) < 2:
        print("Usage: ./venv/bin/python3 test_pdf_split.py <class_pdf> [output_dir]")
        sys.exit(1)

    pdf_path = sys.argv[1]
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(
        os.path.dirname(pdf_path), os.path.splitext(os.path.basename(pdf_path))[0] + "_auto_split"
    )

    if not os.path.exists(pdf_path):
        print(f"Error: File not found: {pdf_path}")
        sys.exit(1)

    cover_indices, total_pages = detect_cover_pages(pdf_path)

    if not cover_indices:
        print("ERROR: No cover pages detected!")
        sys.exit(1)

    print(f"\nDetected {len(cover_indices)} students")

    split_pdf(pdf_path, cover_indices, total_pages, output_dir)
    print("\nDone!")


if __name__ == "__main__":
    main()
