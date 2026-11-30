import argparse
import json
from collections import Counter
from pathlib import Path
from random import Random

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import Subset
from sklearn.metrics import accuracy_score, precision_recall_fscore_support
from transformers import (
    AutoModelForSequenceClassification,
    AutoTokenizer,
    Trainer,
    TrainingArguments,
    set_seed,
)

from train_klue_bert import LABELS, MODEL_ID, EmotionDataset, load_rows


MODELS = Path(__file__).resolve().parent / "models"
FIVE_LABELS = [label for label in LABELS if label != "상처"]
FIVE_IDS = {label: index for index, label in enumerate(FIVE_LABELS)}
SEED = 42
MAX_LENGTH = 256


def merge_label(label):
    return "슬픔" if label == "상처" else label


class FiveEmotionDataset(EmotionDataset):
    def __init__(self, rows, tokenizer, use_context):
        super().__init__(rows, tokenizer, use_context, MAX_LENGTH)
        self.labels = [FIVE_IDS[merge_label(row.label)] for row in rows]


class WeightedTrainer(Trainer):
    def __init__(self, *args, class_weights, **kwargs):
        super().__init__(*args, **kwargs)
        self.class_weights = class_weights
        self.model_accepts_loss_kwargs = False

    def compute_loss(
        self, model, inputs, return_outputs=False, num_items_in_batch=None
    ):
        model_inputs = dict(inputs)
        labels = model_inputs.pop("labels")
        outputs = model(**model_inputs)
        logits = outputs.logits.float()
        weights = self.class_weights.to(logits.device)
        loss = F.cross_entropy(logits, labels, weight=weights)
        return (loss, outputs) if return_outputs else loss


def score_predictions(actual, predicted):
    precision, recall, f1, _ = precision_recall_fscore_support(
        actual,
        predicted,
        labels=list(range(len(FIVE_LABELS))),
        zero_division=0,
    )
    sadness = FIVE_IDS["슬픔"]
    return {
        "accuracy": float(accuracy_score(actual, predicted)),
        "macro_f1": float(f1.mean()),
        "sadness_precision": float(precision[sadness]),
        "sadness_recall": float(recall[sadness]),
        "sadness_f1": float(f1[sadness]),
    }


def training_metrics(result):
    return score_predictions(
        result.label_ids, np.argmax(result.predictions, axis=-1)
    )

def run_name(args, variant):
    input_tag = {"hs01": "h1", "hs01-hs02": "h12"}[args.input]
    variant_tag = {
        "unweighted": "uw",
        "weighted": "w",
        "merged-six": "m6",
        "all": "all",
    }[variant]

    return (
        f"bert5_{input_tag}_{variant_tag}_e{args.epochs}"
        f"_lr{args.learning_rate:g}_wd{args.weight_decay:g}"
    )


def train_five(args, variant, train_dataset, val_dataset, tokenizer, weights):
    set_seed(SEED)
    # output_dir = MODELS / f"klue_bert_5classes_{args.input}_{variant}"
    # output_dir = MODELS / f"klue_bert_5classes_{args.input}_{variant}_{args.epochs}ep_curves"
    output_dir = MODELS / run_name(args, variant)

    sample_indices = sorted(
        Random(SEED).sample(
            range(len(train_dataset)),
            k=min(4096, len(train_dataset)),
        )
    )
    train_sample = Subset(train_dataset, sample_indices)

    model = AutoModelForSequenceClassification.from_pretrained(
        MODEL_ID,
        num_labels=len(FIVE_LABELS),
        id2label=dict(enumerate(FIVE_LABELS)),
        label2id=FIVE_IDS,
        use_safetensors=True,
    )
    options = dict(
        model=model,
        args=TrainingArguments(
            output_dir=str(output_dir),
            # learning_rate=2e-5,
            learning_rate=args.learning_rate,
            weight_decay=args.weight_decay,
            num_train_epochs=args.epochs,
            per_device_train_batch_size=args.batch_size,
            per_device_eval_batch_size=args.batch_size,
            eval_strategy="epoch",
            save_strategy="epoch",
            save_total_limit=1,
            save_only_model=True,
            load_best_model_at_end=True,
            # metric_for_best_model="macro_f1",
            metric_for_best_model="eval_validation_macro_f1",
            greater_is_better=True,
            report_to="none",
            seed=SEED,
        ),
        train_dataset=train_dataset,
        # eval_dataset=val_dataset,
        eval_dataset={
            "train_sample": train_sample,
            "validation": val_dataset,
        },
        processing_class=tokenizer,
        compute_metrics=training_metrics,
    )
    if variant == "weighted":
        trainer = WeightedTrainer(**options, class_weights=weights)
    else:
        trainer = Trainer(**options)

    trainer.train()
    trainer.save_model(str(output_dir))
    # metrics = trainer.evaluate()
    metrics = trainer.evaluate(eval_dataset=val_dataset)
    trainer.save_metrics("eval", metrics)
    trainer.save_state()
    return {
        key.removeprefix("eval_"): metrics[key]
        for key in (
            "eval_accuracy", "eval_macro_f1", "eval_sadness_precision",
            "eval_sadness_recall", "eval_sadness_f1",
        )
    }


