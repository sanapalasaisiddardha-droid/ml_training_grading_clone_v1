# Fix 4 Edge Cases in Answer Sheet Extraction

## Problem Statement

When students upload answer sheets (PDF/images), the system extracts individual question sections using OCR + gap detection. Four edge cases cause incorrect extraction:

| # | Edge Case | What Goes Wrong |
|---|-----------|----------------|
| 1 | Student skips a question (e.g., writes 9/10) | Interpolation cuts the neighbor's answer in half |
| 2 | Student writes questions out of order (Q2, Q3, Q1, Q4) | Ascending validation DROPS out-of-order labels, then interpolation places them at wrong positions |
| 3 | Last question gets the entire remaining page | Last section includes massive blank space below the answer |
| 4 | No content verification | Sections assigned by index with zero cross-checking against actual content |

---

## Current Flow (What Happens Today)

```
Upload PDF
  │
  ▼
Stitch all pages into one tall image
  │
  ▼
Try YOLO → exact match? → use it
  │ no
  ▼
Try OCR (Vision API) on left 30% margin
  ├── Detect question labels: 1., Q2, 3), etc.
  ├── Validate ascending order
  ├── Interpolate missing numbers (BLIND — no validation)
  ├── Snap to nearest whitespace gap
  └── Accept if ≥75% found
  │
  ▼
Got exactly N sections? → no → Force equal split + flag
  │ yes
  ▼
Save sections to DB by index: image[0]→Q1, image[1]→Q2, ...
```

### Where Each Edge Case Fails

**Edge Case 1 — Blind Interpolation** (`image_processor.py:403-477`):
```
OCR detects: Q1, Q2, Q3, Q4, Q6, Q7, Q8, Q9, Q10
Q5 is missing → interpolated position = midpoint between Q4 and Q6
→ This CUTS Q4's answer in half
→ Top half becomes "Q4", bottom half becomes "Q5"
```

**Edge Case 2 — Ascending Validation Drops Out-of-Order Labels** (`image_processor.py:381-386`):
```
Student writes physically: Q2, Q3, Q1, Q4 (top to bottom on the page)

OCR detects (sorted by y-position):
  (Q2, y=500), (Q3, y=1200), (Q1, y=1800), (Q4, y=2500)

Ascending validation:
  Q2 → 2 > 0 ✓ (accepted)
  Q3 → 3 > 2 ✓ (accepted)
  Q1 → 1 > 3 ✗ (REJECTED — out of order!)
  Q4 → 4 > 3 ✓ (accepted)

Result: validated = [Q2, Q3, Q4] — Q1 is DROPPED entirely
Then Q1 is "missing" → interpolated at y=0 (top of page)
→ Q1 section = blank area above Q2 (wrong!)
→ Real Q1 answer (at y=1800) is merged into Q3's section
```

**Edge Case 3 — No Trim on Last Section** (`image_processor.py:873`):
```
split_points = [..., 7000, 9900]  # Q10 at y=7000, page ends at y=9900
Q10 section = 2900px (other sections ~700px each)
→ Mostly blank paper included in Q10's image
```

**Edge Case 4 — Index-Based Assignment** (`views.py:208-229`):
```python
for idx, question in enumerate(questions):
    image_data = question_images[idx]  # Pure index, no validation
    AnswerSheet.objects.create(question=question, image_data=image_data)
```

---

## Proposed Fixes

### Fix 1: Gap-Validated Interpolation (Skipped Questions)

**Idea:** Before interpolating a split point for a missing question, check if a real whitespace gap exists near that position. If no gap → the student didn't write that question → assign a blank image instead of splitting.

**New helper method:**
```python
def _has_nearby_gap(self, gaps, y_position, window_px=150):
    """
    Check if a significant whitespace gap exists near y_position.

    Args:
        gaps: list of (gap_center_y, gap_height) from _find_whitespace_gaps
        y_position: the interpolated/extrapolated y coordinate to check
        window_px: search radius in pixels

    Returns:
        tuple: (found: bool, gap_center_y: int or None, gap_height: int or None)
    """
    best_gap = None
    best_dist = float('inf')

    for gap_center, gap_h in gaps:
        dist = abs(gap_center - y_position)
        if dist < window_px and dist < best_dist:
            best_dist = dist
            best_gap = (gap_center, gap_h)

    if best_gap is not None:
        return True, best_gap[0], best_gap[1]
    return False, None, None
```

**Modified interpolation logic in `_detect_question_numbers_vision()`:**
```python
# Before (current code):
interp_y = int(ly + frac * (uy - ly))
pos_map[mq] = interp_y  # Always adds a split point

# After (proposed):
interp_y = int(ly + frac * (uy - ly))
gap_found, gap_y, gap_h = self._has_nearby_gap(gaps, interp_y, window_px=150)

if gap_found:
    pos_map[mq] = gap_y   # Use actual gap position (more accurate)
else:
    self._blank_questions.add(mq)  # Student didn't write this question
    # Do NOT add to pos_map — no split point created
```

