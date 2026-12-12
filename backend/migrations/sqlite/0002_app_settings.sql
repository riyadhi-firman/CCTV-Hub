-- CCTV Hub App Settings & Telegram Notification Schema (SQLite)
CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    app_name TEXT NOT NULL DEFAULT 'CCTV Hub',
    app_subtitle TEXT NOT NULL DEFAULT 'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR',
    logo_data_url TEXT NULL,
    accent_color TEXT NOT NULL DEFAULT '#3B82F6',
    default_grid_layout INTEGER NOT NULL DEFAULT 4 CHECK (default_grid_layout IN (1, 4, 9, 16)),
    telegram_enabled INTEGER NOT NULL DEFAULT 0,
    telegram_bot_token_enc TEXT NULL,
    telegram_chat_id TEXT NULL,
    telegram_notify_events TEXT NOT NULL DEFAULT 'device_offline,device_online,video_loss,hdd_error',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO app_settings (id) VALUES (1);