def evaluate_saved_six(args, validation, model_path, use_context):
    tokenizer = AutoTokenizer.from_pretrained(model_path)
    model = AutoModelForSequenceClassification.from_pretrained(model_path)
    if set(model.config.id2label.values()) != set(LABELS):
        raise ValueError(f"기존 6감정 모델의 라벨을 확인해 주세요: {model_path}")

    dataset = EmotionDataset(validation, tokenizer, use_context, MAX_LENGTH)
    trainer = Trainer(
        model=model,
        processing_class=tokenizer,
        args=TrainingArguments(
            output_dir="/content/mindchat_6class_eval",
            per_device_eval_batch_size=args.batch_size,
            report_to="none",
        ),
    )
    logits = trainer.predict(dataset).predictions
    predicted = [
        FIVE_IDS[merge_label(model.config.id2label[int(index)])]
        for index in np.argmax(logits, axis=-1)
    ]
    actual = [FIVE_IDS[merge_label(row.label)] for row in validation]
    return score_predictions(actual, predicted)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", choices=("hs01", "hs01-hs02"), required=True)
    parser.add_argument(
        "--variant",
        choices=("all", "unweighted", "weighted", "merged-six"),
        default="all",
    )
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=8)
    # 학습률 및 가중치 감쇠 하이퍼 튜닝
    parser.add_argument("--learning-rate", type=float, default=2e-5)
    parser.add_argument("--weight-decay", type=float, default=0.0)
    args = parser.parse_args()

    if args.epochs < 1 or args.batch_size < 1:
        parser.error("--epochs와 --batch-size는 1 이상이어야 합니다.")

    use_context = args.input == "hs01-hs02"
    input_name = args.input.replace("-", "_")
    old_path = MODELS / f"klue_bert_{input_name}"
    if args.variant in ("all", "merged-six") and not (old_path / "config.json").is_file():
        raise FileNotFoundError(f"기존 6감정 모델 폴더를 확인해 주세요: {old_path}")

    train = load_rows("Training")
    validation = load_rows("Validation")
    validation_ids = {row.talk_id for row in validation if row.talk_id}
    validation_texts = {row.hs01 for row in validation}
    clean_train = [
        row for row in train
        if row.talk_id not in validation_ids and row.hs01 not in validation_texts
    ]
    if not clean_train or not validation:
        raise ValueError("학습 또는 검증 데이터가 비어 있습니다.")

    counts = Counter(merge_label(row.label) for row in clean_train)
    if any(counts[label] == 0 for label in FIVE_LABELS):
        raise ValueError("학습 데이터가 없는 감정이 있습니다.")
    print(f"입력: {args.input} | 학습: {len(clean_train):,}건 | 검증: {len(validation):,}건")
    print("학습 라벨 분포:", dict(counts))

    results = {}
    if args.variant in ("all", "merged-six"):
        print("\n기존 6감정 모델을 5감정 기준으로 평가")
        results["merged-six"] = evaluate_saved_six(
            args, validation, old_path, use_context
        )
        torch.cuda.empty_cache()

    if args.variant != "merged-six":
        tokenizer = AutoTokenizer.from_pretrained(MODEL_ID)
        train_dataset = FiveEmotionDataset(clean_train, tokenizer, use_context)
        val_dataset = FiveEmotionDataset(validation, tokenizer, use_context)

        weights = torch.tensor([
            len(clean_train) / (len(FIVE_LABELS) * counts[label])
            for label in FIVE_LABELS
        ], dtype=torch.float32)
        variants = ("unweighted", "weighted") if args.variant == "all" else (args.variant,)

        for variant in variants:
            print(f"\n5감정 모델 학습: {variant}")
            if variant == "weighted":
                print("클래스 가중치:", dict(zip(FIVE_LABELS, weights.tolist())))
            results[variant] = train_five(
                args, variant, train_dataset, val_dataset, tokenizer, weights
            )
            torch.cuda.empty_cache()

    print("\n모델 | Accuracy | Macro F1 | 슬픔 정밀도 | 슬픔 재현율 | 슬픔 F1")
    for variant, scores in results.items():
        values = " | ".join(f"{value:.4f}" for value in scores.values())
        print(f"{variant} | {values}")

    MODELS.mkdir(parents=True, exist_ok=True)
    # result_path = MODELS / f"klue_bert_comparison_{input_name}_{args.variant}.json"
    # result_path = MODELS / (
    #     f"klue_bert_comparison_{input_name}_{args.variant}_{args.epochs}ep_curves.json"
    # )
    result_path = MODELS / f"{run_name(args, args.variant)}_eval.json"
    result_path.write_text(
        json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"비교 결과 저장: {result_path}")


if __name__ == "__main__":
    main()