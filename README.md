# CCTV Hub

Aplikasi web monitoring dan manajemen DVR/NVR terpusat berbasis **Rust (Axum + Tokio + SQLx)** dan **React 19 + Vite + TypeScript**.

> **Prinsip Arsitektur Inti:** Seluruh rekaman video tetap disimpan di perangkat DVR/NVR. **CCTV Hub TIDAK pernah merekam atau menyimpan file video secara permanen di server** (`record: false` di seluruh konfigurasi MediaMTX). Aplikasi berfungsi murni sebagai viewer, controller (PTZ/playback), dan monitor kesehatan perangkat.

---

## Ringkasan Fitur (M1–M6)

1. **Autentikasi & RBAC**
   - Login JWT (`access_token` jangka pendek di memori + rotasi `refresh_token` ter-hash SHA-256) dan hashing password **Argon2id**.
   - Peran **Admin**, **Operator**, dan **Viewer** dengan pembatasan kontrol perangkat, PTZ, health check, manajemen user, dan audit log.
   - Rate limiting login per IP untuk mencegah brute-force.
2. **Penemuan Jaringan & Auto-Detect Driver DVR/NVR**
   - Pemindaian **ONVIF WS-Discovery** (UDP multicast `239.255.255.250:3702`) serta pemindaian port TCP pada subnet CIDR (`/24`–`/32`).
   - Deteksi otomatis berurutan: **ONVIF → Hikvision ISAPI → Dahua HTTP API → Generic RTSP**.
   - Wizard penambahan DVR/NVR: Scan/Input → Uji Koneksi & Deteksi Channel + Snapshot Thumbnail → Pilih/Beri Nama Channel → Simpan.
   - **Sinkronisasi Ulang (Resync)** menampilkan selisih channel baru, hilang, dan berubah sebelum diterapkan.
3. **Live View Grid & MediaMTX Relay**
   - Grid interaktif **1 / 4 / 9 / 16 tile** dengan **drag-and-drop** penempatan slot dan persisten per pengguna.
   - **Sub Stream** otomatis pada tampilan grid multi-kamera dan beralih ke **Main Stream** saat fullscreen.
   - Output **WebRTC (WHEP)** latensi rendah dengan fallback otomatis ke **HLS (`hls.js`)**, berbagi satu koneksi RTSP upstream per kamera (`sourceOnDemand`), serta transcoding kondisional **H.265 → H.264** via FFmpeg hanya jika browser tidak mendukung HEVC.
4. **Playback DVR/NVR & Timeline 24 Jam**
   - Pencarian segmen rekaman langsung dari DVR/NVR (**ONVIF Profile G**, **Hikvision ISAPI `/ISAPI/ContentMgmt/search`**, **Dahua `mediaFileFind.cgi`**).
   - Timeline interaktif 24 jam, klik-untuk-seek, kecepatan playback **0.5x – 8x**, dan tombol ambil snapshot.
5. **Monitoring Kesehatan, Event Realtime & PTZ ONVIF**
   - Worker pemeriksaan kesehatan berkala dengan **exponential backoff** (maks. 600 detik saat offline) dan pemicu manual (`POST /api/v1/monitor/check-now`).
   - Monitoring metrik server (**CPU, RAM, dan Disk**) realtime di header sebelah indikator `WS LIVE` melalui `GET /api/v1/system/metrics`.
   - Streaming event realtime lewat **WebSocket** terautentikasi (`/api/v1/events/ws`) untuk event `device_offline`, `device_online`, `video_loss`, `motion`, dan `hdd_error`, disertai notifikasi toast dan halaman **Monitoring & Event** (`/monitoring`).
   - Kontrol **PTZ ONVIF** (`ContinuousMove` & `Stop`: Pan, Tilt, Zoom) langsung dari overlay tile Live View.
   - **Audit Log** dengan filter `action` dan `actor`.
