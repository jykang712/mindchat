import os
from contextlib import asynccontextmanager
from pathlib import Path

import torch
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field
from transformers import AutoModelForSequenceClassification, AutoTokenizer

LABELS = {"기쁨", "불안", "슬픔", "분노", "당황"}

MODELS_DIR = Path(__file__).resolve().parent / "models"

# def load_checkpoint(variable: str, device: torch.device):
    # configured_path = os.environ.get(variable)
    # if not configured_path:
    #     raise RuntimeError(f"{variable}에 5감정 모델 폴더를 지정하세요.")
    # path = Path(configured_path).expanduser().resolve()
def load_checkpoint(variable: str, folder_name: str, device: torch.device):
    configured_path = os.environ.get(variable)
    path = Path(configured_path or (MODELS_DIR / folder_name)).expanduser().resolve()
    tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
    model = AutoModelForSequenceClassification.from_pretrained(path, local_files_only=True)
    if model.config.num_labels != len(LABELS) or set(model.config.id2label.values()) != LABELS:
        raise RuntimeError(f"{variable}의 config.json에 5감정 id2label 매핑이 필요합니다.")
    model.to(device).eval()
    return tokenizer, model


@asynccontextmanager
async def lifespan(app: FastAPI):
    max_length = int(os.environ.get("MINDCHAT_MODEL_MAX_LENGTH", "256"))
    if not 4 <= max_length <= 512:
        raise RuntimeError("MINDCHAT_MODEL_MAX_LENGTH는 4~512여야 합니다.")
    app.state.max_length = max_length
    app.state.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    # app.state.single = load_checkpoint("MINDCHAT_HS01_PATH", app.state.device)
    # app.state.paired = load_checkpoint("MINDCHAT_HS01_HS02_PATH", app.state.device)
    app.state.single = load_checkpoint(
        "MINDCHAT_HS01_PATH",
        "klue_bert_5classes_hs01_unweighted",
        app.state.device,
    )
    app.state.paired = load_checkpoint(
        "MINDCHAT_HS01_HS02_PATH",
        # "klue_bert_5classes_hs01-hs02_unweighted",
        "bert5_h12_uw_e3_lr2e-05_wd0.01",
        app.state.device,
    )
    yield


app = FastAPI(lifespan=lifespan)


class PredictRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    previousMessage: str | None = Field(default=None, min_length=1, max_length=1000)


class PredictResponse(BaseModel):
    emotion: str
    modelInput: str


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/predict", response_model=PredictResponse)
def predict(body: PredictRequest, request: Request):
    current = body.message.strip()
    previous = body.previousMessage.strip() if body.previousMessage is not None else None
    if not current or previous == "":
        raise HTTPException(status_code=422, detail="메시지는 비워 둘 수 없습니다.")

    if previous is None:
        tokenizer, model = request.app.state.single
        inputs = (current,)
        model_input = "HS01"
    else:
        tokenizer, model = request.app.state.paired
        inputs = (previous, current)
        model_input = "HS01+HS02"

    encoded = tokenizer(
        *inputs, truncation=True, max_length=request.app.state.max_length, return_tensors="pt"
    )
    with torch.inference_mode():
        label_id = model(**encoded.to(request.app.state.device)).logits.argmax(dim=-1).item()

    return PredictResponse(emotion=model.config.id2label[label_id], modelInput=model_input)
