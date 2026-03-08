# YOLO Training Pipeline — Using Flag Data

## Overview

Use teacher flag feedback from grading sessions to build a training dataset for a YOLO model that detects and extracts individual question regions from answer sheets.

---

## Flag-to-Training Mapping

| Flag Reason | Training Signal | Action |
|-------------|----------------|--------|
| Extra part added | Bounding box too tall — crop tighter | Shrink bbox annotation |
| Random snippet | Detection completely wrong — negative example | Exclude or re-annotate |
| Blank page | No question content in region | Train to skip blank regions |
| Wrong question match | Question ordering/labeling failed | Fix label assignment |

---

## Data Sources

### Positive Samples (good extractions)
- Answer sheets that were **graded without flagging**
- Fields: `image_data`, `ai_bbox`, `extraction_method`, `question.question_number`
- These represent correct question boundary detections

### Negative / Correction Samples (bad extractions)
- Answer sheets that were **flagged by teachers**
- Fields: `image_data`, `ai_bbox`, `flag_reason`, `is_flagged`, `flagged_at`
- These tell us what went wrong and need correction

---

## Required Steps to Build

### Step 1: Export Endpoint
Build an API endpoint to export flagged and non-flagged answer sheets as a dataset.

```
GET /api/uploads/export-training-data/?test_id=<uuid>
```

Returns:
- `positive/` — non-flagged images + bbox annotations (YOLO format)
- `negative/` — flagged images + flag reasons + original bbox

### Step 2: Store Full Page Images
Currently only cropped question images are stored. To re-annotate, we need the **original full-page image** before splitting.

- Add `full_page_image` field to `AnswerSheet` model (or store separately)
- Save the full page during `process_answer_sheet()` alongside cropped questions

### Step 3: Annotation Tool Integration
For flagged images, the correct bounding box needs to be drawn manually.

Options:
- Use [Label Studio](https://labelstud.io/) or [CVAT](https://cvat.ai/) for annotation
- Export annotations in YOLO format: `class x_center y_center width height`

### Step 4: Dataset Structure

```
dataset/
  images/
    train/
      img_001.jpg  (full page image)
      img_002.jpg
    val/
      img_050.jpg
  labels/
    train/
      img_001.txt  (YOLO format: class x_center y_center w h)
      img_002.txt
    val/
      img_050.txt
  classes.txt       (Q1, Q2, Q3, Q4, Q5, ...)
```

### Step 5: Train YOLO

```python
from ultralytics import YOLO

model = YOLO('yolov8n.pt')  # start from pretrained
model.train(
    data='dataset/data.yaml',
    epochs=100,
    imgsz=1280,
    batch=16,
    name='question_detector'
)
```

### Step 6: Integrate Trained Model
Replace the current equal-split extraction with YOLO inference:

```python
# In image_processor.py
model = YOLO('best.pt')
results = model.predict(full_page_image)
# Extract question regions based on detected bounding boxes
```

---

## Database Fields Already Available

| Field | Model | Purpose |
|-------|-------|---------|
| `image_data` | AnswerSheet | Cropped question image (binary) |
| `ai_bbox` | AnswerSheet | Bounding box coordinates (JSON) |
| `ai_confidence` | AnswerSheet | Detection confidence score |
| `extraction_method` | AnswerSheet | How the image was extracted |
| `is_flagged` | AnswerSheet | Whether teacher flagged it |
| `flag_reason` | AnswerSheet | Why it was flagged |
| `num_questions` | AnswerSheet | Total questions detected |

---

## Minimum Data Needed

- ~200-500 annotated full-page images for initial training
- At least 50+ flagged examples per flag category for meaningful correction
- Validation set: 20% of total data

---

## Notes

- Start collecting flag data now during regular grading sessions
- The more teachers grade and flag, the better the training data
- Retrain periodically as more data accumulates
- Consider active learning: prioritize flagged images for annotation
