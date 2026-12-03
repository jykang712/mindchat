# MindChat

**한국어 대화에서 감정을 분석하고, 감정 기록을 달력·자가검사·상담기관 안내로 연결하는 챗봇입니다.**

동아대학교 도전학기제 프로젝트

![React](https://img.shields.io/badge/React-Vite-2563EB?style=flat-square&logo=react&logoColor=white)
![Java](https://img.shields.io/badge/Java-21-B45309?style=flat-square)
![Spring Boot](https://img.shields.io/badge/Spring_Boot-API-3F6212?style=flat-square&logo=springboot&logoColor=white)
![MariaDB](https://img.shields.io/badge/MariaDB-Flyway-334155?style=flat-square&logo=mariadb&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-%EA%B0%90%EC%A0%95_%EC%B6%94%EB%A1%A0-0F766E?style=flat-square&logo=fastapi&logoColor=white)
![KLUE-BERT](https://img.shields.io/badge/KLUE--BERT-5%EA%B0%90%EC%A0%95-6D28D9?style=flat-square)

[시연](#서비스-시연) · [주요 기능](#주요-기능) · [모델 실험](#모델-실험) · [시스템 구조](#시스템-구조) · [로컬 실행](#로컬-실행)

## 서비스 시연

로컬 환경에서 구동한 서비스를 화면 녹화로 시연했습니다.

**채팅 → 감정 확인 및 저장 → 월별 감정 달력 → 자가검사 권유 → 상담기관 안내**

[▶ MindChat 시연 영상 보기](https://github.com/jykang712/mindchat/issues/1#issue-6761012109)


| 채팅과 감정 분석 | 월별 감정 달력 |
| --- | --- |
| ![채팅과 감정 분석 화면](<mindchat_docs/images/오늘의대화_스크린샷 2026-12-03 142656.png>) | ![월별 감정 달력 화면](<mindchat_docs/images/마음기록_스크린샷 2026-12-03 142803.png>) |


## 주요 기능

| 기능 | 구현 내용 |
| --- | --- |
| 대화 및 감정 분류 | 첫 메시지는 단일 발화 모델로, 이후 메시지는 직전·현재 발화를 함께 입력하는 모델로 분석합니다. 감정은 분노·슬픔·불안·당황·기쁨으로 분류합니다. |
| 감정 기록과 달력 | 예측 결과를 확인하거나 수정한 뒤 저장할 수 있습니다. 월별 달력에서 날짜별 대표 감정과 이전 기록을 확인할 수 있습니다. |
| 자가검사 및 상담기관 안내 | 최근 14일 중 슬픔 또는 불안이 대표 감정인 날이 각각 8일 이상이면 PHQ-9 또는 GAD-7 자가검사를 권유합니다. 검사 결과 화면에서 상담기관 링크를 확인할 수 있습니다. |
| 챗봇 응답 모드 | 데모 모드는 백엔드에 미리 정의된 답변을 반환합니다. OpenAI API 연동 모드에서는 API로 답변을 생성합니다. |

## 모델 실험

감성대화 말뭉치에서 검증 세트와 대화 ID 또는 정규화한 첫 발화가 겹치는 학습 샘플 6,382건을 제외했습니다. **학습 45,246건과 검증 6,640건**을 기준으로 TF-IDF + 로지스틱 회귀와 KLUE-BERT를 비교했습니다. 상처와 슬픔의 정분류·교차 오분류 사례 80건을 검토한 뒤, 두 감정에 걸쳐 나타난 외로움과 소외감을 근거로 서비스의 감정 분류에서 상처를 슬픔에 포함했습니다.

### 두 발화 입력 기준 검증 결과

| 모델 및 학습 방식 | 정확도 | Macro F1 |
| --- | ---: | ---: |
| TF-IDF + 로지스틱 회귀 · 6감정 모델의 예측을 5감정으로 통합 | 75.24% | 0.7510 |
| TF-IDF + 로지스틱 회귀 · 5감정으로 전체 재학습 (45,246건) | 74.58% | 0.7457 |
| TF-IDF + 로지스틱 회귀 · 5감정으로 감정별 동일 건수 재학습 (24,970건) | 72.47% | 0.7252 |
| **KLUE-BERT + 하이퍼파라미터튜닝 · 최종 5감정 모델** | **79.37%** | **0.7918** |

가장 적은 기쁨에 맞춰 감정별로 4,994건씩 추출한 실험에서는, 전체 학습 데이터로 재학습한 경우보다 Macro F1이 낮았습니다. 이 결과를 바탕으로 최종 학습에는 45,246건을 사용했습니다. KLUE-BERT 미세 조정에서는 클래스 가중치 적용 여부, 에폭, 배치 크기, 학습률을 비교하고 학습·검증 지표의 변화를 통해 과적합 징후를 점검했습니다.

## 시스템 구조

```mermaid
flowchart LR
    Web["React / Vite"] <-->|"채팅·감정 기록 API"| Backend["Spring Boot"]
    Backend <-->|"대화·감정 기록 저장 및 조회"| DB[("MariaDB")]
    Backend <-->|"감정 분류 요청 및 결과"| ML["FastAPI / KLUE-BERT"]
    Backend -.->|"연동 모드에서 답변 생성"| AI["OpenAI API"]
```

| 디렉터리 | 역할 |
| --- | --- |
| [`frontend/`](frontend/) | 채팅, 감정 달력, 자가검사와 상담기관 안내 화면 |
| [`backend/`](backend/) | Spring Boot API, 챗봇 응답, 대화·감정 기록 관리 및 DB 마이그레이션 |
| [`ml/`](ml/) | KLUE-BERT 모델을 사용하는 FastAPI 감정 추론 서버 |

## 로컬 실행

```bash
git clone https://github.com/jykang712/mindchat.git
cd mindchat
```

1. **데이터베이스** — MariaDB에 `mindchat` 데이터베이스를 준비하고, Spring Boot의 데이터소스 접속 정보를 로컬 설정에 맞춥니다. DB 비밀번호는 `MINDCHAT_DB_PASSWORD`로 설정합니다.
2. **감정 추론 서버** — 단일 발화 및 두 발화 모델 파일을 각각 준비하고 ML 서버 환경에 `MINDCHAT_HS01_PATH`와 `MINDCHAT_HS01_HS02_PATH`를 지정합니다. FastAPI 서버를 구동한 뒤 포트 `8001`의 추론 API가 응답하는지 확인합니다.
3. **백엔드** — Java 21 환경에서 `backend/`의 Spring Boot 애플리케이션을 실행합니다. 로컬 기본 구성은 백엔드 포트 `8081`, 감정 추론 서버 주소 `http://127.0.0.1:8001`입니다. 데모 모드에서는 OpenAI API 키 없이 미리 정의된 채팅 응답을 확인할 수 있습니다.
4. **프론트엔드** — 별도 터미널에서 아래 명령을 실행한 뒤, Vite가 출력하는 로컬 주소를 엽니다.

```bash
cd frontend
npm install
npm run dev
```
