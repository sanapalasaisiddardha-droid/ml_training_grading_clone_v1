# YOLO Question Detector — Training & Detection Guide

## What YOLO Does Here

YOLO (You Only Look Once) is an object detection model. In this system, it learns to **find question regions** in a full answer sheet image — drawing bounding boxes around Q1, Q2, Q3, etc.

---

## Complete Flow

```
TRAINING PHASE

  INPUT: Full page answer sheet images + bounding box
         labels showing where each question is

  ┌──────────────┐     ┌──────────────┐
  │ Full Page     │     │ Label File   │
  │ Image (JPG)   │  +  │ (YOLO .txt)  │
  │ 2480 x 3508   │     │ 0 0.5 0.15   │
  │               │     │   0.95 0.28   │
  │ ┌───────────┐ │     │ 1 0.5 0.44   │
  │ │   Q1      │ │     │   0.95 0.30   │
  │ ├───────────┤ │     │ 2 0.5 0.75   │
  │ │   Q2      │ │     │   0.95 0.28   │
  │ ├───────────┤ │     └──────────────┘
  │ │   Q3      │ │
  │ └───────────┘ │     class x_center y_center w h
  └──────────────┘     (all values 0-1, normalized)

  YOLO learns: "this is what Q1/Q2/Q3 regions look like"

                        ↓

DETECTION PHASE

  INPUT: New unseen answer sheet image

  OUTPUT: Bounding boxes + confidence scores
  ┌──────────────────────────────────────────┐
  │ Detection 1: Q1 at (0,50,800,400)  95%  │
  │ Detection 2: Q2 at (0,460,800,380) 92%  │
  │ Detection 3: Q3 at (0,850,800,410) 88%  │
  └──────────────────────────────────────────┘

  → Crop each region → Save as individual question images
```

---

## Step-by-Step Training

### Step 1: Data Collection (happening automatically)

When a teacher uploads an answer sheet:

```
Teacher uploads answer sheet
    ↓
ImageProcessor splits into Q1, Q2, Q3 (using OCR/gap detection)
    ↓
Stores: cropped snippets + ai_bbox + full_page_image
    ↓
Teacher grades → if extraction looks wrong → clicks "Flag"
    ↓
flag_reason = "Extra part added" / "Wrong question" / etc.
```

**What gets saved per answer sheet in the database:**

```python
AnswerSheet:
  full_page_image = <raw JPEG bytes of the entire page>
  ai_bbox = [
    {"q": 1, "x": 0, "y": 50,  "w": 800, "h": 400},   # where Q1 was detected
    {"q": 2, "x": 0, "y": 460, "w": 800, "h": 380},    # where Q2 was detected
    {"q": 3, "x": 0, "y": 850, "w": 800, "h": 410},    # where Q3 was detected
  ]
  is_flagged = False       # teacher says this extraction is correct
  extraction_method = "ocr" # how it was extracted
```

### Step 2: Dataset Building

**API Endpoint:** `POST /api/uploads/build-yolo-dataset/`

Converts database records into YOLO-format files on disk:

```
training_data/
├── images/
│   ├── train/
│   │   ├── img_a1b2c3d4.jpg    ← full page image from DB
│   │   ├── img_e5f6g7h8.jpg
│   │   └── ...
│   └── val/
│       └── img_i9j0k1l2.jpg
├── labels/
│   ├── train/
│   │   ├── img_a1b2c3d4.txt    ← YOLO format bounding boxes
│   │   ├── img_e5f6g7h8.txt
│   │   └── ...
│   └── val/
│       └── img_i9j0k1l2.txt
├── negative/                    ← flagged images for manual re-annotation
│   └── img_m3n4o5p6.jpg
├── data.yaml                    ← YOLO config file
└── classes.txt                  ← Q1, Q2, Q3, Q4, Q5...
```

**Label file format** (img_a1b2c3d4.txt):

```
0 0.500000 0.148810 0.952381 0.283447   ← class=Q1, normalized bbox
1 0.500000 0.440476 0.952381 0.302381   ← class=Q2
2 0.500000 0.752976 0.952381 0.283447   ← class=Q3
```

Each line: `class_id  x_center  y_center  width  height` (all 0-1 relative to image size)

