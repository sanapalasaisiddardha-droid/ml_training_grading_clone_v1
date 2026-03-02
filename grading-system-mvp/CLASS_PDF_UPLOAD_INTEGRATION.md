# Class PDF Upload Integration Plan

## Overview

Currently, teachers upload **one PDF per student**. This feature adds a new flow where the teacher uploads **one PDF for the entire class**, and the system splits it into individual student PDFs, then processes each through the existing extraction pipeline.

---

## Current Upload Flow

```
Teacher selects a student → uploads their PDF
  │
  ▼
POST /api/uploads/submissions/upload_answers/
Body: { test_id, roll_number, answer_sheet: <one student PDF> }
  │
  ▼
ImageProcessor.process_answer_sheet() → extracts question images
  │
  ▼
Saves AnswerSheet records per question
```

Teacher repeats this **N times** for N students. Tedious.

---

## New Flow: Class PDF Upload

```
Teacher uploads ONE class PDF + specifies splitting config
  │
  ▼
POST /api/uploads/submissions/upload_class_pdf/
Body: { test_id, class_pdf: <entire class PDF>, ...splitting params }
  │
  ▼
Backend: Your script splits class PDF → N individual student PDFs
  │
  ▼
For each student PDF:
  └── Existing upload_answers() logic
      ├── ImageProcessor extracts question images
      ├── Creates Submission + AnswerSheet records
      └── Tracks success/failure
  │
  ▼
Response: { total: 30, success: 28, failed: 2, details: [...] }
```

---

## Backend Changes

### 1. New file: `apps/uploads/class_pdf_splitter.py`

Wrap your existing script here. The interface should look something like:

```python
class ClassPdfSplitter:
    """
    Splits a class PDF into individual student PDFs.
    Wraps the external splitting script.
    """

    def split(self, pdf_path, **kwargs):
        """
        Split a class PDF into individual student PDFs.

        Args:
            pdf_path: Path to the uploaded class PDF
            **kwargs: Splitting parameters from your script
                      (e.g., pages_per_student, roll_numbers, etc.)

        Returns:
            list of dict: [
                {
                    'roll_number': '001',
                    'pdf_path': '/tmp/student_001.pdf',
                    'page_range': (1, 2),        # pages in original PDF
                    'student_name': 'Alice',      # if detected
                },
                ...
            ]
        """
        # Your script logic here
        pass

    def cleanup(self, split_results):
        """Remove temporary split PDF files after processing."""
        for result in split_results:
            if os.path.exists(result['pdf_path']):
                os.remove(result['pdf_path'])
```

**Note:** Adapt the interface above to match your actual script's inputs/outputs. The key contract is:
- Input: class PDF path + config
- Output: list of `{roll_number, pdf_path}` dicts

### 2. Modify: `apps/uploads/views.py`

Add a new action to `SubmissionViewSet`:

```python
@action(detail=False, methods=['post'])
def upload_class_pdf(self, request):
    """
    Upload a single PDF containing the entire class's answer sheets.
    Splits into individual student PDFs and processes each.

    Required params:
        - test_id: UUID of the test
        - class_pdf: The uploaded PDF file

    Additional params (depends on your script):
        - pages_per_student: int (if fixed-page splitting)
        - roll_numbers: JSON list (if teacher specifies order)
        - ... (other params your script needs)

    Returns:
        {
            "total": 30,
            "success": 28,
            "failed": 2,
            "results": [
                {"roll_number": "001", "status": "success"},
                {"roll_number": "002", "status": "success"},
                {"roll_number": "003", "status": "failed", "error": "extraction failed"},
                ...
            ]
        }
    """
    # 1. Validate inputs
    test_id = request.data.get('test_id')
    class_pdf = request.FILES.get('class_pdf')
    # ... get splitting params from request.data

    # 2. Validate test exists
    test = Test.objects.get(test_id=test_id)
    questions = test.questions.all().order_by('question_number')
    num_questions = questions.count()

    # 3. Save uploaded class PDF to temp file
    temp_pdf = tempfile.NamedTemporaryFile(delete=False, suffix='.pdf')
    for chunk in class_pdf.chunks():
        temp_pdf.write(chunk)
    temp_pdf.close()

    # 4. Split using your script
    splitter = ClassPdfSplitter()
    split_results = splitter.split(temp_pdf.name, **splitting_params)

    # 5. Process each student PDF through existing pipeline
    results = []
    processor = ImageProcessor()

    for student_pdf in split_results:
        roll_number = student_pdf['roll_number']
        pdf_path = student_pdf['pdf_path']

        try:
            # Get or create student
            student, _ = Student.objects.get_or_create(
                roll_number=roll_number,
                grade=test.grade,
                defaults={'name': student_pdf.get('student_name', f'Student {roll_number}')}
            )

            # Get or create submission
            submission, _ = Submission.objects.get_or_create(
                test=test, student=student
            )

            # Delete old answer sheets
            AnswerSheet.objects.filter(submission=submission).delete()

            # Process through existing ImageProcessor
            result = processor.process_answer_sheet(pdf_path, num_questions)
            question_images = result.get('question_images', [])

            # Save answer sheets (same logic as existing upload_answers)
            for idx, question in enumerate(questions):
                if idx < len(question_images):
                    _, buffer = cv2.imencode('.jpg', question_images[idx])
                    AnswerSheet.objects.create(
                        submission=submission,
                        question=question,
                        image_data=buffer.tobytes(),
                        quality_score=result.get('quality_score', 0.85),
                        confidence_level=result.get('confidence_level', 'high'),
                        extraction_method=result.get('extraction_method'),
                        is_flagged=result.get('is_flagged', False),
                    )

            results.append({'roll_number': roll_number, 'status': 'success'})

        except Exception as e:
            results.append({'roll_number': roll_number, 'status': 'failed', 'error': str(e)})

    # 6. Cleanup temp files
    os.remove(temp_pdf.name)
    splitter.cleanup(split_results)

    # 7. Return summary
    success_count = sum(1 for r in results if r['status'] == 'success')
    return Response({
        'total': len(results),
        'success': success_count,
        'failed': len(results) - success_count,
        'results': results,
    })
```

