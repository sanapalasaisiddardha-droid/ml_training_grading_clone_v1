from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import TestViewSet, QuestionViewSet, serve_question_image, serve_qp_preview

router = DefaultRouter()
router.register(r'tests', TestViewSet, basename='test')
router.register(r'questions', QuestionViewSet, basename='question')

urlpatterns = [
    path('', include(router.urls)),
    path('question-image/<str:question_id>/', serve_question_image, name='serve-question-image'),
    path('qp-preview/<str:preview_id>/<int:page_idx>/', serve_qp_preview, name='serve-qp-preview'),
]
