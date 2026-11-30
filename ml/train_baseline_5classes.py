from collections import Counter
from pathlib import Path
import argparse
from random import Random

import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report
from sklearn.pipeline import make_pipeline

from compare_emotion_context import LABELS, input_text, load_rows


def merge_label(label):
    return "슬픔" if label == "상처" else label


def print_report(title, actual, predicted, labels):
    print(f"\n[{title}]")
    print(f"Accuracy: {accuracy_score(actual, predicted):.4f}")
    print(classification_report(
        actual, predicted, labels=labels, digits=4, zero_division=0
    ))
    anxiety_as_sadness = sum(
        true_label == "불안" and pred_label == "슬픔"
        for true_label, pred_label in zip(actual, predicted, strict=True)
    )
    print(f"불안 → 슬픔: {anxiety_as_sadness:,}건")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--balance",
        action="store_true",
        help="각 감정의 학습 데이터 수를 가장 작은 클래스에 맞춥니다.",
    )
    args = parser.parse_args()
    train = load_rows("Training")
    validation = load_rows("Validation")

    validation_ids = {row.talk_id for row in validation if row.talk_id}
    validation_texts = {row.hs01 for row in validation}
    clean_train = [
        row for row in train
        if row.talk_id not in validation_ids and row.hs01 not in validation_texts
    ]

    labels = [label for label in LABELS if label != "상처"]
    if args.balance:
        rows_by_label = {label: [] for label in labels}
        for row in clean_train:
            rows_by_label[merge_label(row.label)].append(row)

        samples_per_label = min(len(rows) for rows in rows_by_label.values())
        if samples_per_label == 0:
            raise ValueError("학습 데이터가 없는 감정이 있습니다.")

        rng = Random(42)
        clean_train = [
            row
            for label in labels
            for row in rng.sample(rows_by_label[label], samples_per_label)
        ]
    y_train = [merge_label(row.label) for row in clean_train]
    y_val = [merge_label(row.label) for row in validation]
    validation_hs01 = [row.hs01 for row in validation]

    print(f"학습: {len(clean_train):,}건, 검증: {len(validation):,}건")
    print("학습 라벨 분포:", dict(Counter(y_train)))

    models_dir = Path(__file__).resolve().parent / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    for name, use_context, old_filename in [
        ("hs01", False, "emotion_baseline_v2.joblib"),
        ("hs01_hs02", True, "emotion_hs01_hs02.joblib"),
    ]:
        x_train = [input_text(row, use_context) for row in clean_train]
        x_val = [input_text(row, use_context) for row in validation]

        model = make_pipeline(
            TfidfVectorizer(
                analyzer="char", ngram_range=(2, 4),
                min_df=3, max_features=100_000,
            ),
            LogisticRegression(max_iter=500, class_weight="balanced"),
        )
        # model.fit(x_train, y_train)
        # print_report(f"새 5감정 모델 / {name} 입력", y_val, model.predict(x_val), labels)
        # joblib.dump(model, models_dir / f"emotion_5classes_{name}.joblib")
        model.fit(x_train, y_train)

        if args.balance:
            full_model_path = models_dir / f"emotion_5classes_{name}.joblib"
            if full_model_path.is_file():
                full_model = joblib.load(full_model_path)
                print_report(
                    f"전체 데이터 5감정 모델 / {name} 입력",
                    y_val,
                    full_model.predict(x_val),
                    labels,
                )

        training_type = "감정별 동일 건수" if args.balance else "전체 데이터"
        print_report(
            f"{training_type} 5감정 모델 / {name} 입력",
            y_val,
            model.predict(x_val),
            labels,
        )

        balance_suffix = "_undersampled" if args.balance else ""
        model_path = models_dir / f"emotion_5classes_{name}{balance_suffix}.joblib"
        joblib.dump(model, model_path)
        print(f"모델 저장: {model_path}")

        if use_context:
            print_report(
                "새 5감정 두 발화 모델 / 첫 발화만 입력",
                y_val, model.predict(validation_hs01), labels,
            )

        old_path = models_dir / old_filename
        if old_path.is_file():
            old_model = joblib.load(old_path)
            old_predictions = [merge_label(label) for label in old_model.predict(x_val)]
            print_report(
                f"기존 6감정 모델을 5감정으로 평가 / {name} 입력",
                y_val, old_predictions, labels,
            )


if __name__ == "__main__":
    main()