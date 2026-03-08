from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    SubmissionViewSet, AnswerSheetViewSet, serve_answer_image,
    flag_answer_sheet, extraction_stats, serve_scan_thumbnail,
)

router = DefaultRouter()
router.register(r'submissions', SubmissionViewSet, basename='submission')
router.register(r'answers', AnswerSheetViewSet, basename='answersheet')

urlpatterns = [
    path('answer-image/<uuid:answer_id>/', serve_answer_image, name='serve-answer-image'),
    path('flag-answer-sheet/', flag_answer_sheet, name='flag-answer-sheet'),
    path('extraction-stats/', extraction_stats, name='extraction-stats'),
    path('scan-thumbnail/<str:scan_id>/<int:page_idx>/', serve_scan_thumbnail, name='serve-scan-thumbnail'),
    path('', include(router.urls)),
]
