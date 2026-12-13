CREATE TABLE IF NOT EXISTS user_device_access (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, device_id)
);
CREATE TABLE IF NOT EXISTS user_channel_access (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_user_device_access_user ON user_device_access(user_id);
CREATE INDEX IF NOT EXISTS idx_user_channel_access_user ON user_channel_access(user_id);