**How the bbox conversion works:**

```python
# From DB: {"q": 1, "x": 0, "y": 50, "w": 800, "h": 400}
# Image size: 840 x 1400

x_center = (0 + 800/2) / 840   = 0.476
y_center = (50 + 400/2) / 1400 = 0.178
norm_w   = 800 / 840            = 0.952
norm_h   = 400 / 1400           = 0.285
class_id = q - 1                = 0  (Q1 = class 0)

# Output line: "0 0.476 0.178 0.952 0.285"
```

### Step 3: Training

```bash
# Build dataset from DB
curl -X POST http://localhost:8002/api/uploads/build-yolo-dataset/

# Train the model
cd backend
./venv/bin/python train_yolo.py --epochs 100 --batch 16

# Model auto-copied to backend/models/question_detector.pt
```

**What happens internally:**

```python
from ultralytics import YOLO

model = YOLO('yolov8n.pt')      # Start from pretrained (knows generic objects)
model.train(
    data='training_data/data.yaml',
    epochs=100,                  # 100 passes through all images
    imgsz=1280,                  # Resize images to 1280px (preserves detail)
    batch=16,                    # Process 16 images at once
)
```

**What happens during each epoch:**

```
Epoch 1/100:  Model sees all training images
              Predicts bounding boxes (random at first)
              Compares predictions vs labels
              Calculates loss (how wrong it was)
              Updates model weights to be less wrong

Epoch 2/100:  Repeats with updated weights
              Predictions slightly better

...

Epoch 100/100: Model has learned patterns:
               - Handwritten numbers in left margin = question start
               - Whitespace gaps = question boundaries
               - Page structure = predictable layout
```

**Output:** `models/question_detector.pt` (trained model file, ~6MB)

### Step 4: Detection (automatic on next upload)

When a new answer sheet is uploaded, `YOLOExtractor.detect_questions()` runs automatically:

```python
def detect_questions(self, image_path, num_questions):
    # 1. Load image
    image = cv2.imread(image_path)     # Full page: 2480x3508 pixels

    # 2. Run YOLO inference
    results = self.model(image_path)    # ~50ms on GPU, ~200ms on CPU

    # 3. Extract detections
    for each detection:
        x1, y1, x2, y2 = bounding_box   # pixel coordinates
        confidence = 0.92                 # how sure (0-1)

    # 4. Sort top-to-bottom by y position

    # 5. Crop question regions
    for det in detections:
        crop = image[y1:y2, x1:x2]       # numpy array slice

    # 6. Quality checks
    if avg_confidence < 0.5:  → reject, use OCR/gap fallback
    if avg_confidence < 0.7:  → accept but flag for review
    if detected_count != expected: → flag

    return {
        'question_images': [crop1, crop2, crop3],
        'ai_confidence': 0.92,
        'ai_bbox': [{"q":1,"x":0,"y":50,"w":800,"h":400}, ...],
        'is_flagged': False,
    }
```

---

## How Flags Improve the Model

The system is a **self-improving loop**:

```
CYCLE 1: No YOLO model → OCR/gap extraction → some wrong splits
         Teacher flags 15 out of 100 answer sheets

         Non-flagged (85): ai_bbox is correct → POSITIVE training data
         Flagged (15): ai_bbox is wrong → NEGATIVE, needs re-annotation

CYCLE 2: Train YOLO on 85 positive samples
         Model accuracy: ~70% (small dataset)
         Now only 8 out of 100 get flagged

CYCLE 3: Retrain with 177 positive + corrected negatives
         Model accuracy: ~85%
         Now only 3 out of 100 get flagged

CYCLE 4: 350+ samples → accuracy ~95% → rarely flags
```

### Flag Reason → Training Signal

| Flag Reason | What Went Wrong | Training Signal |
|-------------|----------------|-----------------|
| Extra part added | Bbox too tall, included next Q's content | Shrink bbox height in annotation |
| Random snippet | Detected wrong region entirely | Remove from positives, re-annotate |
| Blank page | Detected empty area as a question | Train to ignore blank regions |
| Wrong question | Q1 label assigned to Q3 content | Fix class label assignment |

---

## Input/Output Summary

