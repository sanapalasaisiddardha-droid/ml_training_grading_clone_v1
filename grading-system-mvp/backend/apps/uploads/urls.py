from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    SubmissionViewSet, AnswerSheetViewSet, serve_answer_image,
    flag_answer_sheet, extraction_stats, serve_scan_thumbnail,
    serve_full_page_image, export_training_data, build_yolo_dataset,
    upload_answer_key, save_answer_key_boundaries, serve_answer_key_preview,
    get_answer_key_info, precision_metrics,
)

router = DefaultRouter()
router.register(r'submissions', SubmissionViewSet, basename='submission')
router.register(r'answers', AnswerSheetViewSet, basename='answersheet')

urlpatterns = [
    path('answer-image/<uuid:answer_id>/', serve_answer_image, name='serve-answer-image'),
    path('full-page-image/<uuid:answer_id>/', serve_full_page_image, name='serve-full-page-image'),
    path('flag-answer-sheet/', flag_answer_sheet, name='flag-answer-sheet'),
    path('extraction-stats/', extraction_stats, name='extraction-stats'),
    path('export-training-data/', export_training_data, name='export-training-data'),
    path('build-yolo-dataset/', build_yolo_dataset, name='build-yolo-dataset'),
    path('scan-thumbnail/<str:scan_id>/<int:page_idx>/', serve_scan_thumbnail, name='serve-scan-thumbnail'),
    # Answer Key Template endpoints
    path('answer-key/upload/', upload_answer_key, name='upload-answer-key'),
    path('answer-key/save-boundaries/', save_answer_key_boundaries, name='save-answer-key-boundaries'),
    path('answer-key/<uuid:test_id>/preview/<int:page_idx>/', serve_answer_key_preview, name='serve-answer-key-preview'),
    path('answer-key/<uuid:test_id>/info/', get_answer_key_info, name='get-answer-key-info'),
    # Precision metrics
    path('precision-metrics/', precision_metrics, name='precision-metrics'),
    path('', include(router.urls)),
]
