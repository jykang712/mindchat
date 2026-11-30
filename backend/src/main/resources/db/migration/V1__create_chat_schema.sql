CREATE TABLE IF NOT EXISTS users (
    id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    created_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_rooms (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    room_date DATE NOT NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_room_user_date (user_id, room_date),
    FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS chat_turns (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    room_id BIGINT NOT NULL,
    turn_no INT NOT NULL,
    request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_message TEXT NOT NULL,
    assistant_reply TEXT NOT NULL,
    suggested_emotion VARCHAR(20),
    confirmed_emotion VARCHAR(20),
    confirmation_status VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    mode VARCHAR(8) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_turn_order (room_id, turn_no),
    UNIQUE KEY uq_turn_request (room_id, request_id),
    FOREIGN KEY (room_id) REFERENCES chat_rooms (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