| Phase | Input | Output |
|-------|-------|--------|
| **Data Collection** | Teacher uploads + grading + flags | `full_page_image` + `ai_bbox` + `is_flagged` in DB |
| **Dataset Build** | DB records | `images/`, `labels/`, `data.yaml` on disk |
| **Training** | Dataset folder + pretrained weights | `question_detector.pt` model file |
| **Detection** | New answer sheet image + num_questions | Cropped question images + confidence + bbox coordinates |

---

## API Endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/uploads/export-training-data/` | GET | View training data stats and samples |
| `/api/uploads/build-yolo-dataset/` | POST | Build YOLO dataset files from DB |
| `/api/uploads/full-page-image/<answer_id>/` | GET | Serve full page image for annotation |
| `/api/uploads/extraction-stats/` | GET | Extraction method & flag statistics |
| `/api/uploads/flag-answer-sheet/` | POST | Flag a bad extraction |

**Export training data params:**
- `?test_id=<uuid>` — filter to specific test
- `?format=full` — include sample details with image URLs

**Build dataset params (POST body):**
- `test_id` — (optional) filter to specific test
- `val_split` — (optional) validation split ratio, default 0.2
- `output_dir` — (optional) output path, default `backend/training_data/`

---

## File Locations

| File | Purpose |
|------|---------|
| `backend/apps/uploads/yolo_extractor.py` | YOLO inference wrapper (detection) |
| `backend/apps/uploads/image_processor.py` | Full extraction pipeline (YOLO → OCR → Gap → Equal Split) |
| `backend/apps/uploads/models.py` | AnswerSheet model with `full_page_image`, `ai_bbox`, `is_flagged` |
| `backend/apps/uploads/views.py` | Upload, export, dataset build endpoints |
| `backend/train_yolo.py` | Training script |
| `backend/models/question_detector.pt` | Trained model (created after training) |
| `backend/training_data/` | Dataset directory (created by build endpoint) |

---

## Extraction Fallback Chain

YOLO is the first strategy tried. If it fails, the system falls back gracefully:

```
1. YOLO Detection (ml_model)
   ↓ fails if: model missing, confidence < 0.5, wrong count
2. OCR-Based Detection (ocr)
   ↓ fails if: Vision API unavailable, < 75% questions found
3. Gap-Based Detection (gap)
   ↓ fails if: no significant whitespace gaps found
4. Equal Split (equal_split)
   → always works, divides page evenly
   → always flagged as low confidence
```

---

## Prerequisites

### Python Packages

```
ultralytics==8.3.0          # YOLOv8
google-cloud-vision==3.4.5  # Handwriting OCR
pytesseract==0.3.13         # Local OCR fallback
opencv-python==4.8.1.78     # Image processing
pdf2image==1.16.3           # PDF conversion
```

### System Dependencies

```bash
# macOS
brew install poppler tesseract

# Ubuntu
sudo apt-get install poppler-utils tesseract-ocr
```

### Minimum Data Needed

- ~200-500 annotated full-page images for initial training
- At least 50+ flagged examples per flag category for meaningful correction
- Validation set: 20% of total data

---

## Quick Start

```bash
# 1. Check how much training data you have
curl http://localhost:8002/api/uploads/export-training-data/

# 2. Build the dataset
curl -X POST http://localhost:8002/api/uploads/build-yolo-dataset/

# 3. Train the model
cd backend
./venv/bin/python train_yolo.py

# 4. Restart the server — model auto-loads
# New uploads will use YOLO for question detection
```

---

## Database Fields Used for Training

| Field | Model | Purpose |
|-------|-------|---------|
| `full_page_image` | AnswerSheet | Original page before splitting (training input) |
| `image_data` | AnswerSheet | Cropped question snippet (for grading) |
| `ai_bbox` | AnswerSheet | Bounding box coordinates (training labels) |
| `ai_confidence` | AnswerSheet | Detection confidence score |
| `extraction_method` | AnswerSheet | Which algorithm extracted it (ocr/gap/equal_split/ml_model) |
| `is_flagged` | AnswerSheet | Whether teacher flagged as bad extraction |
| `flag_reason` | AnswerSheet | Why it was flagged (drives correction) |
| `num_questions` | AnswerSheet | Total questions detected |
