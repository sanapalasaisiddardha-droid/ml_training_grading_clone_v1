# Plan: Add ML Tracking Fields + Switch to PostgreSQL

## Context
The current answer sheet extraction uses brittle heuristics (OCR, gap detection, equal split) that frequently fail. The mentor wants to build an ML feedback loop where every extraction's method, confidence, and bounding boxes are tracked. Low-confidence extractions get flagged for human review, and corrected data becomes ML training data. PostgreSQL is needed for native JSON querying (`jsonb`), concurrent access during ML training, and production readiness.

---

## Step-by-Step Changes

### Step 1: Add `psycopg2-binary` to requirements.txt
- **File:** `backend/requirements.txt`
- **Change:** Add `psycopg2-binary==2.9.9` (PostgreSQL driver for Python)

### Step 2: Create backend `.env` file
- **File:** `backend/.env` (new file)
- **Contents:**
  ```
  SECRET_KEY=django-insecure-default-key
  DEBUG=True
  DB_NAME=grading_system
  DB_USER=siddardha
  DB_PASSWORD=
  DB_HOST=localhost
  DB_PORT=5432
  ```
- This is already compatible with `python-decouple` which `settings.py` already uses

### Step 3: Update database config in settings.py
- **File:** `backend/config/settings.py` (lines 61-67)
- **Replace** the SQLite block:
  ```python
  # OLD
  DATABASES = {
      'default': {
          'ENGINE': 'django.db.backends.sqlite3',
          'NAME': BASE_DIR / 'db.sqlite3',
      }
  }
  ```
- **With** PostgreSQL config:
  ```python
  # NEW
  DATABASES = {
      'default': {
          'ENGINE': 'django.db.backends.postgresql',
          'NAME': config('DB_NAME', default='grading_system'),
          'USER': config('DB_USER', default='siddardha'),
          'PASSWORD': config('DB_PASSWORD', default=''),
          'HOST': config('DB_HOST', default='localhost'),
          'PORT': config('DB_PORT', default='5432'),
      }
  }
  ```

### Step 4: Add 6 ML tracking fields to AnswerSheet model
- **File:** `backend/apps/uploads/models.py`
- **Add these fields** to the `AnswerSheet` class:

| Field | Type | Default | Purpose |
|-------|------|---------|---------|
| `ai_confidence` | FloatField | null=True | ML model's confidence in the extraction (0.0-1.0) |
| `ai_bbox` | JSONField | default=list | Bounding box coordinates: `[{"q":1,"x":0,"y":0,"w":800,"h":450}, ...]` |
| `num_questions` | IntegerField | null=True | Number of questions the AI detected in the sheet |
| `extraction_method` | CharField(20) | null=True | Which strategy was used: `ocr`, `gap`, `equal_split`, or `ml_model` |
| `is_flagged` | BooleanField | default=False | Whether this extraction needs human review |
| `flagged_at` | DateTimeField | null=True | When the extraction was flagged |

- **Choices for extraction_method:**
  ```python
  EXTRACTION_CHOICES = [
      ('ocr', 'OCR-Based'),
      ('gap', 'Gap Detection'),
      ('equal_split', 'Equal Split'),
      ('ml_model', 'ML Model'),
  ]
  ```

### Step 5: Create PostgreSQL database
- **Command:** `createdb grading_system`

### Step 6: Install dependency + run migrations
- **Commands:**
  ```bash
  pip install psycopg2-binary==2.9.9
  cd backend
  python manage.py makemigrations uploads
  python manage.py migrate
  ```

---

## Files Modified
| # | File | Change |
|---|------|--------|
| 1 | `backend/requirements.txt` | Add `psycopg2-binary==2.9.9` |
| 2 | `backend/.env` | New file with PostgreSQL credentials |
| 3 | `backend/config/settings.py` | Replace SQLite -> PostgreSQL database config |
| 4 | `backend/apps/uploads/models.py` | Add 6 ML tracking fields to AnswerSheet |

---

## Verification
1. `pip install psycopg2-binary` succeeds
2. `python manage.py makemigrations` generates migration `0004_answersheet_ml_fields.py`
3. `python manage.py migrate` applies all migrations to fresh PostgreSQL database
4. `python manage.py shell` -> verify new fields exist on AnswerSheet
5. `python manage.py runserver 8002` starts without errors

---

## Note
- The existing SQLite database (356MB) will NOT be migrated — this is a fresh PostgreSQL start
- All new fields are nullable/have defaults, so existing code won't break
- No changes to views, serializers, or frontend yet (that comes in later tasks)
