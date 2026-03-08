from rest_framework import serializers
from django.db.models import Sum
from .models import Test, Question

class QuestionSerializer(serializers.ModelSerializer):
    class Meta:
        model = Question
        fields = '__all__'

class TestSerializer(serializers.ModelSerializer):
    questions = QuestionSerializer(many=True, read_only=True)
    max_marks_total = serializers.SerializerMethodField()

    class Meta:
        model = Test
        fields = '__all__'

    def get_max_marks_total(self, obj):
        total = obj.questions.aggregate(total=Sum('max_marks'))['total']
        return float(total) if total is not None else 0