### 3. Modify: `apps/uploads/urls.py`

No change needed — the `@action` decorator on `SubmissionViewSet` auto-registers the route:

```
POST /api/uploads/submissions/upload_class_pdf/
```

---

## Frontend Changes

### 4. Modify: `src/services/api.js`

Add new API method:

```javascript
// Class PDF upload
uploadClassPdf: async (formData) => {
    const response = await api.post(
        '/uploads/submissions/upload_class_pdf/',
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
    );
    return response.data;
},
```

### 5. Modify: `src/pages/UploadAnswers.js`

Add a toggle between "Individual PDFs" and "Class PDF" upload modes.

**New state variables:**
```javascript
const [uploadMode, setUploadMode] = useState('individual'); // 'individual' | 'class'
const [classPdfFile, setClassPdfFile] = useState(null);
const [pagesPerStudent, setPagesPerStudent] = useState(2);
const [classPdfUploading, setClassPdfUploading] = useState(false);
const [uploadResults, setUploadResults] = useState(null);
// ... other params your script needs
```

**New UI sections:**

```
┌─────────────────────────────────────────────────┐
│  Upload Mode:  [Individual PDFs]  [Class PDF]   │
├─────────────────────────────────────────────────┤
│                                                   │
│  When "Individual PDFs" selected:                │
│    (existing upload zone — no changes)            │
│                                                   │
│  When "Class PDF" selected:                      │
│    ┌─────────────────────────────────────┐       │
│    │  Drop class PDF here or click       │       │
│    │  (accepts single PDF file)          │       │
│    └─────────────────────────────────────┘       │
│                                                   │
│    Pages per student: [ 2 ]                      │
│    (or other params your script needs)           │
│                                                   │
│    Student Order (auto-filled from grade):       │
│    ┌────────────────────────────────────┐        │
│    │ 1. 001 - Alice Smith              │        │
│    │ 2. 002 - Bob Johnson              │        │
│    │ 3. 003 - Charlie Brown            │        │
│    │ ...                                │        │
│    └────────────────────────────────────┘        │
│                                                   │
│    Total pages in PDF: 60                        │
│    Students to process: 30 (60 ÷ 2)             │
│                                                   │
│    [ Upload & Process ]                          │
│                                                   │
├─────────────────────────────────────────────────┤
│  After upload — Results:                         │
│    ✓ 001 - Alice Smith     — success             │
│    ✓ 002 - Bob Johnson     — success             │
│    ✗ 003 - Charlie Brown   — extraction failed   │
│    ...                                           │
│    28/30 processed successfully                  │
└─────────────────────────────────────────────────┘
```

**New handler function:**
```javascript
const handleClassPdfUpload = async () => {
    if (!classPdfFile || !selectedTest) return;

    setClassPdfUploading(true);
    const formData = new FormData();
    formData.append('test_id', selectedTest.test_id);
    formData.append('class_pdf', classPdfFile);
    formData.append('pages_per_student', pagesPerStudent);
    // ... append other params your script needs

    try {
        const result = await gradingAPI.uploadClassPdf(formData);
        setUploadResults(result);
        setToast({
            message: `${result.success}/${result.total} students processed`,
            type: result.failed > 0 ? 'info' : 'success'
        });
    } catch (error) {
        setToast({ message: 'Upload failed', type: 'error' });
    } finally {
        setClassPdfUploading(false);
    }
};
```

