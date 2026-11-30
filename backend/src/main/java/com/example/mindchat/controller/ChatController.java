package com.example.mindchat.controller;

import com.example.mindchat.chat.AiGateway;
import com.example.mindchat.chat.ChatStore;
import com.example.mindchat.chat.GuestSession;
import com.example.mindchat.chat.MoodSummary;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api")
public class ChatController {
    private static final ZoneId KOREA = ZoneId.of("Asia/Seoul");
    private static final String WRITE_HEADER = "X-Mindchat-Request=1";
    private final GuestSession session;
    private final ChatStore store;
    private final AiGateway ai;
    private final MoodSummary moods;

    public ChatController(GuestSession session, ChatStore store, AiGateway ai, MoodSummary moods) {
        this.session = session;
        this.store = store;
        this.ai = ai;
        this.moods = moods;
    }

    @ModelAttribute
    public void disableCaching(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    @PostMapping(value = "/session", headers = WRITE_HEADER)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void startSession(HttpServletRequest request, HttpServletResponse response) {
        session.ensure(request, response);
    }

    @GetMapping("/chat/rooms/{date}")
    public RoomResponse room(HttpServletRequest request,
            @PathVariable @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        LocalDate today = today();
        if (date.isAfter(today)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "미래 날짜는 열 수 없어요.");
        }
        String userId = session.userId(request);
        Long roomId = userId == null ? null : store.findRoom(userId, date);
        List<ChatStore.Turn> turns = roomId == null ? List.of() : store.turns(roomId);
        return new RoomResponse(roomId, date, !date.equals(today), turns);
    }

    @PostMapping(value = "/chat/messages", headers = WRITE_HEADER)
    public MessageResponse reply(HttpServletRequest request, @Valid @RequestBody ChatRequest body) {
        LocalDate date = today();
        if (!date.equals(body.roomDate())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "오늘의 대화에서 다시 전송해 주세요.");
        }
        String userId = session.requireUserId(request);
        String message = body.message().strip();
        String requestId = body.requestId().toString();
        long roomId = store.openRoom(userId, date);
        List<ChatStore.Turn> history = store.recentTurns(roomId, 6);
        ChatStore.Turn existing = store.findRequest(roomId, requestId);
        if (existing != null) {
            return toResponse(roomId, store.matchingRequest(existing, message));
        }
        int lastTurn = history.isEmpty() ? 0 : history.getLast().turnNo();
        AiGateway.Answer answer = ai.answer(history, message);
        return toResponse(roomId, store.append(userId, roomId, lastTurn, requestId, message, answer));
    }

    @PutMapping(value = "/chat/turns/{turnId}/emotion", headers = WRITE_HEADER)
    public ChatStore.Turn confirm(HttpServletRequest request, @PathVariable long turnId,
            @Valid @RequestBody EmotionRequest body) {
        boolean confirmation = "CONFIRMED".equals(body.status()) && MoodSummary.validEmotion(body.emotion());
        boolean abstention = "ABSTAINED".equals(body.status()) && body.emotion() == null;
        if (!confirmation && !abstention) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "선택할 수 없는 감정 또는 상태예요.");
        }
        return store.confirm(session.requireUserId(request), turnId, today(), body.status(), body.emotion());
    }

    @GetMapping("/mood/days")
    public List<MoodSummary.Day> days(HttpServletRequest request,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
        if (from.isAfter(to) || ChronoUnit.DAYS.between(from, to) > 62) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "조회 기간을 63일 이내로 선택해 주세요.");
        }
        return moods.days(session.userId(request), from, to);
    }

    @GetMapping("/screening/status")
    public MoodSummary.Screening screening(HttpServletRequest request) {
        return moods.screening(session.userId(request), today());
    }

    @DeleteMapping(value = "/chat/rooms", headers = WRITE_HEADER)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteRooms(HttpServletRequest request) {
        String userId = session.userId(request);
        if (userId != null) {
            store.deleteRooms(userId);
        }
    }

    private MessageResponse toResponse(long roomId, ChatStore.Turn turn) {
        return new MessageResponse(roomId, turn.id(), turn.reply(), turn.suggestedEmotion(), turn.mode(), turn);
    }

    private LocalDate today() {
        return LocalDate.now(KOREA);
    }

    public record ChatRequest(@NotBlank @Size(max = 1000) String message,
            @NotNull LocalDate roomDate, @NotNull UUID requestId) {}
    public record EmotionRequest(@NotBlank String status, String emotion) {}
    public record RoomResponse(Long roomId, LocalDate date, boolean readOnly, List<ChatStore.Turn> turns) {}
    public record MessageResponse(long roomId, long turnId, String reply, String suggestedEmotion,
            String mode, ChatStore.Turn turn) {}
}
