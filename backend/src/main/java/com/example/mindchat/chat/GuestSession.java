package com.example.mindchat.chat;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.HexFormat;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
public class GuestSession {
    private static final String COOKIE_NAME = "mindchat_guest";
    private static final SecureRandom RANDOM = new SecureRandom();
    private final JdbcTemplate jdbc;
    private final boolean secureCookie;

    public GuestSession(JdbcTemplate jdbc, @Value("${mindchat.cookie-secure:false}") boolean secureCookie) {
        this.jdbc = jdbc;
        this.secureCookie = secureCookie;
    }

    public void ensure(HttpServletRequest request, HttpServletResponse response) {
        String existing = userId(request);
        if (existing != null && Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)", Boolean.class, existing))) {
            return;
        }

        byte[] random = new byte[32];
        RANDOM.nextBytes(random);
        String token = HexFormat.of().formatHex(random);
        jdbc.update("INSERT INTO users (id, created_at) VALUES (?, UTC_TIMESTAMP(3))", hash(token));
        String cookie = ResponseCookie.from(COOKIE_NAME, token)
                .httpOnly(true).secure(secureCookie).sameSite("Strict").path(request.getContextPath() + "/api")
                .maxAge(Duration.ofDays(180)).build().toString();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie);
    }

    public String userId(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies != null) {
            for (Cookie cookie : cookies) {
                if (COOKIE_NAME.equals(cookie.getName()) && cookie.getValue().matches("[0-9a-f]{64}")) {
                    return hash(cookie.getValue());
                }
            }
        }
        return null;
    }

    public String requireUserId(HttpServletRequest request) {
        String userId = userId(request);
        if (userId == null || !Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)", Boolean.class, userId))) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "게스트 세션을 다시 시작해 주세요.");
        }
        return userId;
    }

    private String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }
}
