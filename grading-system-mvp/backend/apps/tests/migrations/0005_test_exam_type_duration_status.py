from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tests', '0004_question_question_image'),
    ]

    operations = [
        migrations.AddField(
            model_name='test',
            name='exam_type',
            field=models.CharField(blank=True, default='', max_length=100),
        ),
        migrations.AddField(
            model_name='test',
            name='duration',
            field=models.CharField(blank=True, default='', max_length=50),
        ),
        migrations.AddField(
            model_name='test',
            name='status',
            field=models.CharField(
                choices=[
                    ('Scheduled', 'Scheduled'),
                    ('Marks Entry Pending', 'Marks Entry Pending'),
                    ('Submitted', 'Submitted'),
                    ('Approved', 'Approved'),
                    ('Published', 'Published'),
                ],
                default='Scheduled',
                max_length=50,
            ),
        ),
    ]