**Modified split point construction in `extract_question_sections()`:**
```python
# When building split_points, skip blank questions:
if q_num in self._blank_questions:
    continue  # No split point for questions the student didn't write

# After extracting real sections, insert blank images at correct positions:
for q_num in self._blank_questions:
    blank_img = np.ones((100, width, 3), dtype=np.uint8) * 255
    question_images.insert(q_num - 1, blank_img)
```

**Example — Student skips Q5:**
```
Before fix:
  OCR: [Q1, Q2, Q3, Q4, Q6, Q7, Q8, Q9, Q10]
  Q5 interpolated at midpoint → splits Q4's answer
  Result: Q4=truncated, Q5=bottom of Q4's answer, Q6+=correct

After fix:
  OCR: [Q1, Q2, Q3, Q4, Q6, Q7, Q8, Q9, Q10]
  Q5 interpolated at midpoint → no gap found → marked blank
  No split between Q4 and Q6
  Result: Q4=full answer, Q5=blank image (flagged), Q6+=correct
```

**Example — Student starts at Q2:**
```
Before fix:
  OCR: [Q2, Q3, Q4, ..., Q10]
  Q1 extrapolated before Q2 → splits Q2's answer
  Result: Q1=top of Q2's answer, Q2=truncated

After fix:
  OCR: [Q2, Q3, Q4, ..., Q10]
  Q1 extrapolated → no gap found above Q2 → marked blank
  Extraction starts from Q2's detected position
  Result: Q1=blank image (flagged), Q2=full answer
```

---

### Fix 2: Handle Out-of-Order Questions

**Problem:** The ascending validation at `image_processor.py:381-386` drops legitimate out-of-order question labels. Then interpolation places them at wrong positions.

**Root cause — the ascending filter:**
```python
# Current code — DROPS out-of-order labels
validated = []
last_num = 0
for q_num, y_pos in result:
    if q_num > last_num:        # Q1 at y=1800 rejected because 1 < 3
        validated.append((q_num, y_pos))
        last_num = q_num
```

**New approach: Split by physical position, assign by detected label:**

```python
result = sorted(seen.items(), key=lambda x: x[1])  # sort by y-position

# Check if question numbers are in ascending order
is_ascending = all(result[i][0] < result[i+1][0] for i in range(len(result)-1))

if is_ascending:
    validated = result       # Normal case — use as-is
    self._out_of_order = False
else:
    # Out-of-order detected — keep ALL labels, just remove duplicates
    seen_nums = set()
    validated = []
    for q_num, y_pos in result:
        if q_num not in seen_nums:
            validated.append((q_num, y_pos))
            seen_nums.add(q_num)
    self._out_of_order = True
```

**Modified split + assignment in `extract_question_sections()` when out-of-order:**

```python
if self._out_of_order:
    # 1. Split at physical positions (sorted by y, regardless of q_num)
    physical_labels = sorted(ocr_questions, key=lambda x: x[1])
    # Build split points from physical positions (same snap-to-gap logic)
    # ...

    # 2. Extract sections in physical order
    physical_sections = [image[splits[i]:splits[i+1]] for i in range(len(splits)-1)]

    # 3. Build label → image mapping
    label_to_image = {}
    for i, (q_num, _) in enumerate(physical_labels):
        if i < len(physical_sections):
            label_to_image[q_num] = physical_sections[i]

    # 4. Reorder: assign by detected label, not by index
    question_images = []
    for q in range(1, num_questions + 1):
        if q in label_to_image:
            question_images.append(label_to_image[q])
            section_sources[q] = 'detected'
        else:
            blank_img = np.ones((100, width, 3), dtype=np.uint8) * 255
            question_images.append(blank_img)
            section_sources[q] = 'blank'
```

**Example — Student writes Q2, Q3, Q1, Q4:**
```
Before fix:
  OCR detects: (Q2, y=500), (Q3, y=1200), (Q1, y=1800), (Q4, y=2500)
  Ascending filter: [Q2, Q3, Q4] — Q1 DROPPED
  Q1 interpolated at y=0 → blank area above Q2
  Result: Q1=blank area (WRONG), Q2=correct, Q3=includes Q1's answer (WRONG), Q4=correct

After fix:
  OCR detects: (Q2, y=500), (Q3, y=1200), (Q1, y=1800), (Q4, y=2500)
  Out-of-order detected → keep ALL labels
  Physical splits at: y=500, y=1200, y=1800, y=2500
  Section at y=500  → label "2" → assigned to Q2
  Section at y=1200 → label "3" → assigned to Q3
  Section at y=1800 → label "1" → assigned to Q1
  Section at y=2500 → label "4" → assigned to Q4
  Result: ALL correct, reordered by label
```

