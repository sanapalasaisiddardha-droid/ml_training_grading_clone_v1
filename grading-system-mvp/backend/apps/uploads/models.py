from django.db import models
import uuid


class AnswerKeyTemplate(models.Model):
    """
    Stores an answer key PDF and teacher-marked question boundaries.
    The answer key has the SAME layout as student answer sheets, so
    boundaries from this template can be applied to all student sheets.
    """
    template_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    test = models.OneToOneField('tests.Test', on_delete=models.CASCADE, related_name='answer_key_template')
    pdf_file = models.BinaryField()  # Store the answer key PDF
    page_count = models.IntegerField(default=0)
    boundaries = models.JSONField(default=list)
    # boundaries format:
    # [
    #   {"question": 1, "start_y": 0.0, "end_y": 0.18, "page": 1},
    #   {"question": 2, "start_y": 0.18, "end_y": 0.35, "page": 1},
    #   ...
    # ]
    # Y values are percentages (0.0 = top, 1.0 = bottom) relative to total stitched height
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"Answer Key for {self.test.test_name}"


class Submission(models.Model):
    submission_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    test = models.ForeignKey('tests.Test', on_delete=models.CASCADE)
    student = models.ForeignKey('students.Student', on_delete=models.CASCADE)
    submitted_at = models.DateTimeField(auto_now_add=True)
    status = models.CharField(
        max_length=20,
        choices=[('pending', 'Pending'), ('processed', 'Processed')],
        default='pending'
    )

    class Meta:
        unique_together = ('test', 'student')
        ordering = ['-submitted_at']

    def __str__(self):
        return f"{self.student.name} - {self.test.test_name}"


class AnswerSheet(models.Model):
    EXTRACTION_CHOICES = [
        ('ocr', 'OCR-Based'),
        ('gap', 'Gap Detection'),
        ('equal_split', 'Equal Split'),
        ('ml_model', 'ML Model'),
        ('template', 'Answer Key Template'),
    ]

    answer_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    submission = models.ForeignKey(Submission, on_delete=models.CASCADE, related_name='answers')
    question = models.ForeignKey('tests.Question', on_delete=models.CASCADE)
    image_data = models.BinaryField(null=True, blank=True)
    quality_score = models.DecimalField(max_digits=3, decimal_places=2, null=True, blank=True)
    confidence_level = models.CharField(
        max_length=10,
        choices=[('high', 'High'), ('medium', 'Medium'), ('low', 'Low')],
        null=True,
        blank=True
    )
    ocr_text = models.TextField(blank=True)
    processed_at = models.DateTimeField(null=True, blank=True)

    # Full page image for YOLO training (stores the original stitched page before splitting)
    full_page_image = models.BinaryField(null=True, blank=True)

    # ML tracking fields
    ai_confidence = models.FloatField(null=True, blank=True)
    ai_bbox = models.JSONField(default=list, blank=True)
    num_questions = models.IntegerField(null=True, blank=True)
    extraction_method = models.CharField(
        max_length=20,
        choices=EXTRACTION_CHOICES,
        null=True,
        blank=True
    )
    is_flagged = models.BooleanField(default=False)
    flagged_at = models.DateTimeField(null=True, blank=True)
    flag_reason = models.TextField(blank=True, default='')

    class Meta:
        unique_together = ('submission', 'question')
        ordering = ['question__question_number']

    def __str__(self):
        return f"{self.submission.student.name} - Q{self.question.question_number}"
