from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view
from rest_framework.response import Response
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.db.models import Count, Q
from django.utils import timezone
from .models import Submission, AnswerSheet, AnswerKeyTemplate
from .serializers import SubmissionSerializer, AnswerSheetSerializer
from apps.tests.models import Question
from apps.students.models import Student
from django.conf import settings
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

                # Check if test has an answer key template
                template_boundaries = None
                try:
                    ak_template = AnswerKeyTemplate.objects.get(test_id=test_id)
                    if ak_template.boundaries:
                        template_boundaries = ak_template.boundaries
                        print(f"  Using answer key template ({len(template_boundaries)} boundaries)", flush=True)
                except AnswerKeyTemplate.DoesNotExist:
                    pass

                # Process answer sheet to extract question sections
                result = processor.process_answer_sheet(
                    temp_path,
                    num_questions=len(questions),
                    use_advanced=False,
                    template_boundaries=template_boundaries,
                )

                # Check if processing failed
                if result.get('error'):
                    return Response(
                        {'error': f"Failed to process answer sheet: {result['error']}. If uploading PDF, make sure poppler is installed."},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                # Read full page image for YOLO training data
                full_page_bytes = None
                try:
                    if processor.is_pdf(temp_path):
                        img_path_fp, _ = processor.convert_pdf_to_image(temp_path)
                        if img_path_fp:
                            full_img = cv2.imread(img_path_fp)
                            if full_img is not None:
                                _, fp_buf = cv2.imencode('.jpg', full_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
                                full_page_bytes = fp_buf.tobytes()
                            os.remove(img_path_fp)
                    else:
                        full_img = cv2.imread(temp_path)
                        if full_img is not None:
                            _, fp_buf = cv2.imencode('.jpg', full_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
                            full_page_bytes = fp_buf.tobytes()
                except Exception as e:
                    print(f"⚠️ Could not save full page image: {e}", flush=True)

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
                            full_page_image=full_page_bytes,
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
                            full_page_image=full_page_bytes,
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
                    content = erp_excel.read().decode('utf-8-sig', errors='ignore')
                    reader_csv = csv.reader(csv_io.StringIO(content, newline=''))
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

            # Check if test has an answer key template
            template_boundaries = None
            try:
                ak_template = AnswerKeyTemplate.objects.get(test_id=test_id)
                if ak_template.boundaries:
                    template_boundaries = ak_template.boundaries
                    print(f"  Using answer key template ({len(template_boundaries)} boundaries)", flush=True)
            except AnswerKeyTemplate.DoesNotExist:
                pass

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
                        use_advanced=False,
                        template_boundaries=template_boundaries,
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

                    # Read full page image for YOLO training
                    bulk_full_page_bytes = None
                    try:
                        if processor.is_pdf(student_pdf_path):
                            fp_path, _ = processor.convert_pdf_to_image(student_pdf_path)
                            if fp_path:
                                fp_img = cv2.imread(fp_path)
                                if fp_img is not None:
                                    _, fp_buf = cv2.imencode('.jpg', fp_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
                                    bulk_full_page_bytes = fp_buf.tobytes()
                                os.remove(fp_path)
                        else:
                            fp_img = cv2.imread(student_pdf_path)
                            if fp_img is not None:
                                _, fp_buf = cv2.imencode('.jpg', fp_img, [cv2.IMWRITE_JPEG_QUALITY, 85])
                                bulk_full_page_bytes = fp_buf.tobytes()
                    except Exception as e:
                        print(f"    ⚠️ Could not save full page: {e}", flush=True)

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
                                full_page_image=bulk_full_page_bytes,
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
                                full_page_image=bulk_full_page_bytes,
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


@api_view(['POST'])
def upload_answer_key(request):
    """
    Upload an answer key PDF for a test. Converts to images and returns preview.
    Expects: test_id, answer_key (PDF file)
    Returns: template_id, page_count, page_urls
    """
    from pdf2image import convert_from_path

    test_id = request.data.get('test_id')
    answer_key_file = request.FILES.get('answer_key')

    if not test_id:
        return Response({'error': 'test_id is required'}, status=status.HTTP_400_BAD_REQUEST)
    if not answer_key_file:
        return Response({'error': 'answer_key PDF file is required'}, status=status.HTTP_400_BAD_REQUEST)

    from apps.tests.models import Test
    try:
        test = Test.objects.get(test_id=test_id)
    except Test.DoesNotExist:
        return Response({'error': 'Test not found'}, status=status.HTTP_404_NOT_FOUND)

    # Read the PDF bytes
    pdf_bytes = answer_key_file.read()

    # Save to temp file for image conversion
    with tempfile.NamedTemporaryFile(delete=False, suffix='.pdf') as tmp:
        tmp.write(pdf_bytes)
        tmp_path = tmp.name

    try:
        # Convert PDF pages to images at 200 DPI for preview
        pages = convert_from_path(tmp_path, dpi=200)
        page_count = len(pages)

        # Create or update the template
        template, created = AnswerKeyTemplate.objects.update_or_create(
            test=test,
            defaults={
                'pdf_file': pdf_bytes,
                'page_count': page_count,
                'boundaries': [],
            }
        )

        # Save page images for preview
        preview_dir = os.path.join(tempfile.gettempdir(), 'answer_key_previews')
        os.makedirs(preview_dir, exist_ok=True)
        template_dir = os.path.join(preview_dir, str(template.template_id))
        os.makedirs(template_dir, exist_ok=True)

        page_urls = []
        for i, page in enumerate(pages):
            page_path = os.path.join(template_dir, f'{i}.jpg')
            page.save(page_path, 'JPEG', quality=90)
            page_urls.append(f'/api/uploads/answer-key/{test_id}/preview/{i}/')

        print(f"Answer key uploaded: test={test.test_name}, pages={page_count}, "
              f"template_id={template.template_id}", flush=True)

        return Response({
            'template_id': str(template.template_id),
            'page_count': page_count,
            'page_urls': page_urls,
        })

    except Exception as e:
        import traceback
        traceback.print_exc()
        return Response(
            {'error': f'Failed to process answer key: {str(e)}'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


@api_view(['POST'])
def save_answer_key_boundaries(request):
    """
    Save teacher-marked question boundaries for an answer key.
    Expects: test_id, boundaries (JSON array)
    boundaries format: [{"question": 1, "start_y": 0.0, "end_y": 0.18}, ...]
    Y values are percentages (0.0 = top, 1.0 = bottom) relative to total stitched height.
    """
    test_id = request.data.get('test_id')
    boundaries = request.data.get('boundaries', [])

    if not test_id:
        return Response({'error': 'test_id is required'}, status=status.HTTP_400_BAD_REQUEST)
    if not boundaries:
        return Response({'error': 'boundaries array is required'}, status=status.HTTP_400_BAD_REQUEST)

    try:
        template = AnswerKeyTemplate.objects.get(test_id=test_id)
    except AnswerKeyTemplate.DoesNotExist:
        return Response({'error': 'Answer key not found for this test. Upload an answer key first.'},
                        status=status.HTTP_404_NOT_FOUND)

    # Validate boundaries
    for b in boundaries:
        if 'question' not in b or 'start_y' not in b or 'end_y' not in b:
            return Response(
                {'error': 'Each boundary must have question, start_y, and end_y'},
                status=status.HTTP_400_BAD_REQUEST
            )

    # Sort boundaries by start_y
    boundaries = sorted(boundaries, key=lambda b: b['start_y'])

    template.boundaries = boundaries
    template.save(update_fields=['boundaries'])

    print(f"Answer key boundaries saved: test_id={test_id}, "
          f"{len(boundaries)} boundaries", flush=True)

    return Response({
        'message': f'Saved {len(boundaries)} question boundaries',
        'template_id': str(template.template_id),
        'boundaries': boundaries,
    })


def serve_answer_key_preview(request, test_id, page_idx):
    """Serve answer key page image for preview in the frontend."""
    try:
        template = AnswerKeyTemplate.objects.get(test_id=test_id)
    except AnswerKeyTemplate.DoesNotExist:
        return HttpResponse(status=404)

    preview_dir = os.path.join(tempfile.gettempdir(), 'answer_key_previews')
    page_path = os.path.join(preview_dir, str(template.template_id), f'{page_idx}.jpg')

    if not os.path.exists(page_path):
        # Regenerate from stored PDF
        with tempfile.NamedTemporaryFile(delete=False, suffix='.pdf') as tmp:
            tmp.write(bytes(template.pdf_file))
            tmp_path = tmp.name
        try:
            from pdf2image import convert_from_path
            pages = convert_from_path(tmp_path, dpi=200)
            if page_idx < len(pages):
                template_dir = os.path.join(preview_dir, str(template.template_id))
                os.makedirs(template_dir, exist_ok=True)
                page_path = os.path.join(template_dir, f'{page_idx}.jpg')
                pages[page_idx].save(page_path, 'JPEG', quality=90)
            else:
                return HttpResponse(status=404)
        finally:
            os.remove(tmp_path)

    with open(page_path, 'rb') as f:
        return HttpResponse(f.read(), content_type='image/jpeg')


@api_view(['GET'])
def get_answer_key_info(request, test_id):
    """Get answer key template info for a test (boundaries, page count, etc.)."""
    try:
        template = AnswerKeyTemplate.objects.get(test_id=test_id)
    except AnswerKeyTemplate.DoesNotExist:
        return Response({'exists': False})

    page_urls = [f'/api/uploads/answer-key/{test_id}/preview/{i}/'
                 for i in range(template.page_count)]

    return Response({
        'exists': True,
        'template_id': str(template.template_id),
        'page_count': template.page_count,
        'boundaries': template.boundaries,
        'page_urls': page_urls,
        'created_at': template.created_at.isoformat(),
    })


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


def serve_full_page_image(request, answer_id):
    """Serve the full page image (pre-split) for YOLO training annotation."""
    sheet = get_object_or_404(AnswerSheet, answer_id=answer_id)
    if not sheet.full_page_image:
        return HttpResponse(status=404)
    return HttpResponse(sheet.full_page_image, content_type='image/jpeg')


@api_view(['GET'])
def export_training_data(request):
    """
    Export training dataset for YOLO model from flagged/unflagged answer sheets.

    Query params:
        test_id: (optional) filter to specific test
        format: 'summary' (default) or 'full'

    Returns:
        - positive_samples: non-flagged answers with valid bboxes (good detections)
        - negative_samples: flagged answers (bad detections for correction)
        - stats: counts by category
        - flag_categories: breakdown of flag reasons
    """
    qs = AnswerSheet.objects.select_related(
        'submission__test', 'submission__student', 'question'
    ).all()

    test_id = request.query_params.get('test_id')
    if test_id:
        qs = qs.filter(submission__test_id=test_id)

    # Only include sheets that have full page images (needed for re-annotation)
    has_full_page = qs.exclude(full_page_image=None).exclude(full_page_image=b'')

    # Positive samples: graded successfully without flagging, have bbox data
    positive_qs = has_full_page.filter(is_flagged=False).exclude(ai_bbox=[])
    # Negative samples: flagged by teacher or system
    negative_qs = has_full_page.filter(is_flagged=True)
    # All with full page (for general annotation)
    all_with_page = has_full_page

    fmt = request.query_params.get('format', 'summary')

    # Flag reason categories
    flag_reasons = {}
    for sheet in negative_qs:
        reason = sheet.flag_reason.strip() if sheet.flag_reason else 'Unspecified'
        flag_reasons[reason] = flag_reasons.get(reason, 0) + 1

    # Extraction method breakdown
    method_breakdown = {}
    for sheet in all_with_page:
        method = sheet.extraction_method or 'unknown'
        method_breakdown[method] = method_breakdown.get(method, 0) + 1

    response_data = {
        'stats': {
            'total_with_full_page': all_with_page.count(),
            'positive_samples': positive_qs.count(),
            'negative_samples': negative_qs.count(),
            'total_answer_sheets': qs.count(),
            'by_extraction_method': method_breakdown,
        },
        'flag_categories': flag_reasons,
        'data_quality': {
            'has_bbox': qs.exclude(ai_bbox=[]).count(),
            'has_full_page': all_with_page.count(),
            'ready_for_training': positive_qs.count() + negative_qs.count(),
        },
    }

    if fmt == 'full':
        # Include sample details for inspection
        positive_list = []
        for sheet in positive_qs[:100]:
            positive_list.append({
                'answer_id': str(sheet.answer_id),
                'test_name': sheet.submission.test.test_name,
                'student_roll': sheet.submission.student.roll_number,
                'question_number': sheet.question.question_number,
                'extraction_method': sheet.extraction_method,
                'ai_confidence': sheet.ai_confidence,
                'ai_bbox': sheet.ai_bbox,
                'num_questions': sheet.num_questions,
                'full_page_url': f'/api/uploads/full-page-image/{sheet.answer_id}/',
                'snippet_url': f'/api/uploads/answer-image/{sheet.answer_id}/',
            })

        negative_list = []
        for sheet in negative_qs[:100]:
            negative_list.append({
                'answer_id': str(sheet.answer_id),
                'test_name': sheet.submission.test.test_name,
                'student_roll': sheet.submission.student.roll_number,
                'question_number': sheet.question.question_number,
                'extraction_method': sheet.extraction_method,
                'ai_confidence': sheet.ai_confidence,
                'ai_bbox': sheet.ai_bbox,
                'flag_reason': sheet.flag_reason,
                'flagged_at': sheet.flagged_at.isoformat() if sheet.flagged_at else None,
                'full_page_url': f'/api/uploads/full-page-image/{sheet.answer_id}/',
                'snippet_url': f'/api/uploads/answer-image/{sheet.answer_id}/',
            })

        response_data['positive_samples'] = positive_list
        response_data['negative_samples'] = negative_list

    return Response(response_data)


@api_view(['POST'])
def build_yolo_dataset(request):
    """
    Build a YOLO-format dataset on disk from the training data in the database.

    Exports full-page images + YOLO label files to a specified output directory.
    Positive samples get labels from ai_bbox; negative samples are excluded or
    placed in a separate directory for manual re-annotation.

    Request body:
        output_dir: (optional) where to save, defaults to backend/training_data/
        test_id: (optional) filter to specific test
        val_split: (optional) validation split ratio, default 0.2

    Returns: { message, stats, output_dir }
    """
    output_dir = request.data.get('output_dir',
        os.path.join(settings.BASE_DIR, 'training_data'))
    test_id = request.data.get('test_id')
    val_split = float(request.data.get('val_split', 0.2))

    qs = AnswerSheet.objects.select_related(
        'submission__test', 'question'
    ).exclude(full_page_image=None).exclude(full_page_image=b'')

    if test_id:
        qs = qs.filter(submission__test_id=test_id)

    # Group by submission (one full page per submission)
    # We need unique full page images — group by (submission, question=Q1) to avoid duplicates
    seen_submissions = set()
    samples = []

    for sheet in qs.order_by('submission_id', 'question__question_number'):
        sub_id = str(sheet.submission_id)
        if sub_id in seen_submissions:
            continue
        seen_submissions.add(sub_id)

        # Get all answer sheets for this submission to build complete bbox labels
        sibling_sheets = AnswerSheet.objects.filter(
            submission_id=sheet.submission_id
        ).order_by('question__question_number')

        bboxes = []
        any_flagged = False
        for sib in sibling_sheets:
            if sib.is_flagged:
                any_flagged = True
            if sib.ai_bbox:
                for bbox in sib.ai_bbox:
                    bboxes.append({
                        'q': bbox.get('q', sib.question.question_number),
                        'x': bbox.get('x', 0),
                        'y': bbox.get('y', 0),
                        'w': bbox.get('w', 0),
                        'h': bbox.get('h', 0),
                    })

        samples.append({
            'submission_id': sub_id,
            'full_page_image': sheet.full_page_image,
            'bboxes': bboxes,
            'is_negative': any_flagged,
            'num_questions': sheet.submission.test.total_questions,
        })

    if not samples:
        return Response({
            'message': 'No training data available (no full page images found)',
            'stats': {'total': 0},
        })

    # Shuffle and split
    import random as rng
    rng.shuffle(samples)
    split_idx = max(1, int(len(samples) * (1 - val_split)))
    train_samples = samples[:split_idx]
    val_samples = samples[split_idx:]

    # Create directory structure
    for subset in ['train', 'val']:
        os.makedirs(os.path.join(output_dir, 'images', subset), exist_ok=True)
        os.makedirs(os.path.join(output_dir, 'labels', subset), exist_ok=True)
    os.makedirs(os.path.join(output_dir, 'negative'), exist_ok=True)

    stats = {'train': 0, 'val': 0, 'negative': 0, 'skipped': 0}

    def save_sample(sample, subset):
        sid = sample['submission_id'][:8]
        img_name = f"img_{sid}.jpg"

        # Save full page image
        img_path = os.path.join(output_dir, 'images', subset, img_name)
        with open(img_path, 'wb') as f:
            f.write(bytes(sample['full_page_image']))

        # Get image dimensions for YOLO normalization
        img = cv2.imread(img_path)
        if img is None:
            stats['skipped'] += 1
            return
        h, w = img.shape[:2]

        if sample['is_negative']:
            # Move to negative dir for manual re-annotation
            neg_path = os.path.join(output_dir, 'negative', img_name)
            os.rename(img_path, neg_path)
            stats['negative'] += 1
            return

        # Write YOLO label file
        label_name = f"img_{sid}.txt"
        label_path = os.path.join(output_dir, 'labels', subset, label_name)

        with open(label_path, 'w') as f:
            for bbox in sample['bboxes']:
                # Convert to YOLO format: class x_center y_center width height (normalized 0-1)
                bx = bbox['x']
                by = bbox['y']
                bw = bbox['w']
                bh = bbox['h']

                x_center = (bx + bw / 2) / w
                y_center = (by + bh / 2) / h
                norm_w = bw / w
                norm_h = bh / h

                # Clamp to [0, 1]
                x_center = max(0, min(1, x_center))
                y_center = max(0, min(1, y_center))
                norm_w = max(0, min(1, norm_w))
                norm_h = max(0, min(1, norm_h))

                class_id = bbox.get('q', 1) - 1  # 0-indexed class
                f.write(f"{class_id} {x_center:.6f} {y_center:.6f} {norm_w:.6f} {norm_h:.6f}\n")

        stats[subset] += 1

    for s in train_samples:
        save_sample(s, 'train')
    for s in val_samples:
        save_sample(s, 'val')

    # Write data.yaml for YOLO training
    max_questions = max((s['num_questions'] for s in samples), default=5)
    classes = [f"Q{i+1}" for i in range(max_questions)]

    yaml_path = os.path.join(output_dir, 'data.yaml')
    with open(yaml_path, 'w') as f:
        f.write(f"path: {output_dir}\n")
        f.write(f"train: images/train\n")
        f.write(f"val: images/val\n")
        f.write(f"nc: {len(classes)}\n")
        f.write(f"names: {classes}\n")

    # Write classes.txt
    with open(os.path.join(output_dir, 'classes.txt'), 'w') as f:
        for cls in classes:
            f.write(f"{cls}\n")

    return Response({
        'message': 'YOLO dataset built successfully',
        'stats': stats,
        'output_dir': output_dir,
        'yaml_path': yaml_path,
        'classes': classes,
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


@api_view(['GET'])
def precision_metrics(request):
    """
    Compute precision metrics for answer sheet extraction.
    Precision = correct extractions / total extractions
    A "correct" extraction is one that is NOT flagged.

    Optional query param: test_id (filter to a specific test)
    Returns per-grade, per-question, per-method breakdowns and overall precision.
    """
    qs = AnswerSheet.objects.select_related(
        'submission__test', 'submission__student', 'question'
    ).all()

    test_id = request.query_params.get('test_id')
    if test_id:
        qs = qs.filter(submission__test_id=test_id)

    total = qs.count()
    if total == 0:
        return Response({
            'overall': {'total': 0, 'correct': 0, 'wrong': 0, 'precision': 0},
            'by_grade': [],
            'by_question': [],
            'by_method': [],
            'by_flag_reason': [],
            'manual_correction': [],
        })

    flagged = qs.filter(is_flagged=True).count()
    correct = total - flagged

    # Per-grade breakdown
    grade_data = {}
    for sheet in qs:
        grade = sheet.submission.test.grade
        if grade not in grade_data:
            grade_data[grade] = {'total': 0, 'flagged': 0}
        grade_data[grade]['total'] += 1
        if sheet.is_flagged:
            grade_data[grade]['flagged'] += 1

    by_grade = []
    for grade, data in sorted(grade_data.items()):
        g_correct = data['total'] - data['flagged']
        by_grade.append({
            'grade': grade,
            'total': data['total'],
            'correct': g_correct,
            'wrong': data['flagged'],
            'precision': round(g_correct / data['total'] * 100, 1) if data['total'] > 0 else 0,
        })

    # Per-question breakdown
    question_data = {}
    for sheet in qs:
        q_num = sheet.question.question_number
        if q_num not in question_data:
            question_data[q_num] = {'total': 0, 'flagged': 0}
        question_data[q_num]['total'] += 1
        if sheet.is_flagged:
            question_data[q_num]['flagged'] += 1

    by_question = []
    for q_num, data in sorted(question_data.items()):
        q_correct = data['total'] - data['flagged']
        by_question.append({
            'question': f'Q{q_num}',
            'total': data['total'],
            'correct': q_correct,
            'wrong': data['flagged'],
            'precision': round(q_correct / data['total'] * 100, 1) if data['total'] > 0 else 0,
            'fail_rate': round(data['flagged'] / data['total'] * 100, 1) if data['total'] > 0 else 0,
        })

    # Per-method breakdown
    method_data = {}
    for sheet in qs:
        method = sheet.extraction_method or 'unknown'
        if method not in method_data:
            method_data[method] = {'total': 0, 'flagged': 0}
        method_data[method]['total'] += 1
        if sheet.is_flagged:
            method_data[method]['flagged'] += 1

    by_method = []
    for method, data in sorted(method_data.items()):
        m_correct = data['total'] - data['flagged']
        by_method.append({
            'method': method,
            'total': data['total'],
            'correct': m_correct,
            'wrong': data['flagged'],
            'precision': round(m_correct / data['total'] * 100, 1) if data['total'] > 0 else 0,
            'fail_rate': round(data['flagged'] / data['total'] * 100, 1) if data['total'] > 0 else 0,
        })

    # Flag reason distribution
    flagged_sheets = qs.filter(is_flagged=True)
    reason_counts = {}
    for sheet in flagged_sheets:
        reason = sheet.flag_reason.strip() if sheet.flag_reason else 'Unspecified'
        reason_counts[reason] = reason_counts.get(reason, 0) + 1

    by_flag_reason = [
        {'reason': reason, 'count': count, 'percentage': round(count / flagged * 100, 1) if flagged > 0 else 0}
        for reason, count in sorted(reason_counts.items(), key=lambda x: -x[1])
    ]

    # Manual correction load (per-grade: how many students need manual correction)
    student_flags = {}
    for sheet in qs:
        key = (sheet.submission.test.grade, str(sheet.submission.student.student_id))
        if key not in student_flags:
            student_flags[key] = {'grade': sheet.submission.test.grade, 'has_flag': False}
        if sheet.is_flagged:
            student_flags[key]['has_flag'] = True

    manual_data = {}
    for key, data in student_flags.items():
        grade = data['grade']
        if grade not in manual_data:
            manual_data[grade] = {'total_students': 0, 'need_correction': 0}
        manual_data[grade]['total_students'] += 1
        if data['has_flag']:
            manual_data[grade]['need_correction'] += 1

    manual_correction = []
    for grade, data in sorted(manual_data.items()):
        fully_auto = data['total_students'] - data['need_correction']
        manual_correction.append({
            'grade': grade,
            'total_students': data['total_students'],
            'need_correction': data['need_correction'],
            'fully_auto': fully_auto,
            'manual_pct': round(data['need_correction'] / data['total_students'] * 100, 1) if data['total_students'] > 0 else 0,
        })

    return Response({
        'overall': {
            'total': total,
            'correct': correct,
            'wrong': flagged,
            'precision': round(correct / total * 100, 1) if total > 0 else 0,
        },
        'by_grade': by_grade,
        'by_question': by_question,
        'by_method': by_method,
        'by_flag_reason': by_flag_reason,
        'manual_correction': manual_correction,
    })