---

### Fix 3: Trim Oversized Last Section + Post-Processing for OCR Strategy

**Problem:** The post-processing that subdivides oversized sections exists in Strategy 2 (gap classification) but NOT in Strategy 1 (OCR). The last section is never trimmed.

**New helper method:**
```python
def _find_content_end(self, gray_image, start_y, end_y, min_ink_fraction=0.001):
    """
    Find where actual handwritten content ends by scanning rows bottom-to-top.

    Returns:
        int: y-coordinate of last ink row + 40px margin
    """
    region = gray_image[start_y:end_y]
    ink_fraction_per_row = np.mean(region < 180, axis=1)

    for row_offset in range(len(ink_fraction_per_row) - 1, -1, -1):
        if ink_fraction_per_row[row_offset] > min_ink_fraction:
            return min(start_y + row_offset + 40, end_y)

    return end_y  # No ink found
```

**Refactored post-processing method (extracted from Strategy 2):**
```python
def _postprocess_split_points(self, split_points, gaps, image_height,
                                num_questions, clean_gray=None):
    """
    Post-process split points:
    1. Subdivide any section >1.8x average height using internal gaps
    2. Trim trailing whitespace from the last section
    """
    avg_section = image_height / num_questions
    max_section = avg_section * 1.8

    refined = [split_points[0]]
    for i in range(len(split_points) - 1):
        section_h = split_points[i + 1] - split_points[i]
        is_last = (i == len(split_points) - 2)

        # Trim last section's trailing whitespace
        if is_last and clean_gray is not None and section_h > max_section:
            content_end = self._find_content_end(clean_gray, split_points[i], split_points[i + 1])
            refined.append(content_end)
            continue

        # Subdivide oversized non-last sections
        if section_h > max_section:
            sub_count = max(1, round(section_h / avg_section))
            if sub_count > 1:
                section_gaps = [(cy, ch) for cy, ch in gaps
                               if split_points[i] + 50 < cy < split_points[i + 1] - 50]
                sub_splits = self._select_splits_for_page(
                    section_gaps, split_points[i], split_points[i + 1],
                    sub_count - 1, image_height
                )
                for s in sub_splits:
                    refined.append(s)

        refined.append(split_points[i + 1])

    return sorted(set(refined))
```

**Applied to Strategy 1 (new code after line 873):**
```python
split_points.append(height)

# Post-process: trim last section + subdivide oversized sections
split_points = self._postprocess_split_points(
    split_points, gaps, height, num_questions, clean_gray
)

self._last_extraction_method = 'ocr'
```

**Example — Last question on final page:**
```
Before fix:
  Q10 at y=7000, page ends at y=9900
  Q10 section = image[7000:9900] = 2900px (4x other sections)
  Teacher sees: tiny answer + massive blank space

After fix:
  Q10 at y=7000, content ends at y=7500
  Q10 section = image[7000:7540] = 540px (trimmed to content + 40px margin)
  Teacher sees: just the answer
```

---

### Fix 4: Section Label Cross-Check

**Idea:** After extraction, run a lightweight OCR check on each section's top-left corner to verify the question number label matches expectations.

**New helper method:**
```python
def _verify_section_label(self, section_image, expected_question_number):
    """
    Check if the top-left corner of a section contains the expected question number.
    Uses Tesseract on a small crop (fast, no Vision API cost).

    Returns:
        tuple: (detected_number: int or None, matches: bool)
    """
    h, w = section_image.shape[:2]

    # Crop top-left corner: top 15% height, left 25% width
    crop_h = max(50, int(h * 0.15))
    crop_w = max(50, int(w * 0.25))
    corner = section_image[0:crop_h, 0:crop_w]

    # Convert to grayscale, remove ruled lines, run OCR
    corner_gray = cv2.cvtColor(corner, cv2.COLOR_BGR2GRAY)
    clean = self._remove_ruled_lines(corner_gray)

    pil_img = Image.fromarray(clean)
    ocr_text = pytesseract.image_to_string(pil_img, config='--psm 7').strip()

    # Match question number patterns
    m = re.search(r'(\d{1,2})', ocr_text)
    if m:
        detected = int(m.group(1))
        return detected, (detected == expected_question_number)

    return None, True  # No number found — don't flag
```

**Applied in `views.py` upload handler:**
```python
for idx, question in enumerate(questions):
    if idx < len(question_images) and question_images[idx] is not None:
        img = question_images[idx]

        # Only verify interpolated/gap sections (detected ones already confirmed)
        label_mismatch = False
        if section_source in ('interpolated', 'gap') and not is_blank:
            detected_label, matches = processor._verify_section_label(
                img, question.question_number
            )
            if not matches and detected_label is not None:
                label_mismatch = True
                is_flagged = True

        AnswerSheet.objects.create(
            ...,
            is_flagged=is_flagged or label_mismatch,
            section_source=section_source,
        )
```

