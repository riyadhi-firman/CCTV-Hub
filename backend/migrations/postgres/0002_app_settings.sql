-- CCTV Hub App Settings & Telegram Notification Schema (PostgreSQL)
CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    app_name VARCHAR(80) NOT NULL DEFAULT 'CCTV Hub',
    app_subtitle VARCHAR(160) NOT NULL DEFAULT 'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR',
    logo_data_url TEXT NULL,
    accent_color VARCHAR(16) NOT NULL DEFAULT '#3B82F6',
    default_grid_layout INTEGER NOT NULL DEFAULT 4 CHECK (default_grid_layout IN (1, 4, 9, 16)),
    telegram_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    telegram_bot_token_enc TEXT NULL,
    telegram_chat_id VARCHAR(64) NULL,
    telegram_notify_events TEXT NOT NULL DEFAULT 'device_offline,device_online,video_loss,hdd_error',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
