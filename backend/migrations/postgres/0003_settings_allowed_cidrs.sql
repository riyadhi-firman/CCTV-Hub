-- Tambah kolom whitelist CIDR perangkat yang dapat diatur Admin (PostgreSQL)
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS allowed_device_cidrs TEXT NULL;
