"""
YOLO-based Question Extractor for Answer Sheets

Uses a YOLOv8 object detection model to find individual question regions
in answer sheet images. Returns bounding boxes, confidence scores, and
cropped question images that map to the ML tracking fields on AnswerSheet.
"""
import os
import cv2
import numpy as np
from django.conf import settings


class YOLOExtractor:
    """
    Detect and extract question regions from answer sheets using YOLO.

    The model file is expected at backend/ml_models/question_detector.pt
    (falls back to backend/models/question_detector.pt for legacy support).
    If the model doesn't exist, all methods gracefully return None so
    the caller can fall back to heuristic extraction.
    """

    # Minimum average confidence to accept YOLO results
    CONFIDENCE_THRESHOLD = 0.5
    # Below this, flag for human review
    FLAG_THRESHOLD = 0.7

    def __init__(self, model_path=None):
        self.model = None
        if model_path is None:
            # Check ml_models/ first (new location), then models/ (legacy)
            ml_models_path = os.path.join(
                settings.BASE_DIR, 'ml_models', 'question_detector.pt'
            )
            legacy_path = os.path.join(
                settings.BASE_DIR, 'models', 'question_detector.pt'
            )
            if os.path.exists(ml_models_path):
                model_path = ml_models_path
            else:
                model_path = legacy_path
        self.model_path = model_path
        self._load_model()

    def _load_model(self):
        """Load the YOLO model. Silently skip if file missing or ultralytics unavailable."""
        if not os.path.exists(self.model_path):
            print(f"YOLO: model not found at {self.model_path}, skipping", flush=True)
            return

        try:
            from ultralytics import YOLO
            self.model = YOLO(self.model_path)
            print(f"YOLO: loaded model from {self.model_path}", flush=True)
        except ImportError:
            print("YOLO: ultralytics not installed, skipping", flush=True)
        except Exception as e:
            print(f"YOLO: failed to load model: {e}", flush=True)

    @property
    def is_available(self):
        return self.model is not None

    def detect_questions(self, image_path, num_questions):
        """
        Run YOLO inference on an answer sheet image.

        Args:
            image_path: Path to the full answer sheet image
            num_questions: Expected number of questions

        Returns:
            dict with keys:
                - question_images: list of cropped numpy arrays (sorted top to bottom)
                - ai_confidence: float, average detection confidence (0.0-1.0)
                - ai_bbox: list of dicts [{"q": 1, "x": 0, "y": 0, "w": 800, "h": 450}, ...]
                - num_questions_detected: int
                - extraction_method: 'ml_model'
                - is_flagged: bool (True if low confidence)
            Returns None if model unavailable or inference fails.
        """
        if not self.is_available:
            return None

        try:
            image = cv2.imread(image_path)
            if image is None:
                print("YOLO: could not read image", flush=True)
                return None

            height, width = image.shape[:2]

            # Run inference
            results = self.model(image_path, verbose=False)

            if not results or len(results) == 0:
                print("YOLO: no results returned", flush=True)
                return None

            result = results[0]
            boxes = result.boxes

            if boxes is None or len(boxes) == 0:
                print("YOLO: no detections", flush=True)
                return None

            # Extract bounding boxes and confidence scores
            # boxes.xyxy = [x1, y1, x2, y2], boxes.conf = confidence
            detections = []
            for i in range(len(boxes)):
                x1, y1, x2, y2 = boxes.xyxy[i].cpu().numpy().astype(int)
                conf = float(boxes.conf[i].cpu().numpy())

                # Clamp to image bounds
                x1 = max(0, x1)
                y1 = max(0, y1)
                x2 = min(width, x2)
                y2 = min(height, y2)

                detections.append({
                    'x': int(x1),
                    'y': int(y1),
                    'w': int(x2 - x1),
                    'h': int(y2 - y1),
                    'conf': conf,
                })

            if not detections:
                return None

            # Sort by y-position (top to bottom)
            detections.sort(key=lambda d: d['y'])

            # Calculate average confidence
            avg_confidence = sum(d['conf'] for d in detections) / len(detections)

            # Reject if average confidence too low
            if avg_confidence < self.CONFIDENCE_THRESHOLD:
                print(f"YOLO: avg confidence {avg_confidence:.2f} below threshold "
                      f"{self.CONFIDENCE_THRESHOLD}, rejecting", flush=True)
                return None

            # Flag for human review if confidence is mediocre
            is_flagged = avg_confidence < self.FLAG_THRESHOLD

            # Build bbox list and crop question images
            ai_bbox = []
            question_images = []
            for idx, det in enumerate(detections):
                q_num = idx + 1
                ai_bbox.append({
                    'q': q_num,
                    'x': det['x'],
                    'y': det['y'],
                    'w': det['w'],
                    'h': det['h'],
                })
                crop = image[det['y']:det['y'] + det['h'],
                             det['x']:det['x'] + det['w']]
                question_images.append(crop)

            num_detected = len(detections)

            # Also flag if detected count doesn't match expected
            if num_detected != num_questions:
                is_flagged = True
                print(f"YOLO: detected {num_detected} questions but expected "
                      f"{num_questions}, flagging", flush=True)

            print(f"YOLO: detected {num_detected} questions, "
                  f"avg confidence={avg_confidence:.2f}, flagged={is_flagged}",
                  flush=True)

            return {
                'question_images': question_images,
                'ai_confidence': round(avg_confidence, 4),
                'ai_bbox': ai_bbox,
                'num_questions_detected': num_detected,
                'extraction_method': 'ml_model',
                'is_flagged': is_flagged,
            }

        except Exception as e:
            import traceback
            print(f"YOLO: inference failed: {e}", flush=True)
            traceback.print_exc()
            return None
