from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tests', '0003_test_subject'),
    ]

    operations = [
        migrations.AddField(
            model_name='question',
            name='question_image',
            field=models.BinaryField(blank=True, null=True),
        ),
    ]
