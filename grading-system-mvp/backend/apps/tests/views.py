from rest_framework import viewsets, status
from rest_framework.decorators import action, api_view
from rest_framework.response import Response
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from .models import Test, Question
from .serializers import TestSerializer, QuestionSerializer
import tempfile
import os
import cv2
import numpy as np
import uuid as uuid_mod
import json


class TestViewSet(viewsets.ModelViewSet):
    queryset = Test.objects.all()
    serializer_class = TestSerializer

    @action(detail=True, methods=['post'])
    def upload_question_paper(self, request, pk=None):
        """
        Step 1: Upload question paper PDF. Converts to page images for preview.
        Returns preview_id and page image URLs so teacher can mark question boundaries.
        """
        from pdf2image import convert_from_path
        from PIL import Image as PILImage

        test = self.get_object()
        question_paper = request.FILES.get('question_paper')

        if not question_paper:
            return Response({'error': 'question_paper file is required'}, status=status.HTTP_400_BAD_REQUEST)

        file_ext = os.path.splitext(question_paper.name)[1].lower() or '.pdf'
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext) as tmp:
            for chunk in question_paper.chunks():
                tmp.write(chunk)
            tmp_path = tmp.name

        try:
            if file_ext == '.pdf':
                page_images = convert_from_path(tmp_path, dpi=200)
            else:
                page_images = [PILImage.open(tmp_path)]

            num_pages = len(page_images)
            print(f"Question paper preview: {num_pages} pages", flush=True)

            # Save preview images and build a combined tall image
            preview_id = str(uuid_mod.uuid4())
            preview_dir = os.path.join(tempfile.gettempdir(), 'qp_previews')
            os.makedirs(preview_dir, exist_ok=True)

            page_heights = []
            page_urls = []
            total_width = 0

            for i, pg_img in enumerate(page_images):
                # Save individual page preview
                page_path = os.path.join(preview_dir, f'{preview_id}_page_{i}.jpg')
                pg_img.save(page_path, 'JPEG', quality=85)
                page_heights.append(pg_img.height)
                page_urls.append(f'/api/tests/qp-preview/{preview_id}/{i}/')
                total_width = max(total_width, pg_img.width)

            # Save combined image (all pages stacked) for cropping later
            combined_path = os.path.join(preview_dir, f'{preview_id}_combined.jpg')
            all_arrays = []
            for pg_img in page_images:
                arr = np.array(pg_img)
                # Pad narrower pages to match widest
                if arr.shape[1] < total_width:
                    pad = np.ones((arr.shape[0], total_width - arr.shape[1], 3), dtype=np.uint8) * 255
                    arr = np.hstack([arr, pad])
                all_arrays.append(arr)
            combined = np.vstack(all_arrays)
            combined_bgr = cv2.cvtColor(combined, cv2.COLOR_RGB2BGR)
            cv2.imwrite(combined_path, combined_bgr, [cv2.IMWRITE_JPEG_QUALITY, 90])
            total_height = combined.shape[0]

            del page_images, all_arrays, combined, combined_bgr

            print(f"  Preview saved: {preview_id}, {total_width}x{total_height}", flush=True)

            return Response({
                'preview_id': preview_id,
                'num_pages': num_pages,
                'page_urls': page_urls,
                'page_heights': page_heights,
                'total_width': total_width,
                'total_height': total_height,
            })

        except Exception as e:
            import traceback
            traceback.print_exc()
            return Response({'error': f'Failed to process question paper: {str(e)}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

    @action(detail=True, methods=['post'])
    def save_question_boundaries(self, request, pk=None):
        """
        Step 2: Save question boundaries marked by the teacher.
        Expects: preview_id, boundaries (list of y-positions as fractions 0-1)
        boundaries length = num_questions - 1 (dividers between questions)
        The full image is cropped at those positions.
        """
        test = self.get_object()
        preview_id = request.data.get('preview_id')
        boundaries = request.data.get('boundaries', [])

        if not preview_id:
            return Response({'error': 'preview_id is required'}, status=status.HTTP_400_BAD_REQUEST)

        questions = Question.objects.filter(test=test).order_by('question_number')
        num_questions = questions.count()

        if num_questions == 0:
            return Response({'error': 'No questions found'}, status=status.HTTP_400_BAD_REQUEST)

        if len(boundaries) != num_questions - 1:
            return Response({
                'error': f'Expected {num_questions - 1} boundaries, got {len(boundaries)}'
            }, status=status.HTTP_400_BAD_REQUEST)

        preview_dir = os.path.join(tempfile.gettempdir(), 'qp_previews')
        combined_path = os.path.join(preview_dir, f'{preview_id}_combined.jpg')

        if not os.path.exists(combined_path):
            return Response({'error': 'Preview expired. Please re-upload.'}, status=status.HTTP_404_NOT_FOUND)

        try:
            combined = cv2.imread(combined_path)
            total_height = combined.shape[0]

            # Convert fraction boundaries to pixel positions
            # boundaries are fractions (0-1) of total height
            y_positions = [0] + [int(b * total_height) for b in sorted(boundaries)] + [total_height]

            for i, question in enumerate(questions):
                y_start = y_positions[i]
                y_end = y_positions[i + 1]

                if y_end <= y_start:
                    continue

                section = combined[y_start:y_end]
                _, buffer = cv2.imencode('.jpg', section, [cv2.IMWRITE_JPEG_QUALITY, 90])
                question.question_image = buffer.tobytes()
                question.save(update_fields=['question_image'])
                print(f"  Q{question.question_number}: y={y_start}-{y_end} ({len(buffer.tobytes())} bytes)", flush=True)

            # Cleanup preview files
            import glob
            for f in glob.glob(os.path.join(preview_dir, f'{preview_id}*')):
                os.remove(f)

            return Response({
                'message': f'{num_questions} question images saved',
                'num_questions': num_questions,
            })

        except Exception as e:
            import traceback
            traceback.print_exc()
            return Response({'error': f'Failed to save boundaries: {str(e)}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class QuestionViewSet(viewsets.ModelViewSet):
    queryset = Question.objects.all()
    serializer_class = QuestionSerializer


def serve_question_image(request, question_id):
    """Serve question image bytes from the database."""
    question = get_object_or_404(Question, question_id=question_id)
    if not question.question_image:
        return HttpResponse(status=404)
    return HttpResponse(bytes(question.question_image), content_type='image/jpeg')


def serve_qp_preview(request, preview_id, page_idx):
    """Serve a question paper preview page image."""
    preview_dir = os.path.join(tempfile.gettempdir(), 'qp_previews')
    page_path = os.path.join(preview_dir, f'{preview_id}_page_{page_idx}.jpg')
    if not os.path.exists(page_path):
        return HttpResponse(status=404)
    with open(page_path, 'rb') as f:
        return HttpResponse(f.read(), content_type='image/jpeg')
