"""
YOLO Training Script for Question Detector

Usage:
    # Step 1: Build dataset from DB (via API or management command)
    curl -X POST http://localhost:8002/api/uploads/build-yolo-dataset/

    # Step 2: Train
    python train_yolo.py

    # Step 3: Copy best model
    cp runs/detect/question_detector/weights/best.pt models/question_detector.pt

Prerequisites:
    pip install ultralytics
    Dataset at: backend/training_data/data.yaml
"""
import os
import sys

# Add project root
BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def check_dataset():
    """Verify dataset exists and has enough samples."""
    data_yaml = os.path.join(BASE_DIR, 'training_data', 'data.yaml')
    if not os.path.exists(data_yaml):
        print("ERROR: No dataset found at training_data/data.yaml")
        print("Run: curl -X POST http://localhost:8002/api/uploads/build-yolo-dataset/")
        sys.exit(1)

    train_dir = os.path.join(BASE_DIR, 'training_data', 'images', 'train')
    val_dir = os.path.join(BASE_DIR, 'training_data', 'images', 'val')

    train_count = len([f for f in os.listdir(train_dir) if f.endswith('.jpg')]) if os.path.exists(train_dir) else 0
    val_count = len([f for f in os.listdir(val_dir) if f.endswith('.jpg')]) if os.path.exists(val_dir) else 0

    print(f"Dataset: {train_count} train, {val_count} val images")

    if train_count < 10:
        print(f"WARNING: Only {train_count} training images. Recommend 200+ for good results.")

    return data_yaml, train_count, val_count


def train(data_yaml, epochs=100, batch=16, imgsz=1280):
    """Train YOLO model on the question detection dataset."""
    try:
        from ultralytics import YOLO
    except ImportError:
        print("ERROR: ultralytics not installed. Run: pip install ultralytics")
        sys.exit(1)

    # Start from pretrained YOLOv8 nano (fastest, good for fine-tuning)
    model = YOLO('yolov8n.pt')

    print(f"\nStarting training:")
    print(f"  Data: {data_yaml}")
    print(f"  Epochs: {epochs}")
    print(f"  Batch size: {batch}")
    print(f"  Image size: {imgsz}")
    print()

    results = model.train(
        data=data_yaml,
        epochs=epochs,
        imgsz=imgsz,
        batch=batch,
        name='question_detector',
        patience=20,        # Early stopping
        save=True,
        save_period=10,     # Save checkpoint every 10 epochs
        plots=True,
        verbose=True,
    )

    # Copy best model to expected location
    best_model = os.path.join('runs', 'detect', 'question_detector', 'weights', 'best.pt')
    target_dir = os.path.join(BASE_DIR, 'models')
    os.makedirs(target_dir, exist_ok=True)
    target_path = os.path.join(target_dir, 'question_detector.pt')

    if os.path.exists(best_model):
        import shutil
        shutil.copy2(best_model, target_path)
        print(f"\nBest model copied to: {target_path}")
        print("The model will be automatically used by the grading system on next restart.")
    else:
        print(f"\nWARNING: Best model not found at {best_model}")

    return results


def evaluate():
    """Run evaluation on the trained model."""
    model_path = os.path.join(BASE_DIR, 'models', 'question_detector.pt')
    if not os.path.exists(model_path):
        print("No trained model found. Run training first.")
        return

    from ultralytics import YOLO
    model = YOLO(model_path)

    data_yaml = os.path.join(BASE_DIR, 'training_data', 'data.yaml')
    metrics = model.val(data=data_yaml)

    print(f"\nEvaluation Results:")
    print(f"  mAP50: {metrics.box.map50:.4f}")
    print(f"  mAP50-95: {metrics.box.map:.4f}")
    print(f"  Precision: {metrics.box.mp:.4f}")
    print(f"  Recall: {metrics.box.mr:.4f}")


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Train YOLO question detector')
    parser.add_argument('--epochs', type=int, default=100, help='Training epochs')
    parser.add_argument('--batch', type=int, default=16, help='Batch size')
    parser.add_argument('--imgsz', type=int, default=1280, help='Image size')
    parser.add_argument('--eval-only', action='store_true', help='Only evaluate existing model')
    args = parser.parse_args()

    if args.eval_only:
        evaluate()
    else:
        data_yaml, train_count, val_count = check_dataset()
        if train_count > 0:
            train(data_yaml, epochs=args.epochs, batch=args.batch, imgsz=args.imgsz)
        else:
            print("No training images. Cannot train.")
