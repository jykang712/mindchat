package com.example.mindchat.chat;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Repository
public class ChatStore {
    private static final String TURN_COLUMNS = """
            t.id, t.turn_no, t.user_message, t.assistant_reply,
            t.suggested_emotion, t.confirmed_emotion, t.confirmation_status, t.mode
            """;
    private final JdbcTemplate jdbc;

    public ChatStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Long findRoom(String userId, LocalDate date) {
        return jdbc.query("SELECT id FROM chat_rooms WHERE user_id = ? AND room_date = ?",
                (row, index) -> row.getLong(1), userId, date).stream().findFirst().orElse(null);
    }

    @Transactional
    public long openRoom(String userId, LocalDate date) {
        jdbc.update("""
                INSERT INTO chat_rooms (user_id, room_date, created_at)
                VALUES (?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE id = id
                """, userId, date);
        return findRoom(userId, date);
    }

    public List<Turn> turns(long roomId) {
        return jdbc.query("SELECT " + TURN_COLUMNS + """
                FROM chat_turns t WHERE t.room_id = ? ORDER BY t.turn_no
                """, this::mapTurn, roomId);
    }

    public List<Turn> recentTurns(long roomId, int limit) {
        var turns = jdbc.query("SELECT " + TURN_COLUMNS + """
                FROM chat_turns t WHERE t.room_id = ? ORDER BY t.turn_no DESC LIMIT ?
                """, this::mapTurn, roomId, limit);
        Collections.reverse(turns);
        return turns;
    }

    public Turn findRequest(long roomId, String requestId) {
        return jdbc.query("SELECT " + TURN_COLUMNS + """
                FROM chat_turns t WHERE t.room_id = ? AND t.request_id = ?
                """, this::mapTurn, roomId, requestId).stream().findFirst().orElse(null);
    }

    @Transactional
    public Turn append(String userId, long roomId, int previousTurn, String requestId, String message,
            AiGateway.Answer answer) {
        if (jdbc.query("SELECT id FROM chat_rooms WHERE id = ? AND user_id = ? FOR UPDATE",
                (row, index) -> row.getLong(1), roomId, userId).isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "채팅방이 삭제됐어요. 다시 전송해 주세요.");
        }

        Turn existing = findRequest(roomId, requestId);
        if (existing != null) {
            return matchingRequest(existing, message);
        }

        int latest = jdbc.queryForObject(
                "SELECT COALESCE(MAX(turn_no), 0) FROM chat_turns WHERE room_id = ?", Integer.class, roomId);
        if (latest != previousTurn) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "다른 메시지가 먼저 저장됐어요. 다시 전송해 주세요.");
        }

        jdbc.update("""
                INSERT INTO chat_turns
                    (room_id, turn_no, request_id, user_message, assistant_reply, suggested_emotion, mode, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
                """, roomId, latest + 1, requestId, message, answer.reply(), answer.emotion(), answer.mode());
        return findRequest(roomId, requestId);
    }

    public Turn matchingRequest(Turn existing, String message) {
        if (!existing.userMessage().equals(message)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "이미 다른 메시지에 사용된 요청 ID예요.");
        }
        return existing;
    }

    @Transactional
    public Turn confirm(String userId, long turnId, LocalDate today, String status, String emotion) {
        var roomDates = jdbc.query("""
                SELECT r.room_date FROM chat_rooms r JOIN chat_turns t ON t.room_id = r.id
                WHERE r.user_id = ? AND t.id = ? FOR UPDATE
                """, (row, index) -> row.getObject(1, LocalDate.class), userId, turnId);
        if (roomDates.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "해당 발화를 찾을 수 없어요.");
        }
        if (!today.equals(roomDates.getFirst())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "지난 대화는 읽기 전용이에요.");
        }

        Turn turn = findTurn(turnId);
        if (!"PENDING".equals(turn.confirmationStatus())) {
            if (status.equals(turn.confirmationStatus()) && Objects.equals(emotion, turn.confirmedEmotion())) {
                return turn;
            }
            throw new ResponseStatusException(HttpStatus.CONFLICT, "이미 감정을 기록한 발화예요.");
        }
        jdbc.update("""
                UPDATE chat_turns SET confirmation_status = ?, confirmed_emotion = ? WHERE id = ?
                """, status, emotion, turnId);
        return findTurn(turnId);
    }

    private Turn findTurn(long id) {
        return jdbc.queryForObject("SELECT " + TURN_COLUMNS + "FROM chat_turns t WHERE t.id = ?", this::mapTurn, id);
    }

    public List<Mood> moods(String userId, LocalDate from, LocalDate to) {
        return jdbc.query("""
                SELECT r.room_date, t.suggested_emotion, t.confirmed_emotion, t.confirmation_status, t.mode
                FROM chat_rooms r JOIN chat_turns t ON t.room_id = r.id
                WHERE r.user_id = ? AND r.room_date BETWEEN ? AND ?
                ORDER BY r.room_date, t.turn_no
                """, (row, index) -> new Mood(row.getObject(1, LocalDate.class), row.getString(2),
                        row.getString(3), row.getString(4), row.getString(5)), userId, from, to);
    }

    public void deleteRooms(String userId) {
        jdbc.update("DELETE FROM chat_rooms WHERE user_id = ?", userId);
    }

    private Turn mapTurn(ResultSet row, int index) throws SQLException {
        return new Turn(row.getLong("id"), row.getInt("turn_no"), row.getString("user_message"),
                row.getString("assistant_reply"), row.getString("suggested_emotion"),
                row.getString("confirmed_emotion"), row.getString("confirmation_status"), row.getString("mode"));
    }

    public record Turn(long id, int turnNo, String userMessage, String reply, String suggestedEmotion,
            String confirmedEmotion, String confirmationStatus, String mode) {}

    public record Mood(LocalDate date, String suggestedEmotion, String confirmedEmotion,
            String confirmationStatus, String mode) {}
}