6. **Keamanan**
   - Password DVR/NVR dienkripsi **AES-256-GCM** dengan kunci dari environment variable (`DEVICE_ENCRYPTION_KEY`); kredensial **tidak pernah** dikembalikan ke browser atau dicatat di log/URL respons.
   - Proteksi **SSRF** pada host perangkat & hasil DNS menggunakan whitelist CIDR (`ALLOWED_DEVICE_CIDRS`), memblokir loopback, link-local, metadata cloud, dan IP publik di luar rentang jaringan CCTV.
   - Header keamanan HTTP (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` pada endpoint API) dan dukungan HTTPS via reverse proxy di produksi.

---

## Struktur Monorepo

```text
.
├── backend/                 # Backend Rust (Axum, Tokio, SQLx, utoipa OpenAPI)
│   ├── migrations/          # Migrasi SQL PostgreSQL & SQLite
│   ├── src/
│   │   ├── auth/            # JWT, Argon2id, bootstrap admin, rate limiter
│   │   ├── audit/           # Audit log & filter query
│   │   ├── devices/         # CRUD perangkat, enkripsi AES-256-GCM, wizard & resync
│   │   ├── discovery/       # WS-Discovery UDP multicast & port scanner
│   │   ├── drivers/         # Trait DeviceDriver: ONVIF, ISAPI, Dahua, Generic RTSP
│   │   ├── events/          # Store event & WebSocket hub (/api/v1/events/ws)
│   │   ├── monitor/         # Worker health check berkala, backoff & kontrol PTZ
│   │   ├── playback/        # Query segmen rekaman & RTSP playback relay
│   │   ├── settings/        # Pengaturan branding & integrasi Telegram
│   │   ├── streaming/       # Provisioning MediaMTX WHEP/HLS & proxy
│   │   └── system/          # Metrik CPU, RAM & Disk server (/api/v1/system/metrics)
│   └── tests/               # Integration test Rust (tower::ServiceExt)
├── deploy/                  # docker-compose.yml, mediamtx.yml, init-env.sh
├── frontend/                # Dockerfile produksi & Nginx reverse proxy (HTTP + WS)
├── server/ & server.ts      # Preview runtime Node/Express + Vite (setara API Rust)
├── src/                     # Aplikasi web React + Vite + TypeScript + Tailwind
└── tests/                   # Suite unit & integrasi M1–M5 (mock DVR + MediaMTX + WS)
```

---

## Cara Menjalankan

### 1. Docker Compose (Direkomendasikan untuk Produksi / Staging)

1. Generate file `.env` dengan kunci acak 256-bit (`JWT_SECRET`, `DEVICE_ENCRYPTION_KEY`, password PostgreSQL):
   ```bash
   chmod +x deploy/init-env.sh
   ./deploy/init-env.sh
   ```
2. Sesuaikan `ALLOWED_DEVICE_CIDRS` dan `CORS_ALLOWED_ORIGINS` di `.env` sesuai topologi LAN/VLAN CCTV Anda.
3. Jalankan seluruh stack (`postgres`, `mediamtx`, `backend`, `frontend`):
   ```bash
   docker compose -f deploy/docker-compose.yml up --build -d
   ```
4. Akses antarmuka web di `http://localhost:3000` (atau dibalik reverse proxy **HTTPS/TLS** seperti Caddy/Nginx/Traefik untuk produksi) dan dokumentasi OpenAPI Swagger UI di `http://localhost:8080/api/docs` (spesifikasi JSON di `/api/openapi.json`).

### 2. Backend Rust Secara Terpisah

```bash
cd backend
# Default PostgreSQL (pastikan DATABASE_URL di .env aktif)
cargo run

# Atau SQLite lokal tanpa server PostgreSQL terpisah
DATABASE_URL="sqlite://./cctvhub.db?mode=rwc" cargo run --no-default-features --features sqlite
```

### 3. Mode Preview Web (Node + Vite)

```bash
npm install
npm run dev
```

### 4. Aplikasi Android dan Windows

Aplikasi Flutter berada di `flutter_app/`. Build Android memakai APK. Build Windows memerlukan Windows 10/11, Flutter SDK, Visual Studio 2022 dengan workload **Desktop development with C++**, dan Inno Setup 6 untuk installer.

Portable Windows:
```powershell
.\\scripts\\build-windows-portable.ps1 -ServerUrl https://cctv.example.com
```

Installer Windows:
```powershell
.\\scripts\\build-windows-installer.ps1 -ServerUrl https://cctv.example.com
```

Output berada di `dist/windows/`. Script menghasilkan ZIP portable, installer dengan shortcut Desktop/Start Menu, dan SHA-256. Update client membaca `public/downloads/version.json`; isi URL artifact dan hash setelah upload release. Installer perlu code signing certificate agar SmartScreen tidak memberi peringatan.

---

## Pengujian & Verifikasi Kualitas

- **Suite Unit & Integrasi Preview API + Mock DVR/MediaMTX/WebSocket (M1–M5):**
  ```bash
  npm test
  ```
- **Typecheck & Build Frontend:**
  ```bash
  npm run lint && npm run build
  ```
- **Backend Rust (Formatting, Clippy & Unit/Integration Tests):**
  ```bash
  cd backend
  cargo fmt --all -- --check
  cargo clippy --all-targets -- -D warnings
  cargo test --no-default-features --features sqlite
  ```

---

## Matriks Perangkat & Protokol Teruji

| Kategori / Merek | Protokol | Auto-Detect & Snapshot | Live View (WHEP / HLS) | Playback & Timeline | PTZ & Event Monitoring | Status Pengujian |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **ONVIF Profile S / T / G** (IP Camera / NVR Universal) | `onvif` (SOAP + Digest/WSSE) | GetDeviceInformation, GetProfiles, GetStreamUri, GetSnapshotUri | Main/Sub stream via MediaMTX (`record: false`) | FindRecordings + GetRecordingSearchResults + GetReplayUri | ContinuousMove / Stop (`tptz`), Health Sweep & WS | **Teruji via Mock SOAP Server & Parser Fixtures** |
| **Hikvision** (DS-76xx / DS-77xx / IP Cam) | `isapi` (`/ISAPI/*`, HTTP Digest/Basic) | DeviceInfo, Streaming/channels, picture snapshot | Main (`101`+) & Sub (`102`+) via MediaMTX | `POST /ISAPI/ContentMgmt/search` + RTSP `/Streaming/tracks/*` | AlertStream XML (`videoloss`, `VMD`, `diskerror`) | **Teruji via Mock ISAPI Server & XML Fixtures** |
| **Dahua / XVR** | `dahua` (`/cgi-bin/*.cgi`, HTTP Digest/Basic) | `magicBox.cgi`, `ChannelTitle`, `snapshot.cgi` | Main (`subtype=0`) & Sub (`subtype=1`) via MediaMTX | `mediaFileFind.cgi` (`factory.create`, `findFile`, `findNextFile`) | Health Sweep & Status Monitoring (`device_offline`/`online`) | **Teruji via Mock Dahua CGI Server & Text Fixtures** |
| **Generic RTSP Camera / Encoder** | `rtsp` (`OPTIONS` handshake) | Validasi handshake RTSP + template stream1/stream2 | RTSP passthrough / H.265 fallback via MediaMTX | Tidak didukung (protokol RTSP live-only) | Health Sweep TCP/RTSP + Status Online/Offline | **Teruji via TCP/RTSP Probe** |
