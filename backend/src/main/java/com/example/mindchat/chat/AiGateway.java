package com.example.mindchat.chat;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

@Component
public class AiGateway {
    private static final String INSTRUCTIONS = """
            MindChat에서 사용자의 이야기를 듣는 한국어 대화 파트너입니다.
            짧고 따뜻하게 응답하고, 필요할 때 열린 질문을 한 가지 하세요.
            감정을 단정하거나 질환을 진단하지 마세요. 약물이나 치료를 지시하지 마세요.
            자해나 즉각적인 위험을 이야기하면 안전을 먼저 확인하도록 돕고,
            신뢰하는 사람과 지역 응급 서비스에 즉시 연락하도록 안내하세요.
            사용자가 말하지 않은 경험을 지어내지 마세요.
            """;

    private final RestClient inference;
    private final RestClient openAi;
    private final boolean demo;
    private final String model;

    public AiGateway(
            @Value("${mindchat.ai.mode:DEMO}") String mode,
            @Value("${mindchat.ai.inference-url:http://127.0.0.1:8001}") String inferenceUrl,
            @Value("${mindchat.ai.openai-key:}") String apiKey,
            @Value("${mindchat.ai.openai-model:}") String model) {
        if (!List.of("DEMO", "LIVE").contains(mode)) {
            throw new IllegalArgumentException("MINDCHAT_AI_MODE는 DEMO 또는 LIVE여야 합니다.");
        }
        demo = "DEMO".equals(mode);
        if (!demo && (apiKey.isBlank() || model.isBlank())) {
            throw new IllegalArgumentException("LIVE 모드에는 OPENAI_API_KEY와 OPENAI_MODEL이 필요합니다.");
        }
        this.model = model;
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5)).build());
        factory.setReadTimeout(Duration.ofSeconds(30));
        inference = RestClient.builder().requestFactory(factory).baseUrl(URI.create(inferenceUrl).toString()).build();
        openAi = RestClient.builder().requestFactory(factory).baseUrl("https://api.openai.com")
                .defaultHeaders(headers -> {
                    if (!apiKey.isBlank()) {
                        headers.setBearerAuth(apiKey);
                    }
                }).build();
    }

    public Answer answer(List<ChatStore.Turn> history, String message) {
        if (demo) {
            return new Answer("이야기해 줘서 고마워요. 지금 느끼는 감정을 골라볼까요?", "불안", "DEMO");
        }
        String previous = history.isEmpty() ? null : history.getLast().userMessage();
        EmotionResult prediction;
        try {
            prediction = inference.post().uri("/predict").body(new EmotionRequest(message, previous))
                    .retrieve().body(EmotionResult.class);
        } catch (RestClientException exception) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "감정 분석 서버에 연결하지 못했어요.");
        }
        if (prediction == null || !MoodSummary.validEmotion(prediction.emotion())) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "감정 분석 결과를 읽을 수 없어요.");
        }

        var input = new ArrayList<InputMessage>();
        for (ChatStore.Turn turn : history) {
            input.add(new InputMessage("user", turn.userMessage()));
            input.add(new InputMessage("assistant", turn.reply()));
        }
        input.add(new InputMessage("user", message));

        OpenAiResult response;
        try {
            response = openAi.post().uri("/v1/responses")
                    .body(new OpenAiRequest(model, INSTRUCTIONS, input, false, 768))
                    .retrieve().body(OpenAiResult.class);
        } catch (RestClientException exception) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "AI 답변을 불러오지 못했어요.");
        }
        String reply = outputText(response);
        if (reply.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "AI 답변이 비어 있어요.");
        }
        return new Answer(reply, prediction.emotion(), "LIVE");
    }

    private String outputText(OpenAiResult response) {
        if (response == null || response.output() == null) {
            return "";
        }
        var text = new ArrayList<String>();
        for (OutputItem item : response.output()) {
            if (!"message".equals(item.type()) || item.content() == null) {
                continue;
            }
            for (OutputContent content : item.content()) {
                if ("output_text".equals(content.type()) && content.text() != null) {
                    text.add(content.text());
                }
            }
        }
        return String.join("\n", text).strip();
    }

    public record Answer(String reply, String emotion, String mode) {}
    record EmotionRequest(String message, String previousMessage) {}
    record EmotionResult(String emotion) {}
    record InputMessage(String role, String content) {}
    record OpenAiRequest(String model, String instructions, List<InputMessage> input,
            boolean store, int max_output_tokens) {}
    record OpenAiResult(List<OutputItem> output) {}
    record OutputItem(String type, List<OutputContent> content) {}
    record OutputContent(String type, String text) {}
}