**Performance note:** Only runs on `interpolated`/`gap` sections (not `detected`). Tesseract on a small ~125x200px crop takes ~50-100ms per section. Negligible compared to the full Vision API processing.

---

## New Model Field

Add to `AnswerSheet` in `models.py`:

```python
SECTION_SOURCE_CHOICES = [
    ('detected', 'OCR Detected'),
    ('interpolated', 'Interpolated'),
    ('blank', 'Blank (Unanswered)'),
    ('gap', 'Gap Detection'),
    ('equal_split', 'Equal Split'),
    ('ml_model', 'ML Model'),
]

section_source = models.CharField(
    max_length=20,
    choices=SECTION_SOURCE_CHOICES,
    null=True,
    blank=True
)
```

---

## Data Flow After Fix

```
Upload PDF
  │
  ▼
Stitch pages → one tall image + page_heights
  │
  ▼
OCR detects question labels in left margin
  │
  ▼
For missing labels:
  ├── Compute interpolated position
  ├── _has_nearby_gap() → gap found?
  │     ├── Yes → use gap position as split point (source='interpolated')
  │     └── No  → mark as blank, skip split (source='blank')
  │
  ▼
Build split points (only for detected + validated interpolated)
  │
  ▼
_postprocess_split_points():
  ├── Trim last section's trailing whitespace
  └── Subdivide any oversized section
  │
  ▼
Extract image sections from split points
  │
  ▼
Insert blank images for blank questions
  │
  ▼
For each section (in views.py):
  ├── _verify_section_label() for interpolated/gap sections
  ├── Flag mismatches
  └── Save to DB with section_source metadata
```

---

## Files Modified

| File | What Changes |
|------|-------------|
| `backend/apps/uploads/image_processor.py` | Add 4 helper methods, modify interpolation logic, add post-processing to OCR strategy, pass gaps to detection methods |
| `backend/apps/uploads/views.py` | Consume section metadata, run label verification, save section_source |
| `backend/apps/uploads/models.py` | Add `section_source` CharField to AnswerSheet |
| `backend/apps/uploads/serializers.py` | Already exposes new field (uses `exclude = ('image_data',)`) |

---

## Implementation Order

| Step | What | Why This Order |
|------|------|---------------|
| 1 | Add `section_source` model field + migration | Foundation — other changes need this field |
| 2 | Add helper methods: `_has_nearby_gap()`, `_find_content_end()`, `_postprocess_split_points()`, `_verify_section_label()` | Pure additions, no existing code changed |
| 3 | Fix Edge Case 2: replace ascending validation with out-of-order detection + label-based assignment | Core change to detection logic |
| 4 | Fix Edge Case 1: gap-validated interpolation for missing questions | Depends on `_has_nearby_gap()` from step 2 |
| 5 | Fix Edge Case 3: add post-processing to OCR strategy + refactor Strategy 2 | Depends on `_postprocess_split_points()` from step 2 |
| 6 | Fix Edge Case 4: label verification in views.py | Independent, uses `_verify_section_label()` from step 2 |
| 7 | Update `process_answer_sheet()` to propagate metadata | Connects image_processor to views |
| 8 | Update `views.py` to consume all metadata + save `section_source` | Final integration |

---

## How Fixes Interact

```
Edge Cases 1 & 2 (blank detection)
  │
  │  blank questions removed from split points
  │  → remaining sections may become oversized
  │
  ▼
Edge Case 3 (post-processing)
  │
  │  catches oversized sections from EC1/EC2
  │  trims or subdivides them
  │
  ▼
Edge Case 4 (verification)
  │
  │  safety net: catches any misalignment
  │  that EC1/EC2/EC3 didn't handle
  │
  ▼
Final: each AnswerSheet has section_source + is_flagged metadata
```

---

## Testing Checklist

- [ ] **EC1:** Upload PDF where student writes 9/10 questions (skips Q5) → Q4 not truncated, Q5 blank+flagged
- [ ] **EC2:** Upload PDF where student writes Q2, Q3, Q1, Q4 → all 4 correctly assigned to right question numbers
- [ ] **EC2b:** Upload PDF where student skips Q1, writes Q2-Q10 → Q1 blank+flagged, Q2 intact
- [ ] **EC3:** Upload multi-page PDF with one question on last page → last section trimmed to content
- [ ] **EC4:** Verify `is_flagged=True` when label mismatch detected on interpolated sections
- [ ] **Regression:** Upload normal in-order PDF with all questions → extraction unchanged
- [ ] Verify `section_source` field populated correctly for each AnswerSheet
- [ ] Run backend: `python manage.py runserver 8002`
