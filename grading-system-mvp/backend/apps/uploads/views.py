from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view
from rest_framework.response import Response
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.db.models import Count, Q
from django.utils import timezone
from .models import Submission, AnswerSheet
from .serializers import SubmissionSerializer, AnswerSheetSerializer
from apps.tests.models import Question
from apps.students.models import Student
from .image_processor import ImageProcessor
import random
import os
import hashlib
import tempfile
from datetime import datetime
import cv2
from PIL import Image as PILImage

class SubmissionViewSet(viewsets.ModelViewSet):
    queryset = Submission.objects.all()
    serializer_class = SubmissionSerializer

    @action(detail=False, methods=['post'])
    def upload_answers(self, request):
        """
        Upload answer sheet for a student.
        Two modes:
        1. Single full answer sheet (answer_sheet) - will be duplicated for all questions
        2. Individual question files (question_1, question_2, etc.)
        """
        test_id = request.data.get('test_id')
        student_id = request.data.get('student_id')
        roll_number = request.data.get('roll_number')

        if not test_id:
            return Response(
                {'error': 'test_id is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not student_id and not roll_number:
            return Response(
                {'error': 'Either student_id or roll_number is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Get test to extract grade
        from apps.tests.models import Test
        try:
            test = Test.objects.get(test_id=test_id)
        except Test.DoesNotExist:
            return Response(
                {'error': 'Test not found'},
                status=status.HTTP_404_NOT_FOUND
            )

        # Get or create student
        student = None

        # First try to find by student_id if provided
        if student_id:
            try:
                student = Student.objects.get(student_id=student_id)
                if roll_number and student.roll_number != roll_number:
                    return Response(
                        {'error': f'Roll number mismatch for student {student.name}'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                # Ensure student belongs to the same grade as the test
                if student.grade != test.grade:
                    print(f"⚠️ student_id grade mismatch: student grade={student.grade}, "
                          f"test grade={test.grade}. Ignoring student_id, will lookup by roll_number.")
                    student = None  # Force lookup by roll_number + grade
            except Student.DoesNotExist:
                pass  # Will try to find/create by roll_number

        # If not found by student_id, try by roll_number within the same grade
        if not student and roll_number:
            try:
                student = Student.objects.get(roll_number=roll_number, grade=test.grade)
            except Student.DoesNotExist:
                # Create new student with roll_number
                student = Student.objects.create(
                    roll_number=roll_number,
                    name=f"Student {roll_number}",  # Default name, can be updated later
                    grade=test.grade
                )
                print(f"✨ Auto-created student: {student.name} (Roll No: {roll_number}, Grade: {test.grade})")

        if not student:
            return Response(
                {'error': 'Could not find or create student'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Get or create submission (use the actual student object we found/created)
        submission, created = Submission.objects.get_or_create(
            test_id=test_id,
            student_id=student.student_id,  # Use the student we just found/created
            defaults={'status': 'pending'}
        )

        # Get all questions for this test
        questions = Question.objects.filter(test_id=test_id).order_by('question_number')

        if not questions.exists():
            return Response(
                {'error': 'No questions found for this test'},
                status=status.HTTP_400_BAD_REQUEST
            )

        uploaded_count = 0

        # Check if single answer sheet uploaded
        if 'answer_sheet' in request.FILES:
            # Single full answer sheet - extract individual question sections
            answer_sheet_file = request.FILES['answer_sheet']

            # Determine file extension from uploaded file
            file_ext = os.path.splitext(answer_sheet_file.name)[1] or '.jpg'
            if not file_ext:
                file_ext = '.jpg'

            # Ensure file read pointer is at start (guards against any prior reads)
            answer_sheet_file.seek(0)

            # Save uploaded file temporarily with correct extension
            with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext) as temp_file:
                for chunk in answer_sheet_file.chunks():
                    temp_file.write(chunk)
                temp_path = temp_file.name

            # Debug: log file identity so we can verify the correct file is processed
            temp_size = os.path.getsize(temp_path)
            with open(temp_path, 'rb') as f:
                file_hash = hashlib.md5(f.read()).hexdigest()[:12]
            print(f"📄 Upload: file='{answer_sheet_file.name}', size={temp_size}, "
                  f"hash={file_hash}, test={test.test_name}({test.grade}), "
                  f"student={student.roll_number}({student.grade}), temp={temp_path}",
                  flush=True)

            try:
                # Delete ALL old answer sheets for this submission before re-extracting.
                old_sheets = AnswerSheet.objects.filter(submission=submission)
                old_count = old_sheets.count()
                if old_count > 0:
                    old_sheets.delete()
                    print(f"🗑️ Deleted {old_count} old answer sheets for "
                          f"{student.roll_number} in {test.test_name}({test.grade})",
                          flush=True)

                # Initialize image processor
                processor = ImageProcessor()

                # Process answer sheet to extract question sections
                result = processor.process_answer_sheet(
                    temp_path,
                    num_questions=len(questions),
                    use_advanced=False  # Use simple extraction for now
                )

                # Check if processing failed
                if result.get('error'):
                    return Response(
                        {'error': f"Failed to process answer sheet: {result['error']}. If uploading PDF, make sure poppler is installed."},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                # Get extracted question images and ML tracking metadata
                question_images = result.get('question_images', [])
                quality_score = result.get('quality_score', 0.75)
                confidence_level = result.get('confidence_level', 'medium')
                extraction_method = result.get('extraction_method')
                ai_confidence = result.get('ai_confidence')
                ai_bbox = result.get('ai_bbox', [])
                is_flagged = result.get('is_flagged', False)
                num_questions_detected = result.get('num_questions_detected')

                if len(question_images) != len(questions):
                    # Extraction count mismatch — fall back to equal-split
                    print(f"⚠️ Extracted {len(question_images)} sections but expected "
                          f"{len(questions)}. Falling back to equal split.")

                    if not question_images:
                        import cv2 as cv2_fallback
                        processed_img = cv2_fallback.imread(temp_path) if not processor.is_pdf(temp_path) else None
                        if processed_img is None:
                            img_path, _ = processor.convert_pdf_to_image(temp_path)
                            if img_path:
                                processed_img = cv2_fallback.imread(img_path)
                                os.remove(img_path)

                        if processed_img is not None:
                            h = processed_img.shape[0]
                            section_h = h // len(questions)
                            question_images = [
                                processed_img[i * section_h:(i + 1) * section_h]
                                for i in range(len(questions))
                            ]

                    confidence_level = 'low'
                    extraction_method = 'equal_split'
                    is_flagged = True

                # Save ALL extracted images as fresh AnswerSheet records
                now = datetime.now()
                for idx, question in enumerate(questions):
                    # Per-question bbox (if YOLO provided them)
                    q_bbox = ai_bbox[idx] if idx < len(ai_bbox) else {}

                    if idx < len(question_images):
                        _, buffer = cv2.imencode('.jpg', question_images[idx])
                        image_bytes = buffer.tobytes()

                        AnswerSheet.objects.create(
                            submission=submission,
                            question=question,
                            image_data=image_bytes,
                            quality_score=quality_score,
                            confidence_level=confidence_level,
                            processed_at=now,
                            extraction_method=extraction_method,
                            ai_confidence=ai_confidence,
                            ai_bbox=[q_bbox] if q_bbox else [],
                            num_questions=num_questions_detected,
                            is_flagged=is_flagged,
                            flagged_at=now if is_flagged else None,
                        )

                        print(f"  ✅ Q{question.question_number}: saved to DB "
                              f"({len(image_bytes)} bytes, method={extraction_method})",
                              flush=True)
                    else:
                        AnswerSheet.objects.create(
                            submission=submission,
                            question=question,
                            quality_score=0.0,
                            confidence_level='low',
                            processed_at=now,
                            extraction_method=extraction_method,
                            is_flagged=True,
                            flagged_at=now,
                        )
                    uploaded_count += 1

            except Exception as e:
                # Detailed error logging
                import traceback
                print(f"Error processing answer sheet:")
                print(f"  Error type: {type(e).__name__}")
                print(f"  Error message: {str(e)}")
                print(f"  Traceback:")
                traceback.print_exc()

                return Response(
                    {'error': f'Failed to process answer sheet: {str(e)}'},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR
                )

            finally:
                # Clean up temporary file
                if os.path.exists(temp_path):
                    os.remove(temp_path)
        else:
            # Individual question files — also nuke old sheets first
            old_sheets = AnswerSheet.objects.filter(submission=submission)
            if old_sheets.exists():
                old_sheets.delete()

            for key in request.FILES:
                if key.startswith('question_'):
                    question_number = int(key.split('_')[1])
                    image_file = request.FILES[key]

                    try:
                        question = Question.objects.get(
                            test_id=test_id,
                            question_number=question_number
                        )

                        # Read uploaded file bytes directly into DB
                        image_bytes = image_file.read()

                        AnswerSheet.objects.create(
                            submission=submission,
                            question=question,
                            image_data=image_bytes,
                            quality_score=round(random.uniform(0.6, 1.0), 2),
                            confidence_level=random.choice(['high', 'medium']),
                            processed_at=datetime.now()
                        )
                        uploaded_count += 1
                    except Question.DoesNotExist:
                        continue

        if uploaded_count == 0:
            return Response(
                {'error': 'No valid answer sheets uploaded'},
                status=status.HTTP_400_BAD_REQUEST
            )

        submission.status = 'processed'
        submission.save()

        return Response({
            'message': f'Successfully uploaded {uploaded_count} answer sheet(s) for {student.name}',
            'submission_id': str(submission.submission_id),
            'student_name': student.name,
            'roll_number': student.roll_number
        })

    @action(detail=False, methods=['post'])
    def scan_class_pdf(self, request):
        """
        Step 1: Upload class PDF and scan for cover pages.
        Returns a preview of detected students with page ranges.
        Saves the PDF to a temp location for later processing.

        Required: test_id, class_pdf
        Returns: scan_id, total_pages, students[] with page ranges
        """
        from PyPDF2 import PdfReader
        from pdf2image import convert_from_path
        import pytesseract
        import re
        import uuid as uuid_mod
        from google.cloud import vision as gvision
        import io as _io

        from difflib import SequenceMatcher

        test_id = request.data.get('test_id')
        class_pdfs = request.FILES.getlist('class_pdf')
        erp_excel = request.FILES.get('erp_excel')

        if not test_id:
            return Response({'error': 'test_id is required'}, status=status.HTTP_400_BAD_REQUEST)
        if not class_pdfs:
            return Response({'error': 'class_pdf file(s) required'}, status=status.HTTP_400_BAD_REQUEST)

        from apps.tests.models import Test
        try:
            test = Test.objects.get(test_id=test_id)
        except Test.DoesNotExist:
            return Response({'error': 'Test not found'}, status=status.HTTP_404_NOT_FOUND)

        # Initialize Google Cloud Vision for ERP extraction
        vision_client = None
        try:
            from django.conf import settings as django_settings
            creds_path = getattr(django_settings, 'GOOGLE_APPLICATION_CREDENTIALS', None)
            if creds_path and os.path.exists(creds_path):
                os.environ['GOOGLE_APPLICATION_CREDENTIALS'] = creds_path
                vision_client = gvision.ImageAnnotatorClient()
                print("  Vision API initialized for ERP extraction", flush=True)
        except Exception as e:
            print(f"  Vision API not available, falling back to Tesseract: {e}", flush=True)

        # Save merged PDF with a scan_id so we can retrieve it in step 2
        scan_id = str(uuid_mod.uuid4())
        scan_dir = os.path.join(tempfile.gettempdir(), 'class_pdf_scans')
        os.makedirs(scan_dir, exist_ok=True)
        pdf_path = os.path.join(scan_dir, f'{scan_id}.pdf')

        if len(class_pdfs) == 1:
            # Single file — save directly
            with open(pdf_path, 'wb') as f:
                for chunk in class_pdfs[0].chunks():
                    f.write(chunk)
            print(f"Single PDF uploaded: {class_pdfs[0].name}", flush=True)
        else:
            # Multiple files — merge into one PDF
            from PyPDF2 import PdfWriter as MergeWriter
            merger = MergeWriter()
            temp_pdfs = []
            try:
                for pdf_file in class_pdfs:
                    tmp = tempfile.NamedTemporaryFile(delete=False, suffix='.pdf')
                    for chunk in pdf_file.chunks():
                        tmp.write(chunk)
                    tmp.close()
                    temp_pdfs.append(tmp.name)
                    merger.append(tmp.name)
                    print(f"  Merging: {pdf_file.name}", flush=True)
                with open(pdf_path, 'wb') as f:
                    merger.write(f)
                merger.close()
                print(f"Merged {len(class_pdfs)} PDFs into one", flush=True)
            finally:
                for tp in temp_pdfs:
                    if os.path.exists(tp):
                        os.remove(tp)

        # Parse ERP list from Excel/CSV if provided
        erp_pool = []
        if erp_excel:
            try:
                erp_filename = erp_excel.name.lower()

                # Helper: find the best ERP column from rows
                def extract_erps_from_rows(rows):
                    """Find column with most long-digit values (ERP column)."""
                    if not rows:
                        return []
                    # Score each column by how many values have 4+ digits
                    num_cols = max(len(r) for r in rows)
                    col_scores = [0] * num_cols
                    for row in rows:
                        for ci in range(min(len(row), num_cols)):
                            val = re.sub(r'[^\d]', '', str(row[ci] or ''))
                            if len(val) >= 4:
                                col_scores[ci] += 1
                    best_col = col_scores.index(max(col_scores))
                    print(f"    ERP column detected: index {best_col} (scores: {col_scores})", flush=True)
                    erps = []
                    for row in rows:
                        if best_col < len(row) and row[best_col] is not None:
                            val = re.sub(r'[^\d]', '', str(row[best_col]))
                            if len(val) >= 4:
                                erps.append(val)
                    return erps

                if erp_filename.endswith('.csv'):
                    import csv, io as csv_io
                    content = erp_excel.read().decode('utf-8', errors='ignore')
                    reader_csv = csv.reader(csv_io.StringIO(content))
                    all_rows = [row for row in reader_csv if row]
                    # Skip header row if first row has no long digit values
                    if all_rows:
                        first_digits = [re.sub(r'[^\d]', '', str(c)) for c in all_rows[0]]
                        if not any(len(d) >= 4 for d in first_digits):
                            all_rows = all_rows[1:]  # skip header
                    erp_pool = extract_erps_from_rows(all_rows)
                else:
                    import openpyxl
                    wb = openpyxl.load_workbook(erp_excel, read_only=True)
                    ws = wb.active
                    all_rows = []
                    for row in ws.iter_rows(values_only=True):
                        all_rows.append(list(row))
                    wb.close()
                    # Skip header
                    if all_rows:
                        first_digits = [re.sub(r'[^\d]', '', str(c or '')) for c in all_rows[0]]
                        if not any(len(d) >= 4 for d in first_digits):
                            all_rows = all_rows[1:]
                    erp_pool = extract_erps_from_rows(all_rows)
                # Remove duplicates while preserving order
                seen = set()
                unique_pool = []
                for e in erp_pool:
                    if e not in seen:
                        seen.add(e)
                        unique_pool.append(e)
                erp_pool = unique_pool
                print(f"  ERP pool loaded: {len(erp_pool)} ERPs from {erp_excel.name}", flush=True)
                print(f"  ERPs: {erp_pool}", flush=True)
            except Exception as e:
                print(f"  Failed to parse ERP Excel: {e}", flush=True)
                erp_pool = []

        # Track available ERPs for fuzzy matching (copy so we can remove matched ones)
        available_erps = list(erp_pool)

        try:
            reader = PdfReader(pdf_path)
            total_pages = len(reader.pages)
            print(f"Scan class PDF: {total_pages} pages, test={test.test_name}({test.grade})", flush=True)

            # Detect cover pages using multi-keyword OCR at 150 DPI
            print(f"  Scanning {total_pages} pages for cover pages...", flush=True)
            page_images = convert_from_path(pdf_path, dpi=150)

            cover_indices = []
            cover_thumbnails = {}  # page_idx -> PIL Image
            cover_erp_numbers = {}  # page_idx -> extracted ERP number

            for page_idx, page_img in enumerate(page_images):
                width, height = page_img.size
                # OCR top 35% for cover detection (wider crop catches more text)
                top_crop = page_img.crop((0, 0, width, int(height * 0.35)))
                text = pytesseract.image_to_string(top_crop)

                has_answer_sheet = bool(re.search(r'answer\s*sheet', text, re.IGNORECASE))
                has_erp = bool(re.search(r'ERP\s*Numb', text, re.IGNORECASE))
                has_orchids = bool(re.search(r'OR.?H.?IDS|OR.?CHIDS|ORCHID', text, re.IGNORECASE))
                has_student_name = bool(re.search(r'Student\s*Name', text, re.IGNORECASE))
                has_grade_section = bool(re.search(r'Grade.*Section', text, re.IGNORECASE))
                has_supplement = bool(re.search(r'Supplement', text, re.IGNORECASE))

                cover_signals = sum([has_answer_sheet, has_erp, has_orchids, has_student_name, has_grade_section, has_supplement])
                is_cover = has_answer_sheet or cover_signals >= 2

                if is_cover:
                    cover_indices.append(page_idx)
                    cover_thumbnails[page_idx] = page_img

                    erp_number = ''

                    # --- ERP extraction using Google Cloud Vision API ---
                    if vision_client:
                        try:
                            # Crop the ERP region: top 15-40% of page where ERP field lives
                            erp_crop = page_img.crop((0, int(height * 0.05), width, int(height * 0.35)))

                            # Convert crop to bytes at high quality
                            buf = _io.BytesIO()
                            erp_crop.save(buf, format='PNG')
                            content = buf.getvalue()

                            # Use document_text_detection (best for handwritten text)
                            image = gvision.Image(content=content)
                            response = vision_client.document_text_detection(image=image)
                            vision_text = response.full_text_annotation.text if response.full_text_annotation else ''

                            print(f"    Vision OCR (page {page_idx + 1}): {repr(vision_text[:200])}", flush=True)

                            # Extract ERP number from Vision text
                            erp_patterns = [
                                r'ERP\s*(?:Number|No\.?|Numb)[^\d]*(\d[\d\s\-\.]*\d)',
                                r'ERP[^\d]*(\d[\d\s\-\.]*\d)',
                                r'(?:Roll|Reg)\s*(?:Number|No\.?)[^\d]*(\d[\d\s\-\.]*\d)',
                            ]
                            for pattern in erp_patterns:
                                match = re.search(pattern, vision_text, re.IGNORECASE)
                                if match:
                                    erp_number = re.sub(r'[\s\-\.]', '', match.group(1)).strip()
                                    break

                            # If no pattern matched, look for a long digit sequence near "ERP"
                            if not erp_number:
                                # Find the line containing ERP
                                for line in vision_text.split('\n'):
                                    if re.search(r'ERP', line, re.IGNORECASE):
                                        digits = re.sub(r'[^\d]', '', line)
                                        if len(digits) >= 4:
                                            erp_number = digits
                                            break

                        except Exception as e:
                            print(f"    Vision API error for page {page_idx + 1}: {e}", flush=True)

                    # --- Fallback: pytesseract with digit-only mode ---
                    if not erp_number:
                        try:
                            # Crop ERP region and OCR with digit whitelist
                            erp_crop = page_img.crop((0, int(height * 0.05), width, int(height * 0.35)))
                            # Higher DPI via upscaling
                            erp_crop_large = erp_crop.resize(
                                (erp_crop.width * 2, erp_crop.height * 2),
                                PILImage.LANCZOS
                            )
                            tess_text = pytesseract.image_to_string(erp_crop_large)
                            # Find ERP line and extract digits
                            for line in tess_text.split('\n'):
                                if re.search(r'ERP', line, re.IGNORECASE):
                                    # Replace common OCR misreads
                                    cleaned = line
                                    for old, new in [('O', '0'), ('o', '0'), ('l', '1'),
                                                     ('I', '1'), ('S', '5'), ('s', '5'),
                                                     ('B', '8'), ('b', '6'), ('Z', '2'),
                                                     ('z', '2'), ('G', '6'), ('g', '9')]:
                                        cleaned = cleaned.replace(old, new)
                                    digits = re.sub(r'[^\d]', '', cleaned)
                                    if len(digits) >= 4:
                                        erp_number = digits
                                        break
                        except Exception as e:
                            print(f"    Tesseract fallback error for page {page_idx + 1}: {e}", flush=True)

                    # Fuzzy-match OCR result to the nearest unused ERP from the pool
                    matched_erp = erp_number
                    if available_erps and erp_number:
                        best_match = None
                        best_score = 0
                        for candidate in available_erps:
                            score = SequenceMatcher(None, erp_number, candidate).ratio()
                            if score > best_score:
                                best_score = score
                                best_match = candidate
                        if best_match and best_score >= 0.4:
                            matched_erp = best_match
                            available_erps.remove(best_match)
                            print(f"    Page {page_idx + 1}: OCR='{erp_number}' -> matched='{best_match}' "
                                  f"(score={best_score:.2f}, {len(available_erps)} remaining)", flush=True)
                        else:
                            print(f"    Page {page_idx + 1}: OCR='{erp_number}' -> no match "
                                  f"(best_score={best_score:.2f})", flush=True)
                    elif available_erps and not erp_number:
                        # No OCR result — assign next available ERP
                        matched_erp = available_erps.pop(0)
                        print(f"    Page {page_idx + 1}: OCR failed -> assigned '{matched_erp}' "
                              f"(first available, {len(available_erps)} remaining)", flush=True)

                    cover_erp_numbers[page_idx] = matched_erp
                    print(f"    Page {page_idx + 1}: COVER PAGE "
                          f"[AS={has_answer_sheet} ERP={has_erp} ORCH={has_orchids} SN={has_student_name} "
                          f"GS={has_grade_section} SUP={has_supplement}]"
                          f"{f' -> ERP: {matched_erp}' if matched_erp else ' -> ERP: (not detected)'}",
                          flush=True)

            # Save cover page thumbnails as JPEGs for preview
            thumb_dir = os.path.join(scan_dir, f'{scan_id}_thumbs')
            os.makedirs(thumb_dir, exist_ok=True)
            for page_idx, img in cover_thumbnails.items():
                # Resize to max 400px wide for thumbnail
                max_w = 400
                ratio = max_w / img.width
                thumb = img.resize((max_w, int(img.height * ratio)))
                thumb.save(os.path.join(thumb_dir, f'{page_idx}.jpg'), 'JPEG', quality=80)

            del page_images
            del cover_thumbnails

            if not cover_indices:
                os.remove(pdf_path)
                return Response({
                    'error': 'No cover pages detected. Could not find any pages with "Answer Sheet" template.'
                }, status=status.HTTP_400_BAD_REQUEST)

            # Build student preview list
            students_preview = []
            for i, cover_idx in enumerate(cover_indices):
                start_page = cover_idx
                end_page = cover_indices[i + 1] if i + 1 < len(cover_indices) else total_pages
                page_count = end_page - start_page
                students_preview.append({
                    'index': i,
                    'cover_page': start_page + 1,  # 1-indexed for display
                    'pages': f'{start_page + 1}-{end_page}',
                    'page_count': page_count,
                    'roll_number': cover_erp_numbers.get(cover_idx, ''),
                    'thumbnail_url': f'/api/uploads/scan-thumbnail/{scan_id}/{cover_idx}/',
                })

            print(f"  Found {len(cover_indices)} students", flush=True)

            return Response({
                'scan_id': scan_id,
                'total_pages': total_pages,
                'num_students': len(cover_indices),
                'students': students_preview,
            })

        except Exception as e:
            import traceback
            traceback.print_exc()
            if os.path.exists(pdf_path):
                os.remove(pdf_path)
            return Response(
                {'error': f'Failed to scan class PDF: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=False, methods=['post'])
    def process_class_pdf(self, request):
        """
        Step 2: Process a previously scanned class PDF.
        Teacher has reviewed the preview and provided roll numbers.

        Required: test_id, scan_id, students (JSON array with roll_number + page info)
        """
        from PyPDF2 import PdfReader, PdfWriter
        import json

        test_id = request.data.get('test_id')
        scan_id = request.data.get('scan_id')
        students_raw = request.data.get('students', '[]')

        if not test_id:
            return Response({'error': 'test_id is required'}, status=status.HTTP_400_BAD_REQUEST)
        if not scan_id:
            return Response({'error': 'scan_id is required'}, status=status.HTTP_400_BAD_REQUEST)

        # Parse students list
        try:
            if isinstance(students_raw, str):
                students_list = json.loads(students_raw)
            else:
                students_list = list(students_raw)
        except (json.JSONDecodeError, TypeError):
            return Response({'error': 'students must be a valid JSON array'}, status=status.HTTP_400_BAD_REQUEST)

        if not students_list:
            return Response({'error': 'No students provided'}, status=status.HTTP_400_BAD_REQUEST)

        # Find the saved PDF
        scan_dir = os.path.join(tempfile.gettempdir(), 'class_pdf_scans')
        pdf_path = os.path.join(scan_dir, f'{scan_id}.pdf')
        if not os.path.exists(pdf_path):
            return Response({'error': 'Scan not found. The PDF may have expired. Please re-upload.'}, status=status.HTTP_404_NOT_FOUND)

        from apps.tests.models import Test
        try:
            test = Test.objects.get(test_id=test_id)
        except Test.DoesNotExist:
            return Response({'error': 'Test not found'}, status=status.HTTP_404_NOT_FOUND)

        questions = Question.objects.filter(test_id=test_id).order_by('question_number')
        if not questions.exists():
            return Response({'error': 'No questions found for this test'}, status=status.HTTP_400_BAD_REQUEST)

        results = []
        temp_files = []

        try:
            reader = PdfReader(pdf_path)
            total_pages = len(reader.pages)
            processor = ImageProcessor()
            num_students = len(students_list)

            print(f"Processing class PDF: {total_pages} pages, {num_students} students, "
                  f"test={test.test_name}({test.grade})", flush=True)

            for i, student_info in enumerate(students_list):
                roll_number = str(student_info.get('roll_number', '')).strip()
                if not roll_number:
                    roll_number = f'unknown_{i + 1}'

                # Parse page range from "start-end" format
                pages_str = student_info.get('pages', '')
                try:
                    parts = pages_str.split('-')
                    start_page = int(parts[0]) - 1  # Convert to 0-indexed
                    end_page = int(parts[1])         # Already exclusive in 0-indexed
                except (ValueError, IndexError):
                    results.append({
                        'roll_number': roll_number,
                        'status': 'failed',
                        'error': f'Invalid page range: {pages_str}',
                    })
                    continue

                page_count = end_page - start_page

                print(f"  Student {i + 1}/{num_students}: roll={roll_number}, "
                      f"pages {start_page + 1}-{end_page} ({page_count} pages)", flush=True)

                # Extract answer pages (skip cover page at start_page)
                writer = PdfWriter()
                for page_num in range(start_page + 1, end_page):
                    writer.add_page(reader.pages[page_num])

                if not writer.pages:
                    results.append({
                        'roll_number': roll_number,
                        'student_name': roll_number,
                        'status': 'failed',
                        'error': 'No answer pages found (only cover page)',
                        'pages': f'{start_page + 1}-{end_page}',
                        'page_count': page_count,
                    })
                    continue

                student_pdf_path = tempfile.NamedTemporaryFile(delete=False, suffix='.pdf').name
                temp_files.append(student_pdf_path)
                with open(student_pdf_path, 'wb') as f:
                    writer.write(f)

                try:
                    student, created = Student.objects.get_or_create(
                        roll_number=roll_number,
                        grade=test.grade,
                        defaults={'name': f'Student {roll_number}'}
                    )
                    if created:
                        print(f"    Auto-created student: {student.name}", flush=True)

                    submission, _ = Submission.objects.get_or_create(
                        test_id=test_id,
                        student_id=student.student_id,
                        defaults={'status': 'pending'}
                    )

                    old_count = AnswerSheet.objects.filter(submission=submission).delete()[0]
                    if old_count > 0:
                        print(f"    Deleted {old_count} old answer sheets", flush=True)

                    result = processor.process_answer_sheet(
                        student_pdf_path,
                        num_questions=len(questions),
                        use_advanced=False
                    )

                    if result.get('error'):
                        results.append({
                            'roll_number': roll_number,
                            'student_name': student.name,
                            'status': 'failed',
                            'error': result['error'],
                            'pages': f'{start_page + 1}-{end_page}',
                            'page_count': page_count,
                        })
                        continue

                    question_images = result.get('question_images', [])
                    quality_score = result.get('quality_score', 0.75)
                    confidence_level = result.get('confidence_level', 'medium')
                    extraction_method = result.get('extraction_method')
                    ai_confidence = result.get('ai_confidence')
                    ai_bbox = result.get('ai_bbox', [])
                    is_flagged = result.get('is_flagged', False)
                    num_questions_detected = result.get('num_questions_detected')

                    if len(question_images) != len(questions):
                        print(f"    Extracted {len(question_images)} sections, "
                              f"expected {len(questions)}. Falling back to equal split.", flush=True)

                        if not question_images:
                            img_path, _ = processor.convert_pdf_to_image(student_pdf_path)
                            if img_path:
                                processed_img = cv2.imread(img_path)
                                os.remove(img_path)
                                if processed_img is not None:
                                    h = processed_img.shape[0]
                                    section_h = h // len(questions)
                                    question_images = [
                                        processed_img[j * section_h:(j + 1) * section_h]
                                        for j in range(len(questions))
                                    ]

                        confidence_level = 'low'
                        extraction_method = 'equal_split'
                        is_flagged = True

                    now = datetime.now()
                    for idx, question in enumerate(questions):
                        q_bbox = ai_bbox[idx] if idx < len(ai_bbox) else {}
                        if idx < len(question_images):
                            _, buffer = cv2.imencode('.jpg', question_images[idx])
                            AnswerSheet.objects.create(
                                submission=submission,
                                question=question,
                                image_data=buffer.tobytes(),
                                quality_score=quality_score,
                                confidence_level=confidence_level,
                                processed_at=now,
                                extraction_method=extraction_method,
                                ai_confidence=ai_confidence,
                                ai_bbox=[q_bbox] if q_bbox else [],
                                num_questions=num_questions_detected,
                                is_flagged=is_flagged,
                                flagged_at=now if is_flagged else None,
                            )
                        else:
                            AnswerSheet.objects.create(
                                submission=submission,
                                question=question,
                                quality_score=0.0,
                                confidence_level='low',
                                processed_at=now,
                                extraction_method=extraction_method,
                                is_flagged=True,
                                flagged_at=now,
                            )

                    submission.status = 'processed'
                    submission.save()

                    results.append({
                        'roll_number': roll_number,
                        'student_name': student.name,
                        'status': 'success',
                        'extraction_method': extraction_method,
                        'pages': f'{start_page + 1}-{end_page}',
                        'page_count': page_count,
                    })
                    print(f"    Processed successfully (method={extraction_method})", flush=True)

                except Exception as e:
                    import traceback
                    traceback.print_exc()
                    results.append({
                        'roll_number': roll_number,
                        'student_name': roll_number,
                        'status': 'failed',
                        'error': str(e),
                        'pages': f'{start_page + 1}-{end_page}',
                        'page_count': page_count,
                    })

        except Exception as e:
            import traceback
            traceback.print_exc()
            return Response(
                {'error': f'Failed to process class PDF: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
        finally:
            # Cleanup temp files (but keep the scan PDF for potential retry)
            for tf in temp_files:
                if os.path.exists(tf):
                    os.remove(tf)
            # Clean up the scanned PDF after processing
            if os.path.exists(pdf_path):
                os.remove(pdf_path)

        success_count = sum(1 for r in results if r['status'] == 'success')
        return Response({
            'total': len(results),
            'success': success_count,
            'failed': len(results) - success_count,
            'results': results,
        })


class AnswerSheetViewSet(viewsets.ModelViewSet):
    queryset = AnswerSheet.objects.all()
    serializer_class = AnswerSheetSerializer


def serve_scan_thumbnail(request, scan_id, page_idx):
    """Serve a cover page thumbnail from a class PDF scan."""
    scan_dir = os.path.join(tempfile.gettempdir(), 'class_pdf_scans')
    thumb_path = os.path.join(scan_dir, f'{scan_id}_thumbs', f'{page_idx}.jpg')
    if not os.path.exists(thumb_path):
        return HttpResponse(status=404)
    with open(thumb_path, 'rb') as f:
        return HttpResponse(f.read(), content_type='image/jpeg')


def serve_answer_image(request, answer_id):
    """Serve answer sheet image bytes directly from the database."""
    sheet = get_object_or_404(AnswerSheet, answer_id=answer_id)
    if not sheet.image_data:
        return HttpResponse(status=404)
    return HttpResponse(sheet.image_data, content_type='image/jpeg')


@api_view(['POST'])
def flag_answer_sheet(request):
    """
    Flag an answer sheet extraction as invalid for human review.
    Expects: { "answer_id": "uuid" }
    """
    answer_id = request.data.get('answer_id')
    if not answer_id:
        return Response(
            {'error': 'answer_id is required'},
            status=status.HTTP_400_BAD_REQUEST
        )

    sheet = get_object_or_404(AnswerSheet, answer_id=answer_id)
    sheet.is_flagged = True
    sheet.flagged_at = timezone.now()
    flag_reason = request.data.get('reason', '')
    if flag_reason:
        sheet.flag_reason = flag_reason
    sheet.save(update_fields=['is_flagged', 'flagged_at', 'flag_reason'])

    return Response({
        'message': 'Answer sheet flagged as invalid',
        'answer_id': str(sheet.answer_id),
        'flagged_at': sheet.flagged_at.isoformat(),
        'flag_reason': sheet.flag_reason,
    })


@api_view(['GET'])
def extraction_stats(request):
    """
    Return aggregate extraction statistics across all answer sheets.
    Optional query param: test_id (filter to a specific test)
    """
    qs = AnswerSheet.objects.all()

    test_id = request.query_params.get('test_id')
    if test_id:
        qs = qs.filter(submission__test_id=test_id)

    total = qs.count()

    # Count by extraction method
    method_counts = (
        qs.values('extraction_method')
        .annotate(count=Count('answer_id'))
        .order_by('extraction_method')
    )
    by_method = {
        item['extraction_method'] or 'unknown': item['count']
        for item in method_counts
    }

    flagged = qs.filter(is_flagged=True).count()

    return Response({
        'total': total,
        'by_method': by_method,
        'flagged': flagged,
        'unflagged': total - flagged,
    })
