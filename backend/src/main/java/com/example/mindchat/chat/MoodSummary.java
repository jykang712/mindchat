package com.example.mindchat.chat;

import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class MoodSummary {
    private static final List<String> EMOTIONS = List.of("기쁨", "불안", "슬픔", "분노", "당황");
    private static final int WINDOW_DAYS = 14;
    private static final int INVITATION_DAYS = 8;

    private final ChatStore store;

    public MoodSummary(ChatStore store) {
        this.store = store;
    }

    public static boolean validEmotion(String emotion) {
        return emotion != null && EMOTIONS.contains(emotion);
    }

    public List<Day> days(String userId, LocalDate from, LocalDate to) {
        return summarize(userId, from, to, false);
    }

    public Screening screening(String userId, LocalDate today) {
        LocalDate start = today.minusDays(WINDOW_DAYS - 1);
        List<Day> days = summarize(userId, start, today, true);
        int observed = 0;
        int sadness = 0;
        int anxiety = 0;
        for (Day day : days) {
            if (day.total() > 0) {
                observed++;
            }
            if (day.dominant().contains("슬픔")) {
                sadness++;
            }
            if (day.dominant().contains("불안")) {
                anxiety++;
            }
        }
        return new Screening(start, today, observed, sadness, anxiety,
                sadness >= INVITATION_DAYS, anxiety >= INVITATION_DAYS);
    }

    private List<Day> summarize(String userId, LocalDate from, LocalDate to, boolean screening) {
        if (userId == null) {
            return List.of();
        }
        Map<LocalDate, Map<String, Integer>> grouped = new LinkedHashMap<>();
        for (ChatStore.Mood mood : store.moods(userId, from, to)) {
            var counts = grouped.computeIfAbsent(mood.date(), date -> emptyCounts());
            String emotion = effectiveEmotion(mood, screening);
            if (validEmotion(emotion)) {
                counts.merge(emotion, 1, Integer::sum);
            }
        }
        return grouped.entrySet().stream().map(entry -> {
            var counts = entry.getValue();
            int total = counts.values().stream().mapToInt(Integer::intValue).sum();
            List<String> sorted = EMOTIONS.stream().filter(emotion -> counts.get(emotion) > 0)
                    .sorted((left, right) -> Integer.compare(counts.get(right), counts.get(left))).toList();
            List<String> dominant = sorted.isEmpty() ? List.of() : sorted.stream()
                    .filter(emotion -> counts.get(emotion).equals(counts.get(sorted.getFirst()))).toList();
            return new Day(entry.getKey(), counts, total, sorted, dominant, true);
        }).toList();
    }

    private Map<String, Integer> emptyCounts() {
        var counts = new LinkedHashMap<String, Integer>();
        EMOTIONS.forEach(emotion -> counts.put(emotion, 0));
        return counts;
    }

    private String effectiveEmotion(ChatStore.Mood mood, boolean screening) {
        return switch (mood.confirmationStatus()) {
            case "CONFIRMED" -> mood.confirmedEmotion();
            case "PENDING" -> screening && "DEMO".equals(mood.mode()) ? null : mood.suggestedEmotion();
            default -> null;
        };
    }

    public record Day(LocalDate date, Map<String, Integer> counts, int total,
            List<String> sorted, List<String> dominant, boolean hasChat) {}

    public record Screening(LocalDate start, LocalDate today, int observed, int sadness,
            int anxiety, boolean phq, boolean gad) {}
}