### 6. Modify: `src/pages/CreateTest.js` (Step 2)

Same toggle in the upload section of Step 2 (after test creation). Reuse the same Class PDF upload component/logic.

**Option:** Extract the Class PDF upload UI into a shared component:
```
src/components/ClassPdfUpload.js
```
Then use it in both `UploadAnswers.js` and `CreateTest.js`.

---

## Files Summary

| File | Action | What Changes |
|------|--------|-------------|
| `backend/apps/uploads/class_pdf_splitter.py` | **NEW** | Wrapper around your splitting script |
| `backend/apps/uploads/views.py` | MODIFY | Add `upload_class_pdf` action to SubmissionViewSet |
| `frontend/src/services/api.js` | MODIFY | Add `uploadClassPdf()` method |
| `frontend/src/pages/UploadAnswers.js` | MODIFY | Add "Class PDF" upload mode with toggle |
| `frontend/src/pages/CreateTest.js` | MODIFY | Add same toggle in Step 2 upload section |
| `frontend/src/components/ClassPdfUpload.js` | **NEW** (optional) | Shared class PDF upload component |

### Files NOT Changed

| File | Why |
|------|-----|
| `image_processor.py` | Still processes individual student PDFs as before |
| `models.py` | Submission + AnswerSheet models work as-is |
| `serializers.py` | No new data shapes needed |
| `grading/` (entire app) | Grading flow unchanged |
| `anonymization.py` | Unchanged |

---

## Data Flow Diagram

```
Teacher uploads class_test.pdf (60 pages)
  │
  ▼
POST /api/uploads/submissions/upload_class_pdf/
  │
  ▼
class_pdf_splitter.py (YOUR SCRIPT)
  ├── Splits 60 pages into 30 student PDFs (2 pages each)
  ├── Maps to roll numbers: 001.pdf, 002.pdf, ..., 030.pdf
  └── Returns: [{roll_number: '001', pdf_path: '/tmp/001.pdf'}, ...]
  │
  ▼
For each student PDF (reuses existing logic):
  │
  ├── Student 001.pdf
  │   ├── ImageProcessor.process_answer_sheet('001.pdf', num_questions=10)
  │   │   ├── convert_pdf_to_image() → stitch pages
  │   │   ├── OCR / gap detection / equal split
  │   │   └── Returns 10 question images
  │   ├── Create Submission(test=T, student=S001)
  │   └── Create 10 AnswerSheet records
  │
  ├── Student 002.pdf
  │   └── (same flow)
  │
  ├── ...
  │
  └── Student 030.pdf
      └── (same flow)
  │
  ▼
Response: { total: 30, success: 28, failed: 2, results: [...] }
  │
  ▼
Frontend shows per-student results with success/failure
```

---

## Integration Steps (Implementation Order)

| Step | What | Details |
|------|------|---------|
| 1 | Add your script to the project | Place in `apps/uploads/class_pdf_splitter.py`, wrap in a class with a `split()` method |
| 2 | Add backend endpoint | Add `upload_class_pdf` action to `SubmissionViewSet` in `views.py` |
| 3 | Test backend with curl | `curl -X POST -F "class_pdf=@class.pdf" -F "test_id=xxx" -F "pages_per_student=2" http://localhost:8002/api/uploads/submissions/upload_class_pdf/` |
| 4 | Add frontend API method | Add `uploadClassPdf()` to `api.js` |
| 5 | Add upload mode toggle | Modify `UploadAnswers.js` with "Individual" / "Class PDF" tabs |
| 6 | Build class PDF upload UI | File picker, params input, student list preview, results display |
| 7 | Add to CreateTest Step 2 | Same toggle in the post-creation upload section |
| 8 | End-to-end test | Upload a real class PDF, verify all students processed, grade a question |

---

## Things to Decide When You Share Your Script

Once you share your script, we need to finalize:

1. **Script interface** — What params does it take? What does it return?
2. **Student identification** — How does it map split PDFs to roll numbers? (roll number order? OCR? filename?)
3. **Error handling** — What happens if splitting fails mid-way?
4. **Variable page counts** — Does it handle students with different page counts?
5. **Dependencies** — Any new pip packages needed?
6. **Temp file cleanup** — Where does it store intermediate files?

---

## Testing Checklist

- [ ] Upload a class PDF with 10 students (2 pages each = 20 pages)
- [ ] Verify 10 Submission records created
- [ ] Verify 10 × N AnswerSheet records created (N = questions per test)
- [ ] Verify question images extracted correctly for each student
- [ ] Grade a question — verify anonymized answers show for all students
- [ ] Test with a student missing from the student list (auto-create)
- [ ] Test with a previously uploaded student (should replace old data)
- [ ] Test error case: corrupted PDF
- [ ] Test error case: wrong page count
- [ ] Run backend: `python manage.py runserver 8002`
