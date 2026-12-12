-- Tambah kolom whitelist CIDR perangkat yang dapat diatur Admin (SQLite)
ALTER TABLE app_settings ADD COLUMN allowed_device_cidrs TEXT NULL;
