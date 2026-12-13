import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ipaddr from 'ipaddr.js';
import { SignJWT, jwtVerify } from 'jose';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import {
  autoProbeDevice,
  DriverFailure,
  executeOnvifPtz,
  fetchChannelSnapshot,
  pollDeviceHealthAndEvents,
  queryDeviceRecordings,
  runWsDiscovery,
  sanitizeUrlNoCredentials,
  tcpPortScanHosts,
} from './server/drivers.ts';
import {
  buildMediaMtxPathConfig,
  buildMediaMtxPathName,
  buildMediaMtxPlaybackConfig,
  buildPlaybackPathName,
  buildPlaybackRtspUrl,
  isSafePathSegment,
  provisionMediaMtxPath,
} from './server/streaming.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

// Ephemeral in-memory keys if env vars are absent (never hardcoded literals)
const jwtSecretBytes = (() => {
  const raw = process.env.JWT_SECRET?.trim();
  if (raw && raw.length >= 32) {
    return Buffer.from(raw, 'utf8');
  }
  return crypto.randomBytes(32);
})();

const deviceAesKey = (() => {
  const raw = process.env.DEVICE_ENCRYPTION_KEY?.trim();
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (raw) {
    try {
      const buf = Buffer.from(raw, 'base64');
      if (buf.length === 32) return buf;
    } catch {
      // fall through to ephemeral key
    }
  }
  return crypto.randomBytes(32);
})();

const DEFAULT_ALLOWED_DEVICE_CIDRS =
  process.env.ALLOWED_DEVICE_CIDRS || '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

function parseAllowedCidrs(raw: string):
  | { ok: true; normalized: string; parsed: Array<[ipaddr.IPv4 | ipaddr.IPv6, number]> }
  | { ok: false; error: string } {
  const tokens = raw
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: false, error: 'Minimal satu rentang CIDR atau alamat IP harus diisi' };
  }

  const parsed: Array<[ipaddr.IPv4 | ipaddr.IPv6, number]> = [];
  const normalized: string[] = [];

  for (const token of tokens) {
    let cidrStr = token;
    if (!token.includes('/')) {
      if (!ipaddr.isValid(token)) {
        return { ok: false, error: `Format IP atau CIDR tidak valid: ${token}` };
      }
      const addr = ipaddr.parse(token);
      cidrStr = addr.kind() === 'ipv4' ? `${addr.toString()}/32` : `${addr.toString()}/128`;
    }
    try {
      const parsedCidr = ipaddr.parseCIDR(cidrStr);
      const canon = `${parsedCidr[0].toString()}/${parsedCidr[1]}`;
      if (!normalized.includes(canon)) {
        normalized.push(canon);
        parsed.push(parsedCidr);
      }
    } catch {
      return { ok: false, error: `Format IP atau CIDR tidak valid: ${token}` };
    }
  }

  return { ok: true, normalized: normalized.join(','), parsed };
}

let activeAllowedCidrs = (() => {
  const res = parseAllowedCidrs(DEFAULT_ALLOWED_DEVICE_CIDRS);
  return res.ok ? res.parsed : [];
})();

const CORS_ORIGINS = new Set(
  (
    process.env.CORS_ALLOWED_ORIGINS ||
    'http://localhost:3000,http://localhost:5173,http://localhost,https://localhost,capacitor://localhost'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const RATE_LIMIT_MAX = Number(process.env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS || 5);
const RATE_LIMIT_WINDOW_MS = Number(process.env.LOGIN_RATE_LIMIT_WINDOW_SECS || 60) * 1000;

type UserRole = 'admin' | 'operator' | 'viewer';
type DeviceProtocol = 'auto' | 'onvif' | 'isapi' | 'dahua' | 'rtsp';
type DeviceStatus = 'pending' | 'online' | 'offline' | 'auth_error';

interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

interface RefreshTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: number;
  revoked_at: number | null;
}

interface DeviceRecord {
  id: string;
  name: string;
  host: string;
  port: number;
  rtsp_port: number;
  protocol: DeviceProtocol;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  firmware_version: string | null;
  username: string;
  encrypted_password: string;
  status: DeviceStatus;
  channel_count: number;
  last_seen_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface AuditLogRecord {
  id: string;
  actor_user_id: string | null;
  actor_username: string;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  source_ip: string | null;
  created_at: string;
}

interface ChannelRecord {
  id: string;
  device_id: string;
  channel_number: number;
  external_token: string | null;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  main_stream_url: string;
  sub_stream_url: string;
  ptz_supported: boolean;
  is_enabled: boolean;
  status: 'online' | 'offline' | 'video_loss';
}

interface DeviceEventRecord {
  id: string;
  device_id: string;
  device_name: string;
  channel_id: string | null;
  event_type: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  acknowledged: boolean;
  occurred_at: string;
}

interface AppSettingsRecord {
  app_name: string;
  app_subtitle: string;
  logo_data_url: string | null;
  accent_color: string;
  default_grid_layout: 1 | 4 | 9 | 16;
  allowed_device_cidrs: string;
  telegram_enabled: boolean;
  telegram_bot_token_enc: string | null;
  telegram_chat_id: string | null;
  telegram_notify_events: string[];
  updated_at: string;
}

const users = new Map<string, UserRecord>();
const refreshTokens = new Map<string, RefreshTokenRecord>();
const devices = new Map<string, DeviceRecord>();
const deviceChannels = new Map<string, ChannelRecord[]>();
const deviceEvents: DeviceEventRecord[] = [];
const wsSubscribers = new Set<WebSocket>();
const deviceBackoffMap = new Map<string, { failures: number; nextCheckAt: number }>();
const auditLogs: AuditLogRecord[] = [];
const loginAttempts = new Map<string, number[]>();

const ALLOWED_TELEGRAM_EVENTS = new Set([
  'device_offline',
  'device_online',
  'video_loss',
  'motion',
  'hdd_error',
]);

const appSettings: AppSettingsRecord = {
  app_name: 'CCTV Hub',
  app_subtitle: 'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR',
  logo_data_url: null,
  accent_color: '#3B82F6',
  default_grid_layout: 4,
  allowed_device_cidrs: DEFAULT_ALLOWED_DEVICE_CIDRS,
  telegram_enabled: false,
  telegram_bot_token_enc: null,
  telegram_chat_id: null,
  telegram_notify_events: ['device_offline', 'device_online', 'video_loss', 'hdd_error'],
  updated_at: new Date().toISOString(),
};

export function validateSafeLogoUrl(raw: string): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 700_000) {
    return { ok: false, error: 'Ukuran logo maksimal 500 KB' };
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return { ok: true, value: trimmed };
  }
  const prefixes = [
    'data:image/png;base64,',
    'data:image/jpeg;base64,',
    'data:image/jpg;base64,',
    'data:image/webp;base64,',
    'data:image/gif;base64,',
    'data:image/svg+xml;base64,',
  ];
  if (prefixes.some((p) => lower.startsWith(p))) {
    if (lower.startsWith('data:image/svg+xml;base64,')) {
      const b64 = trimmed.slice('data:image/svg+xml;base64,'.length);
      const decoded = Buffer.from(b64, 'base64').toString('utf8').toLowerCase();
      if (decoded.includes('<script') || decoded.includes('onload=') || decoded.includes('onerror=')) {
        return { ok: false, error: 'File SVG tidak boleh mengandung skrip aktif' };
      }
    }
    return { ok: true, value: trimmed };
  }
  return { ok: false, error: 'Format logo harus URL http(s) atau gambar PNG/JPG/WEBP/GIF/SVG' };
}

export function maskBotToken(token: string): string {
  const t = token.trim();
  if (t.length <= 8) return '***';
  return `${t.slice(0, 6)}***${t.slice(-4)}`;
}

async function sendTelegramMessage(botToken: string, chatId: string, text: string): Promise<void> {
  const base = (process.env.TELEGRAM_API_BASE_URL || 'https://api.telegram.org').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(`${base}/bot${botToken.trim()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId.trim(),
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Telegram Bot API menolak permintaan (HTTP ${resp.status})`);
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Timeout saat menghubungi API Telegram');
    }
    throw err instanceof Error ? err : new Error('Gagal menghubungi API Telegram');
  } finally {
    clearTimeout(timer);
  }
}

export function computeBackoffSecs(consecutiveFailures: number, baseSecs = 30): number {
  const shift = Math.min(5, Math.max(0, consecutiveFailures));
  return Math.min(600, baseSecs * (1 << shift));
}

function recordAndBroadcastEvent(
  deviceId: string,
  deviceName: string,
  channelId: string | null,
  eventType: string,
  severity: 'info' | 'warning' | 'critical',
  message: string,
): DeviceEventRecord {
  const evt: DeviceEventRecord = {
    id: crypto.randomUUID(),
    device_id: deviceId,
    device_name: deviceName,
    channel_id: channelId,
    event_type: eventType,
    severity,
    message,
    acknowledged: false,
    occurred_at: new Date().toISOString(),
  };
  deviceEvents.unshift(evt);
  if (deviceEvents.length > 500) deviceEvents.length = 500;

  const payload = JSON.stringify(evt);
  for (const client of wsSubscribers) {
    if (client.readyState === 1) {
      try {
        client.send(payload);
      } catch {
        // ignore broken client socket
      }
    }
  }

  if (
    appSettings.telegram_enabled &&
    appSettings.telegram_bot_token_enc &&
    appSettings.telegram_chat_id &&
    appSettings.telegram_notify_events.includes(evt.event_type)
  ) {
    try {
      const botToken = decryptDeviceSecret(appSettings.telegram_bot_token_enc);
      const text = `[${appSettings.app_name}] ${evt.event_type.toUpperCase()} (${evt.severity.toUpperCase()})\nPerangkat: ${evt.device_name}\nPesan: ${evt.message}\nWaktu: ${evt.occurred_at}`;
      void sendTelegramMessage(botToken, appSettings.telegram_chat_id, text).catch(() => {});
    } catch {
      // ignore token decryption errors during async dispatch
    }
  }

  return evt;
}

export async function runHealthCheckSweep(forceAll = false) {
  const baseSecs = Math.max(10, Number(process.env.HEALTH_CHECK_INTERVAL_SECS || 30));
  const nowMs = Date.now();
  let checkedDevices = 0;
  let onlineCount = 0;
  let offlineCount = 0;

  for (const dev of devices.values()) {
    const state = deviceBackoffMap.get(dev.id) ?? { failures: 0, nextCheckAt: 0 };
    if (!forceAll && nowMs < state.nextCheckAt) {
      continue;
    }
    checkedDevices += 1;

    let password = '';
    try {
      password = decryptDeviceSecret(dev.encrypted_password);
    } catch {
      continue;
    }

    const result = await pollDeviceHealthAndEvents(dev.protocol, {
      host: dev.host,
      port: dev.port,
      rtsp_port: dev.rtsp_port,
      username: dev.username,
      password,
    });

    const nowIso = new Date().toISOString();
    const channels = deviceChannels.get(dev.id) || [];

    if (result.online) {
      onlineCount += 1;
      deviceBackoffMap.set(dev.id, { failures: 0, nextCheckAt: nowMs + baseSecs * 1000 });
      const wasDown = dev.status === 'offline' || dev.status === 'auth_error';
      dev.status = 'online';
      dev.last_seen_at = nowIso;
      dev.last_error = null;
      dev.updated_at = nowIso;

      for (const ch of channels) {
        ch.status = 'online';
      }

      if (wasDown) {
        recordAndBroadcastEvent(
          dev.id,
          dev.name,
          null,
          'device_online',
          'info',
          `Perangkat ${dev.name} kembali online`,
        );
      }

      for (const ve of result.events) {
        const matchedCh = ve.channel_number
          ? channels.find((c) => c.channel_number === ve.channel_number)
          : undefined;
        if (ve.event_type === 'video_loss' && matchedCh) {
          matchedCh.status = 'video_loss';
        }
        recordAndBroadcastEvent(
          dev.id,
          dev.name,
          matchedCh?.id ?? null,
          ve.event_type,
          ve.severity,
          ve.message,
        );
      }
    } else {
      offlineCount += 1;
      const nextFailures = state.failures + 1;
      const delaySecs = computeBackoffSecs(nextFailures, baseSecs);
      deviceBackoffMap.set(dev.id, {
        failures: nextFailures,
        nextCheckAt: nowMs + delaySecs * 1000,
      });

      const nextStatus: DeviceStatus =
        result.error && result.error.toLowerCase().includes('autentikasi') ? 'auth_error' : 'offline';
      const changed = dev.status !== nextStatus;
      dev.status = nextStatus;
      dev.last_error = result.error;
      dev.updated_at = nowIso;
      for (const ch of channels) {
        ch.status = 'offline';
      }

      if (changed) {
        recordAndBroadcastEvent(
          dev.id,
          dev.name,
          null,
          'device_offline',
          'critical',
          `Perangkat ${dev.name} offline (${result.error ?? 'unreachable'})`,
        );
      }
    }
  }

  return {
    checked_devices: checkedDevices,
    online_count: onlineCount,
    offline_count: offlineCount,
  };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function encryptDeviceSecret(plaintext: string): string {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deviceAesKey, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, encrypted, tag]).toString('base64');
}

function decryptDeviceSecret(encoded: string): string {
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length <= 28) throw new Error('Invalid encrypted payload');
  const nonce = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deviceAesKey, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function toPublicChannel(ch: ChannelRecord) {
  return {
    id: ch.id,
    device_id: ch.device_id,
    channel_number: ch.channel_number,
    external_token: ch.external_token,
    name: ch.name,
    codec: ch.codec,
    resolution: ch.resolution,
    fps: ch.fps,
    main_stream_preview: sanitizeUrlNoCredentials(ch.main_stream_url),
    sub_stream_preview: sanitizeUrlNoCredentials(ch.sub_stream_url),
    ptz_supported: ch.ptz_supported,
    is_enabled: ch.is_enabled,
    status: ch.status,
  };
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
}

function toPublicUser(u: UserRecord) {
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    role: u.role,
    is_active: u.is_active,
    created_at: u.created_at,
  };
}

function toPublicDevice(d: DeviceRecord) {
  return {
    id: d.id,
    name: d.name,
    host: d.host,
    port: d.port,
    rtsp_port: d.rtsp_port,
    protocol: d.protocol,
    brand: d.brand,
    model: d.model,
    serial_number: d.serial_number,
    firmware_version: d.firmware_version,
    username: d.username,
    has_credentials: d.encrypted_password.length > 0,
    status: d.status,
    channel_count: d.channel_count,
    last_seen_at: d.last_seen_at,
    last_error: d.last_error,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}

function recordAudit(
  actorUserId: string | null,
  actorUsername: string,
  action: string,
  targetType: string,
  targetId: string | null,
  summary: string,
  sourceIp: string | null = null,
) {
  auditLogs.unshift({
    id: crypto.randomUUID(),
    actor_user_id: actorUserId,
    actor_username: actorUsername,
    action,
    target_type: targetType,
    target_id: targetId,
    summary,
    source_ip: sourceIp,
    created_at: new Date().toISOString(),
  });
  if (auditLogs.length > 500) auditLogs.length = 500;
}

function checkIpAllowed(rawIp: string): { ok: true } | { ok: false; reason: string } {
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(rawIp);
  } catch {
    return { ok: false, reason: 'Format alamat IP tidak valid' };
  }

  if (addr.kind() === 'ipv6' && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
    addr = (addr as ipaddr.IPv6).toIPv4Address();
  }

  const range = addr.range();
  const allowLoopbackForTest =
    process.env.CCTV_TEST === 'true' && process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST === 'true';

  if (
    (!allowLoopbackForTest && range === 'loopback') ||
    range === 'unspecified' ||
    range === 'multicast' ||
    range === 'linkLocal' ||
    range === 'carrierGradeNat'
  ) {
    return {
      ok: false,
      reason: `Alamat IP ${rawIp} (${range}) diblokir oleh kebijakan keamanan jaringan`,
    };
  }

  if (allowLoopbackForTest && range === 'loopback') {
    return { ok: true };
  }

  const allowed = activeAllowedCidrs.some((cidr) => {
    try {
      return addr.match(cidr);
    } catch {
      return false;
    }
  });

  if (!allowed) {
    return {
      ok: false,
      reason: `IP ${rawIp} berada di luar rentang jaringan CCTV yang diizinkan (ALLOWED_DEVICE_CIDRS)`,
    };
  }

  return { ok: true };
}

async function validateDeviceHost(host: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 255) {
    return { ok: false, reason: 'Host tidak valid' };
  }
  const allowLoopbackForTest =
    process.env.CCTV_TEST === 'true' && process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST === 'true';
  if (!allowLoopbackForTest && (trimmed.toLowerCase() === 'localhost' || trimmed.toLowerCase().endsWith('.localhost'))) {
    return { ok: false, reason: 'Alamat loopback/localhost tidak diizinkan' };
  }

  if (ipaddr.isValid(trimmed)) {
    return checkIpAllowed(trimmed);
  }

  try {
    const resolved = await dns.lookup(trimmed, { all: true });
    if (!resolved.length) {
      return { ok: false, reason: 'Hostname perangkat tidak menghasilkan alamat IP' };
    }
    for (const entry of resolved) {
      const check = checkIpAllowed(entry.address);
      if (!check.ok) return check;
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Hostname perangkat tidak dapat di-resolve' };
  }
}

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const prev = (loginAttempts.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (prev.length >= RATE_LIMIT_MAX) {
    loginAttempts.set(key, prev);
    return false;
  }
  prev.push(now);
  loginAttempts.set(key, prev);
  return true;
}

async function issueTokens(user: UserRecord) {
  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = await new SignJWT({
    username: user.username,
    role: user.role,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + 900)
    .sign(jwtSecretBytes);

  const rawRefresh = crypto.randomBytes(32).toString('hex');
  refreshTokens.set(sha256Hex(rawRefresh), {
    id: crypto.randomUUID(),
    user_id: user.id,
    token_hash: sha256Hex(rawRefresh),
    expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000,
    revoked_at: null,
  });

  return {
    access_token: accessToken,
    refresh_token: rawRefresh,
    token_type: 'Bearer',
    expires_in_secs: 900,
    user: toPublicUser(user),
  };
}

interface AuthedRequest extends Request {
  authUser?: {
    id: string;
    username: string;
    role: UserRole;
  };
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autentikasi diperlukan', code: 'UNAUTHORIZED' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Autentikasi diperlukan', code: 'UNAUTHORIZED' });
    return;
  }

  try {
    const verified = await jwtVerify(token, jwtSecretBytes);
    const sub = verified.payload.sub;
    const username = verified.payload.username;
    const role = verified.payload.role;
    if (typeof sub !== 'string' || typeof username !== 'string' || typeof role !== 'string') {
      res.status(401).json({ error: 'Token tidak valid', code: 'UNAUTHORIZED' });
      return;
    }
    req.authUser = { id: sub, username, role: role as UserRole };
    next();
  } catch {
    res.status(401).json({ error: 'Sesi telah kedaluwarsa', code: 'UNAUTHORIZED' });
  }
}

const bootstrapSchema = z.object({
  username: z.string().trim().min(3).max(64),
  display_name: z.string().trim().min(2).max(128),
  password: z.string().min(10).max(128),
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(64),
  display_name: z.string().trim().min(2).max(128),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'operator', 'viewer']),
});

const updateUserSchema = z.object({
  display_name: z.string().trim().min(2).max(128).optional(),
  role: z.enum(['admin', 'operator', 'viewer']).optional(),
  is_active: z.boolean().optional(),
  password: z.string().min(8).max(128).optional(),
});

const createDeviceSchema = z.object({
  name: z.string().trim().min(1).max(128),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  rtsp_port: z.number().int().min(1).max(65535).optional(),
  protocol: z.enum(['auto', 'onvif', 'isapi', 'dahua', 'rtsp']).optional(),
  brand: z.string().trim().max(64).optional().nullable(),
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(256),
});

const updateDeviceSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  host: z.string().trim().min(1).max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  rtsp_port: z.number().int().min(1).max(65535).optional(),
  protocol: z.enum(['auto', 'onvif', 'isapi', 'dahua', 'rtsp']).optional(),
  brand: z.string().trim().max(64).optional().nullable(),
  username: z.string().trim().min(1).max(128).optional(),
  password: z.string().min(1).max(256).optional(),
});

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (CORS_ORIGINS.has(origin) || origin.endsWith('.run.app'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,Accept');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/')) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'cctv-hub-preview-api',
      version: '0.1.0',
    });
  });

  let prevCpuTotals: { idle: number; total: number } | null = null;
  const readCpuPercent = (): { percent: number; cores: number } => {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    let percent = 0;
    if (prevCpuTotals && total > prevCpuTotals.total) {
      const idleDelta = idle - prevCpuTotals.idle;
      const totalDelta = total - prevCpuTotals.total;
      percent = Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
    } else if (total > 0) {
      percent = Math.max(0, Math.min(100, ((total - idle) / total) * 100));
    }
    prevCpuTotals = { idle, total };
    return { percent: Math.round(percent * 10) / 10, cores: cpus.length };
  };

  app.get('/api/v1/system/metrics', requireAuth, async (_req, res) => {
    const cpu = readCpuPercent();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const ramPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;

    let diskTotal = 0;
    let diskUsed = 0;
    let diskPercent = 0;
    try {
      const st = await fs.statfs(process.cwd());
      diskTotal = Number(st.blocks) * Number(st.bsize);
      const diskFree = Number(st.bfree) * Number(st.bsize);
      diskUsed = Math.max(0, diskTotal - diskFree);
      diskPercent = diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 1000) / 10 : 0;
    } catch {
      // leave disk metrics at 0 if statfs is unavailable
    }

    res.json({
      cpu,
      ram: {
        used_bytes: usedMem,
        total_bytes: totalMem,
        percent: ramPercent,
      },
      disk: {
        used_bytes: diskUsed,
        total_bytes: diskTotal,
        percent: diskPercent,
      },
      uptime_secs: Math.floor(os.uptime()),
    });
  });

  app.get('/api/v1/auth/bootstrap-status', (_req, res) => {
    const envConfigured = Boolean(process.env.CCTV_ADMIN_PASSWORD?.trim());
    res.json({
      needs_setup: users.size === 0 && !envConfigured,
      env_admin_configured: envConfigured,
    });
  });

  app.post('/api/v1/auth/bootstrap', async (req, res) => {
    const envConfigured = Boolean(process.env.CCTV_ADMIN_PASSWORD?.trim());
    if (envConfigured) {
      res.status(409).json({
        error: 'Admin awal telah dikonfigurasi melalui environment variable',
        code: 'CONFLICT',
      });
      return;
    }
    if (users.size > 0) {
      res.status(409).json({
        error: 'Setup awal sudah selesai; silakan login dengan akun yang ada',
        code: 'CONFLICT',
      });
      return;
    }
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Input setup admin tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const username = parsed.data.username.toLowerCase();
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username,
      display_name: parsed.data.display_name,
      password_hash: hashPassword(parsed.data.password),
      role: 'admin',
      is_active: true,
      created_at: new Date().toISOString(),
    };
    users.set(user.id, user);
    recordAudit(user.id, user.username, 'auth.bootstrap', 'user', user.id, 'Inisialisasi akun admin awal', req.ip || null);

    res.status(201).json(await issueTokens(user));
  });

  app.post('/api/v1/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Username dan password wajib diisi', code: 'BAD_REQUEST' });
      return;
    }

    const username = parsed.data.username.toLowerCase();
    const limiterKey = `${req.ip || 'unknown'}:${username}`;
    if (!checkRateLimit(limiterKey)) {
      res.status(429).json({
        error: 'Terlalu banyak percobaan login. Silakan coba lagi nanti.',
        code: 'RATE_LIMITED',
      });
      return;
    }

    const envAdminPass = process.env.CCTV_ADMIN_PASSWORD?.trim();
    if (envAdminPass && users.size === 0 && username === 'admin' && parsed.data.password === envAdminPass) {
      const user: UserRecord = {
        id: crypto.randomUUID(),
        username: 'admin',
        display_name: 'Administrator',
        password_hash: hashPassword(envAdminPass),
        role: 'admin',
        is_active: true,
        created_at: new Date().toISOString(),
      };
      users.set(user.id, user);
      loginAttempts.delete(limiterKey);
      res.json(await issueTokens(user));
      return;
    }

    const user = Array.from(users.values()).find((u) => u.username === username);
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      res.status(401).json({ error: 'Username atau password salah', code: 'INVALID_CREDENTIALS' });
      return;
    }
    if (!user.is_active) {
      res.status(403).json({ error: 'Akun dinonaktifkan oleh administrator', code: 'FORBIDDEN' });
      return;
    }

    loginAttempts.delete(limiterKey);
    recordAudit(user.id, user.username, 'auth.login', 'user', user.id, 'Login berhasil', req.ip || null);
    res.json(await issueTokens(user));
  });

  app.post('/api/v1/auth/refresh', async (req, res) => {
    const raw = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
    if (!raw) {
      res.status(401).json({ error: 'Refresh token diperlukan', code: 'UNAUTHORIZED' });
      return;
    }
    const stored = refreshTokens.get(sha256Hex(raw));
    if (!stored || stored.revoked_at !== null || stored.expires_at < Date.now()) {
      res.status(401).json({ error: 'Refresh token tidak valid', code: 'UNAUTHORIZED' });
      return;
    }
    stored.revoked_at = Date.now();
    const user = users.get(stored.user_id);
    if (!user || !user.is_active) {
      res.status(401).json({ error: 'Pengguna tidak aktif', code: 'UNAUTHORIZED' });
      return;
    }
    res.json(await issueTokens(user));
  });

  app.post('/api/v1/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    const raw = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
    if (raw) {
      const stored = refreshTokens.get(sha256Hex(raw));
      if (stored && stored.user_id === req.authUser?.id) {
        stored.revoked_at = Date.now();
      }
    }
    res.status(204).end();
  });

  app.get('/api/v1/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser ? users.get(req.authUser.id) : undefined;
    if (!user) {
      res.status(401).json({ error: 'Sesi tidak ditemukan', code: 'UNAUTHORIZED' });
      return;
    }
    res.json(toPublicUser(user));
  });

  // Users CRUD (Admin only)
  app.get('/api/v1/users', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengelola pengguna', code: 'FORBIDDEN' });
      return;
    }
    res.json(Array.from(users.values()).map(toPublicUser));
  });

  app.post('/api/v1/users', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengelola pengguna', code: 'FORBIDDEN' });
      return;
    }
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Data pengguna tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const username = parsed.data.username.toLowerCase();
    if (Array.from(users.values()).some((u) => u.username === username)) {
      res.status(409).json({ error: 'Username sudah terdaftar', code: 'CONFLICT' });
      return;
    }
    const user: UserRecord = {
      id: crypto.randomUUID(),
      username,
      display_name: parsed.data.display_name,
      password_hash: hashPassword(parsed.data.password),
      role: parsed.data.role,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    users.set(user.id, user);
    recordAudit(
      req.authUser.id,
      req.authUser.username,
      'user.create',
      'user',
      user.id,
      `Membuat akun ${user.username} (${user.role})`,
      req.ip || null,
    );
    res.status(201).json(toPublicUser(user));
  });

  app.patch('/api/v1/users/:id', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengelola pengguna', code: 'FORBIDDEN' });
      return;
    }
    const existing = users.get(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Data pembaruan pengguna tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    if (existing.id === req.authUser.id && parsed.data.is_active === false) {
      res.status(400).json({ error: 'Tidak dapat menonaktifkan akun Anda sendiri', code: 'BAD_REQUEST' });
      return;
    }
    if (parsed.data.display_name !== undefined) existing.display_name = parsed.data.display_name;
    if (parsed.data.role !== undefined) existing.role = parsed.data.role;
    if (parsed.data.is_active !== undefined) existing.is_active = parsed.data.is_active;
    if (parsed.data.password !== undefined) existing.password_hash = hashPassword(parsed.data.password);

    recordAudit(
      req.authUser.id,
      req.authUser.username,
      'user.update',
      'user',
      existing.id,
      `Memperbarui akun ${existing.username}`,
      req.ip || null,
    );
    res.json(toPublicUser(existing));
  });

  app.delete('/api/v1/users/:id', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat menghapus pengguna', code: 'FORBIDDEN' });
      return;
    }
    if (req.params.id === req.authUser.id) {
      res.status(400).json({ error: 'Tidak dapat menghapus akun Anda sendiri', code: 'BAD_REQUEST' });
      return;
    }
    if (!users.delete(req.params.id)) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    recordAudit(
      req.authUser.id,
      req.authUser.username,
      'user.delete',
      'user',
      req.params.id,
      'Menghapus akun pengguna',
      req.ip || null,
    );
    res.status(204).end();
  });

  // Devices CRUD
  app.get('/api/v1/devices', requireAuth, (_req, res) => {
    const list = Array.from(devices.values())
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(toPublicDevice);
    res.json(list);
  });

  app.get('/api/v1/devices/:id', requireAuth, (req, res) => {
    const dev = devices.get(req.params.id);
    if (!dev) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    res.json(toPublicDevice(dev));
  });

  app.post('/api/v1/devices', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin menambah perangkat', code: 'FORBIDDEN' });
      return;
    }
    const parsed = createDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Input perangkat tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const hostCheck = await validateDeviceHost(parsed.data.host);
    if (!hostCheck.ok) {
      res.status(400).json({ error: hostCheck.reason, code: 'HOST_NOT_ALLOWED' });
      return;
    }

    const dup = Array.from(devices.values()).some(
      (d) => d.host === parsed.data.host && d.port === parsed.data.port,
    );
    if (dup) {
      res.status(409).json({ error: 'Perangkat dengan host dan port ini sudah terdaftar', code: 'CONFLICT' });
      return;
    }

    const now = new Date().toISOString();
    const device: DeviceRecord = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      host: parsed.data.host,
      port: parsed.data.port,
      rtsp_port: parsed.data.rtsp_port ?? 554,
      protocol: parsed.data.protocol ?? 'auto',
      brand: parsed.data.brand || null,
      model: null,
      serial_number: null,
      firmware_version: null,
      username: parsed.data.username,
      encrypted_password: encryptDeviceSecret(parsed.data.password),
      status: 'pending',
      channel_count: 0,
      last_seen_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    devices.set(device.id, device);

    recordAudit(
      req.authUser!.id,
      req.authUser!.username,
      'device.create',
      'device',
      device.id,
      `Menambahkan perangkat ${device.name} (${device.host}:${device.port})`,
      req.ip || null,
    );
    res.status(201).json(toPublicDevice(device));
  });

  app.patch('/api/v1/devices/:id', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin mengubah perangkat', code: 'FORBIDDEN' });
      return;
    }
    const existing = devices.get(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Input pembaruan perangkat tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const nextHost = parsed.data.host ?? existing.host;
    const nextPort = parsed.data.port ?? existing.port;
    const hostCheck = await validateDeviceHost(nextHost);
    if (!hostCheck.ok) {
      res.status(400).json({ error: hostCheck.reason, code: 'HOST_NOT_ALLOWED' });
      return;
    }

    const conflict = Array.from(devices.values()).some(
      (d) => d.id !== existing.id && d.host === nextHost && d.port === nextPort,
    );
    if (conflict) {
      res.status(409).json({ error: 'Perangkat dengan host dan port ini sudah terdaftar', code: 'CONFLICT' });
      return;
    }

    existing.name = parsed.data.name ?? existing.name;
    existing.host = nextHost;
    existing.port = nextPort;
    existing.rtsp_port = parsed.data.rtsp_port ?? existing.rtsp_port;
    existing.protocol = parsed.data.protocol ?? existing.protocol;
    if (parsed.data.brand !== undefined) existing.brand = parsed.data.brand || null;
    existing.username = parsed.data.username ?? existing.username;
    if (parsed.data.password) {
      existing.encrypted_password = encryptDeviceSecret(parsed.data.password);
    }
    existing.updated_at = new Date().toISOString();

    recordAudit(
      req.authUser!.id,
      req.authUser!.username,
      'device.update',
      'device',
      existing.id,
      `Memperbarui perangkat ${existing.name} (${existing.host}:${existing.port})`,
      req.ip || null,
    );
    res.json(toPublicDevice(existing));
  });

  app.delete('/api/v1/devices/:id', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin menghapus perangkat', code: 'FORBIDDEN' });
      return;
    }
    if (!devices.delete(req.params.id)) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    deviceChannels.delete(req.params.id);
    recordAudit(
      req.authUser!.id,
      req.authUser!.username,
      'device.delete',
      'device',
      req.params.id,
      'Menghapus perangkat DVR/NVR',
      req.ip || null,
    );
    res.status(204).end();
  });

  // =========================================================================
  // M2: Network Discovery (WS-Discovery + CIDR Port Scan)
  // =========================================================================
  app.post('/api/v1/discovery/ws-discovery', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin memindai jaringan', code: 'FORBIDDEN' });
      return;
    }
    const found = await runWsDiscovery();
    const filtered = found.filter((d) => !ipaddr.isValid(d.host) || checkIpAllowed(d.host).ok);
    res.json({ devices: filtered, scanned_hosts: 0 });
  });

  app.post('/api/v1/discovery/port-scan', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin memindai jaringan', code: 'FORBIDDEN' });
      return;
    }
    const cidrRaw = typeof req.body?.cidr === 'string' ? req.body.cidr.trim() : '';
    const match = cidrRaw.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/);
    if (!match) {
      res.status(400).json({ error: 'Format CIDR IPv4 tidak valid (contoh: 192.168.1.0/24)', code: 'BAD_REQUEST' });
      return;
    }
    const prefix = Number.parseInt(match[2], 10);
    if (prefix < 24 || prefix > 32) {
      res.status(400).json({ error: 'Rentang subnet maksimal adalah /24 (254 host)', code: 'BAD_REQUEST' });
      return;
    }
    let addr: ipaddr.IPv4;
    try {
      const parsed = ipaddr.parse(match[1]);
      if (parsed.kind() !== 'ipv4') throw new Error('v4 only');
      addr = parsed as ipaddr.IPv4;
    } catch {
      res.status(400).json({ error: 'Alamat IP CIDR tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const baseInt = addr.toByteArray().reduce((acc, b) => (acc << 8) | b, 0) >>> 0;
    const hostBits = 32 - prefix;
    const mask = hostBits === 32 ? 0 : (~((1 << hostBits) - 1)) >>> 0;
    const netInt = (baseInt & mask) >>> 0;
    const totalAddrs = 1 << hostBits;
    const hosts: string[] = [];
    const startOffset = prefix === 32 ? 0 : 1;
    const endOffset = prefix >= 31 ? totalAddrs : totalAddrs - 1;
    for (let i = startOffset; i < endOffset && hosts.length < 254; i++) {
      const ipInt = (netInt + i) >>> 0;
      const ipStr = [
        (ipInt >>> 24) & 255,
        (ipInt >>> 16) & 255,
        (ipInt >>> 8) & 255,
        ipInt & 255,
      ].join('.');
      const check = checkIpAllowed(ipStr);
      if (!check.ok) {
        res.status(400).json({ error: check.reason, code: 'HOST_NOT_ALLOWED' });
        return;
      }
      hosts.push(ipStr);
    }

    const portsInput = Array.isArray(req.body?.ports) ? req.body.ports : [80, 554, 8000, 37777, 8080, 8899];
    const ports = portsInput
      .map((p: unknown) => Number(p))
      .filter((p: number) => Number.isInteger(p) && p >= 1 && p <= 65535)
      .slice(0, 12);
    if (ports.length === 0) {
      res.status(400).json({ error: 'Minimal satu port harus dipilih', code: 'BAD_REQUEST' });
      return;
    }

    const found = await tcpPortScanHosts(hosts, ports);
    res.json({ devices: found, scanned_hosts: hosts.length });
  });

  // =========================================================================
  // M2: Probe, Snapshot Proxy, Wizard Save, Channels & Resync
  // =========================================================================
  const probeSchema = z.object({
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    rtsp_port: z.number().int().min(1).max(65535).optional(),
    protocol: z.enum(['auto', 'onvif', 'isapi', 'dahua', 'rtsp']).optional(),
    username: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(256),
  });

  app.post('/api/v1/devices/probe', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin menguji perangkat', code: 'FORBIDDEN' });
      return;
    }
    const parsed = probeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter uji koneksi tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const hostCheck = await validateDeviceHost(parsed.data.host);
    if (!hostCheck.ok) {
      res.status(400).json({ error: hostCheck.reason, code: 'HOST_NOT_ALLOWED' });
      return;
    }

    try {
      const result = await autoProbeDevice(parsed.data.protocol ?? 'auto', {
        host: parsed.data.host,
        port: parsed.data.port,
        rtsp_port: parsed.data.rtsp_port ?? 554,
        username: parsed.data.username,
        password: parsed.data.password,
      });

      res.json({
        protocol: result.info.protocol,
        brand: result.info.brand,
        model: result.info.model,
        serial_number: result.info.serial_number,
        firmware_version: result.info.firmware_version,
        channels: result.channels.map((ch) => ({
          channel_number: ch.channel_number,
          external_token: ch.external_token,
          name: ch.name,
          codec: ch.codec,
          resolution: ch.resolution,
          fps: ch.fps,
          main_stream_preview: sanitizeUrlNoCredentials(ch.main_stream_url),
          sub_stream_preview: sanitizeUrlNoCredentials(ch.sub_stream_url),
          ptz_supported: ch.ptz_supported,
        })),
      });
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Gagal menghubungi perangkat DVR/NVR';
      res.status(400).json({ error: msg, code: 'PROBE_FAILED' });
    }
  });

  app.post('/api/v1/devices/probe-snapshot', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin', code: 'FORBIDDEN' });
      return;
    }
    const schema = probeSchema.extend({ channel_number: z.number().int().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter snapshot tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const hostCheck = await validateDeviceHost(parsed.data.host);
    if (!hostCheck.ok) {
      res.status(400).json({ error: hostCheck.reason, code: 'HOST_NOT_ALLOWED' });
      return;
    }

    try {
      const bytes = await fetchChannelSnapshot(
        parsed.data.protocol ?? 'onvif',
        {
          host: parsed.data.host,
          port: parsed.data.port,
          rtsp_port: parsed.data.rtsp_port ?? 554,
          username: parsed.data.username,
          password: parsed.data.password,
        },
        parsed.data.channel_number,
      );
      res.setHeader('Content-Type', 'image/jpeg');
      res.send(bytes);
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Snapshot tidak tersedia';
      res.status(400).json({ error: msg, code: 'SNAPSHOT_FAILED' });
    }
  });

  const wizardChannelSchema = z.object({
    channel_number: z.number().int().min(1),
    external_token: z.string().nullable().optional(),
    name: z.string().trim().min(1).max(128),
    codec: z.string().trim().min(1).max(32),
    resolution: z.string().nullable().optional(),
    fps: z.number().int().nullable().optional(),
    main_stream_url: z.string().nullable().optional(),
    sub_stream_url: z.string().nullable().optional(),
    ptz_supported: z.boolean(),
    is_enabled: z.boolean(),
  });

  const wizardSaveSchema = z.object({
    name: z.string().trim().min(1).max(128),
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    rtsp_port: z.number().int().min(1).max(65535).optional(),
    protocol: z.enum(['auto', 'onvif', 'isapi', 'dahua', 'rtsp']).optional(),
    brand: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    serial_number: z.string().nullable().optional(),
    firmware_version: z.string().nullable().optional(),
    username: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(256),
    channels: z.array(wizardChannelSchema),
  });

  app.post('/api/v1/devices/wizard-save', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin menambah perangkat', code: 'FORBIDDEN' });
      return;
    }
    const parsed = wizardSaveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Input wizard tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const hostCheck = await validateDeviceHost(parsed.data.host);
    if (!hostCheck.ok) {
      res.status(400).json({ error: hostCheck.reason, code: 'HOST_NOT_ALLOWED' });
      return;
    }
    const dup = Array.from(devices.values()).some(
      (d) => d.host === parsed.data.host && d.port === parsed.data.port,
    );
    if (dup) {
      res.status(409).json({ error: 'Perangkat dengan host dan port ini sudah terdaftar', code: 'CONFLICT' });
      return;
    }

    const now = new Date().toISOString();
    const deviceId = crypto.randomUUID();
    const rtspPort = parsed.data.rtsp_port ?? 554;
    const device: DeviceRecord = {
      id: deviceId,
      name: parsed.data.name,
      host: parsed.data.host,
      port: parsed.data.port,
      rtsp_port: rtspPort,
      protocol: parsed.data.protocol ?? 'onvif',
      brand: parsed.data.brand || null,
      model: parsed.data.model || null,
      serial_number: parsed.data.serial_number || null,
      firmware_version: parsed.data.firmware_version || null,
      username: parsed.data.username,
      encrypted_password: encryptDeviceSecret(parsed.data.password),
      status: 'online',
      channel_count: parsed.data.channels.length,
      last_seen_at: now,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    devices.set(device.id, device);

    const savedChannels: ChannelRecord[] = parsed.data.channels.map((ch) => {
      const mainUrl = sanitizeUrlNoCredentials(
        ch.main_stream_url || `rtsp://${device.host}:${rtspPort}/stream${ch.channel_number}`,
      );
      const subUrl = sanitizeUrlNoCredentials(ch.sub_stream_url || mainUrl);
      return {
        id: crypto.randomUUID(),
        device_id: device.id,
        channel_number: ch.channel_number,
        external_token: ch.external_token ?? null,
        name: ch.name,
        codec: ch.codec,
        resolution: ch.resolution ?? null,
        fps: ch.fps ?? null,
        main_stream_url: mainUrl,
        sub_stream_url: subUrl,
        ptz_supported: ch.ptz_supported,
        is_enabled: ch.is_enabled,
        status: 'online',
      };
    });
    deviceChannels.set(device.id, savedChannels);

    recordAudit(
      req.authUser!.id,
      req.authUser!.username,
      'device.wizard_create',
      'device',
      device.id,
      `Menambahkan perangkat ${device.name} (${device.host}:${device.port}) dengan ${savedChannels.length} channel`,
      req.ip || null,
    );
    res.status(201).json(toPublicDevice(device));
  });

  app.get('/api/v1/devices/:id/channels', requireAuth, (req, res) => {
    if (!devices.has(req.params.id)) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    const list = deviceChannels.get(req.params.id) || [];
    res.json(list.map(toPublicChannel));
  });

  app.get('/api/v1/devices/:id/channels/:channelNumber/snapshot', requireAuth, async (req, res) => {
    const dev = devices.get(req.params.id);
    if (!dev) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    const channelNumber = Number.parseInt(req.params.channelNumber, 10);
    if (!Number.isInteger(channelNumber) || channelNumber < 1) {
      res.status(400).json({ error: 'Nomor channel tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    try {
      const password = decryptDeviceSecret(dev.encrypted_password);
      const bytes = await fetchChannelSnapshot(
        dev.protocol,
        {
          host: dev.host,
          port: dev.port,
          rtsp_port: dev.rtsp_port,
          username: dev.username,
          password,
        },
        channelNumber,
      );
      res.setHeader('Content-Type', 'image/jpeg');
      res.send(bytes);
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Snapshot tidak tersedia';
      res.status(400).json({ error: msg, code: 'SNAPSHOT_FAILED' });
    }
  });

  app.post('/api/v1/devices/:id/resync/preview', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin sinkronisasi', code: 'FORBIDDEN' });
      return;
    }
    const dev = devices.get(req.params.id);
    if (!dev) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }

    try {
      const password = decryptDeviceSecret(dev.encrypted_password);
      const probed = await autoProbeDevice(dev.protocol, {
        host: dev.host,
        port: dev.port,
        rtsp_port: dev.rtsp_port,
        username: dev.username,
        password,
      });

      const existing = deviceChannels.get(dev.id) || [];
      const existingMap = new Map(existing.map((c) => [c.channel_number, c]));
      const detectedMap = new Map(probed.channels.map((c) => [c.channel_number, c]));

      const added = [];
      const updated = [];
      let unchangedCount = 0;

      for (const [chNum, det] of detectedMap.entries()) {
        const ex = existingMap.get(chNum);
        const preview = {
          channel_number: det.channel_number,
          external_token: det.external_token,
          name: det.name,
          codec: det.codec,
          resolution: det.resolution,
          fps: det.fps,
          main_stream_preview: sanitizeUrlNoCredentials(det.main_stream_url),
          sub_stream_preview: sanitizeUrlNoCredentials(det.sub_stream_url),
          ptz_supported: det.ptz_supported,
        };
        if (!ex) {
          added.push(preview);
        } else if (
          ex.codec !== det.codec ||
          ex.resolution !== det.resolution ||
          ex.ptz_supported !== det.ptz_supported
        ) {
          updated.push(preview);
        } else {
          unchangedCount += 1;
        }
      }

      const removed = existing
        .filter((c) => !detectedMap.has(c.channel_number))
        .map(toPublicChannel);

      res.json({
        device_id: dev.id,
        protocol: probed.info.protocol,
        added,
        removed,
        updated,
        unchanged_count: unchangedCount,
      });
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Gagal menghubungi perangkat saat sinkronisasi';
      res.status(400).json({ error: msg, code: 'RESYNC_FAILED' });
    }
  });

  const applyResyncSchema = z.object({
    add_channels: z.array(wizardChannelSchema),
    remove_channel_numbers: z.array(z.number().int()),
    update_channels: z.array(wizardChannelSchema),
  });

  app.post('/api/v1/devices/:id/resync/apply', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin sinkronisasi', code: 'FORBIDDEN' });
      return;
    }
    const dev = devices.get(req.params.id);
    if (!dev) {
      res.status(404).json({ error: 'Perangkat DVR/NVR tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    const parsed = applyResyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Payload sinkronisasi tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const removeSet = new Set(parsed.data.remove_channel_numbers);
    let current = (deviceChannels.get(dev.id) || []).filter(
      (c) => !removeSet.has(c.channel_number),
    );

    for (const upd of parsed.data.update_channels) {
      const target = current.find((c) => c.channel_number === upd.channel_number);
      if (target) {
        target.codec = upd.codec;
        target.resolution = upd.resolution ?? null;
        target.fps = upd.fps ?? null;
        target.ptz_supported = upd.ptz_supported;
      }
    }

    for (const add of parsed.data.add_channels) {
      if (current.some((c) => c.channel_number === add.channel_number)) continue;
      const mainUrl = sanitizeUrlNoCredentials(
        add.main_stream_url || `rtsp://${dev.host}:${dev.rtsp_port}/stream${add.channel_number}`,
      );
      const subUrl = sanitizeUrlNoCredentials(add.sub_stream_url || mainUrl);
      current.push({
        id: crypto.randomUUID(),
        device_id: dev.id,
        channel_number: add.channel_number,
        external_token: add.external_token ?? null,
        name: add.name,
        codec: add.codec,
        resolution: add.resolution ?? null,
        fps: add.fps ?? null,
        main_stream_url: mainUrl,
        sub_stream_url: subUrl,
        ptz_supported: add.ptz_supported,
        is_enabled: add.is_enabled,
        status: 'online',
      });
    }

    current = current.sort((a, b) => a.channel_number - b.channel_number);
    deviceChannels.set(dev.id, current);
    dev.channel_count = current.length;
    dev.status = 'online';
    dev.last_seen_at = new Date().toISOString();
    dev.updated_at = dev.last_seen_at;

    recordAudit(
      req.authUser!.id,
      req.authUser!.username,
      'device.resync',
      'device',
      dev.id,
      `Sinkronisasi channel (+${parsed.data.add_channels.length} baru, -${parsed.data.remove_channel_numbers.length} dihapus, ~${parsed.data.update_channels.length} diperbarui)`,
      req.ip || null,
    );

    res.json(current.map(toPublicChannel));
  });

  // =========================================================================
  // M3: Streaming (MediaMTX Shared RTSP Upstream + WHEP + HLS Fallback)
  // =========================================================================
  app.get('/api/v1/streams/channels', requireAuth, (_req, res) => {
    const items = [];
    for (const dev of devices.values()) {
      const list = deviceChannels.get(dev.id) || [];
      for (const ch of list) {
        if (!ch.is_enabled) continue;
        items.push({
          id: ch.id,
          device_id: dev.id,
          device_name: dev.name,
          device_status: dev.status,
          channel_number: ch.channel_number,
          name: ch.name,
          codec: ch.codec,
          resolution: ch.resolution,
          fps: ch.fps,
          ptz_supported: ch.ptz_supported,
          is_enabled: ch.is_enabled,
          status: ch.status,
        });
      }
    }
    items.sort((a, b) =>
      a.device_name.localeCompare(b.device_name) || a.channel_number - b.channel_number,
    );
    res.json(items);
  });

  const startStreamSchema = z.object({
    channel_id: z.string().min(1),
    quality: z.enum(['main', 'sub']),
    browser_supports_h265: z.boolean().optional(),
  });

  app.post('/api/v1/streams/start', requireAuth, async (req, res) => {
    const parsed = startStreamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter stream tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    let foundChannel: ChannelRecord | null = null;
    let foundDevice: DeviceRecord | null = null;
    for (const dev of devices.values()) {
      const list = deviceChannels.get(dev.id) || [];
      const ch = list.find((c) => c.id === parsed.data.channel_id && c.is_enabled);
      if (ch) {
        foundChannel = ch;
        foundDevice = dev;
        break;
      }
    }

    if (!foundChannel || !foundDevice) {
      res.status(404).json({ error: 'Channel kamera tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }

    const password = decryptDeviceSecret(foundDevice.encrypted_password);
    const rawUrl =
      parsed.data.quality === 'main'
        ? foundChannel.main_stream_url
        : foundChannel.sub_stream_url;
    const pathName = buildMediaMtxPathName(
      foundDevice.id,
      foundChannel.channel_number,
      parsed.data.quality,
    );

    const enableTranscode = process.env.ENABLE_H265_TRANSCODE === 'true';
    const browserH265 = parsed.data.browser_supports_h265 ?? true;

    const { config, transcoded } = buildMediaMtxPathConfig(
      pathName,
      rawUrl,
      foundDevice.username,
      password,
      foundChannel.codec,
      enableTranscode,
      browserH265,
    );

    const mtxApiUrl = process.env.MEDIAMTX_API_URL || 'http://localhost:9997';
    try {
      await provisionMediaMtxPath(mtxApiUrl, pathName, config);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'MediaMTX sidecar tidak tersedia',
        code: 'MEDIAMTX_UNAVAILABLE',
      });
      return;
    }

    res.json({
      channel_id: foundChannel.id,
      path_name: pathName,
      quality: parsed.data.quality,
      codec: transcoded ? 'H264' : foundChannel.codec,
      transcoded,
      whep_url: `/api/v1/streams/whep/${pathName}`,
      hls_url: `/api/v1/streams/hls/${pathName}/index.m3u8`,
    });
  });

  app.post(
    '/api/v1/streams/whep/:pathName',
    requireAuth,
    express.text({ type: ['application/sdp', 'text/plain'], limit: '256kb' }),
    async (req, res) => {
      const { pathName } = req.params;
      if (!isSafePathSegment(pathName)) {
        res.status(400).json({ error: 'Path stream tidak valid', code: 'BAD_REQUEST' });
        return;
      }
      const whepBase = (process.env.MEDIAMTX_WHEP_BASE_URL || 'http://localhost:8889').replace(
        /\/+$/,
        '',
      );
      try {
        const upstream = await fetch(`${whepBase}/${pathName}/whep`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: typeof req.body === 'string' ? req.body : '',
        });
        const answer = await upstream.text();
        res
          .status(upstream.status)
          .set('Content-Type', upstream.headers.get('content-type') || 'application/sdp')
          .send(answer);
      } catch {
        res.status(502).json({
          error: 'MediaMTX WHEP endpoint tidak tersedia',
          code: 'STREAM_PROXY_ERROR',
        });
      }
    },
  );

  app.get('/api/v1/streams/hls/:pathName/:file', requireAuth, async (req, res) => {
    const { pathName, file } = req.params;
    if (!isSafePathSegment(pathName) || !isSafePathSegment(file)) {
      res.status(400).json({ error: 'Path stream tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const hlsBase = (process.env.MEDIAMTX_HLS_BASE_URL || 'http://localhost:8888').replace(
      /\/+$/,
      '',
    );
    try {
      const upstream = await fetch(`${hlsBase}/${pathName}/${file}`);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res
        .status(upstream.status)
        .set('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream')
        .send(buf);
    } catch {
      res.status(502).json({
        error: 'MediaMTX HLS endpoint tidak tersedia',
        code: 'STREAM_PROXY_ERROR',
      });
    }
  });

  // =========================================================================
  // M4: DVR/NVR Playback Search & RTSP Playback Relay (No Server Recording)
  // =========================================================================
  const playbackSearchSchema = z.object({
    channel_id: z.string().min(1),
    from: z.string().datetime(),
    to: z.string().datetime(),
  });

  app.post('/api/v1/playback/search', requireAuth, async (req, res) => {
    const parsed = playbackSearchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter pencarian rekaman tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const fromMs = new Date(parsed.data.from).getTime();
    const toMs = new Date(parsed.data.to).getTime();
    if (toMs <= fromMs) {
      res.status(400).json({ error: 'Waktu akhir harus lebih besar dari waktu mulai', code: 'BAD_REQUEST' });
      return;
    }
    if (toMs - fromMs > 7 * 24 * 60 * 60 * 1000) {
      res.status(400).json({ error: 'Rentang pencarian maksimal 7 hari per query', code: 'BAD_REQUEST' });
      return;
    }

    let foundChannel: ChannelRecord | null = null;
    let foundDevice: DeviceRecord | null = null;
    for (const dev of devices.values()) {
      const list = deviceChannels.get(dev.id) || [];
      const ch = list.find((c) => c.id === parsed.data.channel_id && c.is_enabled);
      if (ch) {
        foundChannel = ch;
        foundDevice = dev;
        break;
      }
    }

    if (!foundChannel || !foundDevice) {
      res.status(404).json({ error: 'Channel kamera tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }

    const effectiveProto = foundDevice.protocol === 'auto' ? 'onvif' : foundDevice.protocol;
    try {
      const password = decryptDeviceSecret(foundDevice.encrypted_password);
      const rawSegments = await queryDeviceRecordings(
        effectiveProto,
        {
          host: foundDevice.host,
          port: foundDevice.port,
          rtsp_port: foundDevice.rtsp_port,
          username: foundDevice.username,
          password,
        },
        foundChannel.channel_number,
        parsed.data.from,
        parsed.data.to,
      );

      res.json({
        channel_id: foundChannel.id,
        device_name: foundDevice.name,
        channel_name: foundChannel.name,
        protocol: effectiveProto,
        segments: rawSegments.map((seg, idx) => ({
          segment_id: `seg_${Math.floor(new Date(seg.start_time).getTime() / 1000)}_${idx}`,
          start_time: seg.start_time,
          end_time: seg.end_time,
          duration_secs: Math.max(
            0,
            Math.floor((new Date(seg.end_time).getTime() - new Date(seg.start_time).getTime()) / 1000),
          ),
          recording_token: seg.recording_token,
          playback_preview: sanitizeUrlNoCredentials(seg.playback_rtsp_url),
        })),
      });
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Gagal membaca daftar rekaman DVR/NVR';
      res.status(400).json({ error: msg, code: 'PLAYBACK_SEARCH_FAILED' });
    }
  });

  const startPlaybackSchema = z.object({
    channel_id: z.string().min(1),
    seek_time: z.string().datetime(),
    end_time: z.string().datetime(),
    speed: z.number().min(0.5).max(8).optional(),
    browser_supports_h265: z.boolean().optional(),
  });

  app.post('/api/v1/playback/start', requireAuth, async (req, res) => {
    const parsed = startPlaybackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter playback tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    const seekMs = new Date(parsed.data.seek_time).getTime();
    const endMs = new Date(parsed.data.end_time).getTime();
    if (endMs <= seekMs) {
      res.status(400).json({ error: 'Waktu akhir playback harus lebih besar dari waktu seek', code: 'BAD_REQUEST' });
      return;
    }

    let foundChannel: ChannelRecord | null = null;
    let foundDevice: DeviceRecord | null = null;
    for (const dev of devices.values()) {
      const list = deviceChannels.get(dev.id) || [];
      const ch = list.find((c) => c.id === parsed.data.channel_id && c.is_enabled);
      if (ch) {
        foundChannel = ch;
        foundDevice = dev;
        break;
      }
    }

    if (!foundChannel || !foundDevice) {
      res.status(404).json({ error: 'Channel kamera tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }

    const password = decryptDeviceSecret(foundDevice.encrypted_password);
    const effectiveProto = foundDevice.protocol === 'auto' ? 'onvif' : foundDevice.protocol;
    const speed = parsed.data.speed ?? 1.0;

    const rawUrl = buildPlaybackRtspUrl(
      effectiveProto,
      foundDevice.host,
      foundDevice.rtsp_port,
      foundChannel.channel_number,
      foundChannel.external_token,
      parsed.data.seek_time,
      parsed.data.end_time,
    );

    const pathName = buildPlaybackPathName(
      foundDevice.id,
      foundChannel.channel_number,
      parsed.data.seek_time,
      speed,
    );

    const enableTranscode = process.env.ENABLE_H265_TRANSCODE === 'true';
    const browserH265 = parsed.data.browser_supports_h265 ?? true;

    const { config, transcoded } = buildMediaMtxPlaybackConfig(
      pathName,
      rawUrl,
      foundDevice.username,
      password,
      foundChannel.codec,
      speed,
      enableTranscode,
      browserH265,
    );

    const mtxApiUrl = process.env.MEDIAMTX_API_URL || 'http://localhost:9997';
    try {
      await provisionMediaMtxPath(mtxApiUrl, pathName, config);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'MediaMTX sidecar tidak tersedia',
        code: 'MEDIAMTX_UNAVAILABLE',
      });
      return;
    }

    res.json({
      channel_id: foundChannel.id,
      path_name: pathName,
      seek_time: parsed.data.seek_time,
      end_time: parsed.data.end_time,
      speed,
      codec: transcoded ? 'H264' : foundChannel.codec,
      transcoded,
      whep_url: `/api/v1/streams/whep/${pathName}`,
      hls_url: `/api/v1/streams/hls/${pathName}/index.m3u8`,
    });
  });

  // =========================================================================
  // M5: Monitoring, Realtime Events, PTZ Control & Audit Filter Hardening
  // =========================================================================
  app.get('/api/v1/events', requireAuth, (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const ackParam = req.query.acknowledged;
    let items = deviceEvents;
    if (ackParam === 'true') items = items.filter((e) => e.acknowledged);
    else if (ackParam === 'false') items = items.filter((e) => !e.acknowledged);
    res.json(items.slice(0, limit));
  });

  app.post('/api/v1/events/:id/ack', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin mengakui event', code: 'FORBIDDEN' });
      return;
    }
    const target = deviceEvents.find((e) => e.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Event tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    target.acknowledged = true;
    res.json(target);
  });

  app.post('/api/v1/monitor/check-now', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin menjalankan health check', code: 'FORBIDDEN' });
      return;
    }
    const summary = await runHealthCheckSweep(true);
    res.json(summary);
  });

  const ptzControlSchema = z.object({
    channel_id: z.string().min(1),
    command: z.enum(['pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'zoom_in', 'zoom_out', 'stop']),
    speed: z.number().min(0.1).max(1.0).optional(),
  });

  app.post('/api/v1/ptz/control', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role === 'viewer') {
      res.status(403).json({ error: 'Viewer tidak memiliki izin kontrol PTZ', code: 'FORBIDDEN' });
      return;
    }
    const parsed = ptzControlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Perintah PTZ tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    let foundChannel: ChannelRecord | null = null;
    let foundDevice: DeviceRecord | null = null;
    for (const dev of devices.values()) {
      const list = deviceChannels.get(dev.id) || [];
      const ch = list.find((c) => c.id === parsed.data.channel_id && c.is_enabled);
      if (ch) {
        foundChannel = ch;
        foundDevice = dev;
        break;
      }
    }

    if (!foundChannel || !foundDevice) {
      res.status(404).json({ error: 'Channel kamera tidak ditemukan', code: 'NOT_FOUND' });
      return;
    }
    if (!foundChannel.ptz_supported) {
      res.status(400).json({ error: 'Kamera ini tidak mendukung kontrol PTZ', code: 'PTZ_UNSUPPORTED' });
      return;
    }

    const password = decryptDeviceSecret(foundDevice.encrypted_password);
    const token = foundChannel.external_token || `Profile_${foundChannel.channel_number}`;
    const speed = parsed.data.speed ?? 0.5;

    try {
      await executeOnvifPtz(
        {
          host: foundDevice.host,
          port: foundDevice.port,
          rtsp_port: foundDevice.rtsp_port,
          username: foundDevice.username,
          password,
        },
        token,
        parsed.data.command,
        speed,
      );

      if (parsed.data.command !== 'stop') {
        recordAudit(
          req.authUser!.id,
          req.authUser!.username,
          'ptz.move',
          'channel',
          foundChannel.id,
          `Kontrol PTZ ${parsed.data.command} pada ${foundChannel.name} (${foundDevice.name})`,
          req.ip || null,
        );
      }

      res.json({ ok: true, command: parsed.data.command });
    } catch (err) {
      const msg = err instanceof DriverFailure ? err.message : 'Gagal mengirim perintah PTZ ke kamera';
      res.status(400).json({ error: msg, code: 'PTZ_FAILED' });
    }
  });

  // =========================================================================
  // Pengaturan Aplikasi (Branding, Logo, Preferensi Grid & Bot Telegram)
  // =========================================================================
  const toAdminSettingsResponse = () => {
    let masked: string | null = null;
    if (appSettings.telegram_bot_token_enc) {
      try {
        masked = maskBotToken(decryptDeviceSecret(appSettings.telegram_bot_token_enc));
      } catch {
        masked = '***';
      }
    }
    return {
      app_name: appSettings.app_name,
      app_subtitle: appSettings.app_subtitle,
      logo_data_url: appSettings.logo_data_url,
      accent_color: appSettings.accent_color,
      default_grid_layout: appSettings.default_grid_layout,
      allowed_device_cidrs: appSettings.allowed_device_cidrs,
      telegram_enabled: appSettings.telegram_enabled,
      has_telegram_bot_token: Boolean(appSettings.telegram_bot_token_enc),
      telegram_bot_token_masked: masked,
      telegram_chat_id: appSettings.telegram_chat_id,
      telegram_notify_events: appSettings.telegram_notify_events,
      updated_at: appSettings.updated_at,
    };
  };

  app.get('/api/v1/settings/public', (_req, res) => {
    res.json({
      app_name: appSettings.app_name,
      app_subtitle: appSettings.app_subtitle,
      logo_data_url: appSettings.logo_data_url,
      accent_color: appSettings.accent_color,
      default_grid_layout: appSettings.default_grid_layout,
    });
  });

  app.get('/api/v1/settings', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengakses pengaturan aplikasi', code: 'FORBIDDEN' });
      return;
    }
    res.json(toAdminSettingsResponse());
  });

  const updateSettingsSchema = z.object({
    app_name: z.string().trim().min(1).max(80).optional(),
    app_subtitle: z.string().trim().max(160).optional(),
    logo_data_url: z.string().nullable().optional(),
    clear_logo: z.boolean().optional(),
    accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    default_grid_layout: z.union([z.literal(1), z.literal(4), z.literal(9), z.literal(16)]).optional(),
    allowed_device_cidrs: z.string().trim().max(2000).optional(),
    telegram_enabled: z.boolean().optional(),
    telegram_bot_token: z.string().max(256).optional(),
    clear_telegram_bot_token: z.boolean().optional(),
    telegram_chat_id: z.string().max(64).nullable().optional(),
    telegram_notify_events: z.array(z.string()).optional(),
  });

  app.patch('/api/v1/settings', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengubah pengaturan aplikasi', code: 'FORBIDDEN' });
      return;
    }
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Data pengaturan aplikasi tidak valid', code: 'BAD_REQUEST' });
      return;
    }
    const d = parsed.data;

    if (d.allowed_device_cidrs !== undefined) {
      const cidrCheck = parseAllowedCidrs(d.allowed_device_cidrs);
      if (!cidrCheck.ok) {
        res.status(400).json({ error: cidrCheck.error, code: 'BAD_REQUEST' });
        return;
      }
      appSettings.allowed_device_cidrs = cidrCheck.normalized;
      activeAllowedCidrs = cidrCheck.parsed;
    }

    if (d.clear_logo) {
      appSettings.logo_data_url = null;
    } else if (d.logo_data_url !== undefined) {
      if (d.logo_data_url === null) {
        appSettings.logo_data_url = null;
      } else {
        const logoCheck = validateSafeLogoUrl(d.logo_data_url);
        if (!logoCheck.ok) {
          res.status(400).json({ error: logoCheck.error, code: 'INVALID_LOGO' });
          return;
        }
        appSettings.logo_data_url = logoCheck.value;
      }
    }

    if (d.app_name !== undefined) appSettings.app_name = d.app_name;
    if (d.app_subtitle !== undefined) appSettings.app_subtitle = d.app_subtitle;
    if (d.accent_color !== undefined) appSettings.accent_color = d.accent_color;
    if (d.default_grid_layout !== undefined) appSettings.default_grid_layout = d.default_grid_layout;
    if (d.telegram_enabled !== undefined) appSettings.telegram_enabled = d.telegram_enabled;

    if (d.clear_telegram_bot_token) {
      appSettings.telegram_bot_token_enc = null;
    } else if (d.telegram_bot_token !== undefined && d.telegram_bot_token.trim().length > 0) {
      appSettings.telegram_bot_token_enc = encryptDeviceSecret(d.telegram_bot_token.trim());
    }

    if (d.telegram_chat_id !== undefined) {
      appSettings.telegram_chat_id = d.telegram_chat_id?.trim() || null;
    }

    if (d.telegram_notify_events !== undefined) {
      appSettings.telegram_notify_events = d.telegram_notify_events.filter((e) =>
        ALLOWED_TELEGRAM_EVENTS.has(e),
      );
    }

    appSettings.updated_at = new Date().toISOString();

    recordAudit(
      req.authUser.id,
      req.authUser.username,
      'settings.update',
      'settings',
      '1',
      `Memperbarui pengaturan aplikasi (${appSettings.app_name}, telegram=${appSettings.telegram_enabled})`,
      req.ip || null,
    );

    res.json(toAdminSettingsResponse());
  });

  const telegramTestSchema = z.object({
    bot_token: z.string().max(256).optional(),
    chat_id: z.string().max(64).optional(),
  });

  app.post('/api/v1/settings/telegram/test', requireAuth, async (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat menguji Bot Telegram', code: 'FORBIDDEN' });
      return;
    }
    const parsed = telegramTestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Parameter uji Telegram tidak valid', code: 'BAD_REQUEST' });
      return;
    }

    let token = parsed.data.bot_token?.trim() || '';
    if (!token && appSettings.telegram_bot_token_enc) {
      try {
        token = decryptDeviceSecret(appSettings.telegram_bot_token_enc);
      } catch {
        token = '';
      }
    }
    const chatId = parsed.data.chat_id?.trim() || appSettings.telegram_chat_id || '';

    if (!token) {
      res.status(400).json({ error: 'Bot Token Telegram belum diisi atau tersimpan', code: 'BAD_REQUEST' });
      return;
    }
    if (!chatId) {
      res.status(400).json({ error: 'Chat ID Telegram belum diisi', code: 'BAD_REQUEST' });
      return;
    }

    try {
      await sendTelegramMessage(
        token,
        chatId,
        `[${appSettings.app_name}] Pesan uji notifikasi Bot Telegram berhasil terhubung.`,
      );
      res.json({ ok: true, message: 'Pesan uji berhasil dikirim ke Telegram' });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mengirim pesan uji ke Telegram',
        code: 'TELEGRAM_TEST_FAILED',
      });
    }
  });

  app.get('/api/v1/audit-logs', requireAuth, (req: AuthedRequest, res) => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengakses audit log', code: 'FORBIDDEN' });
      return;
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const actionQ = typeof req.query.action === 'string' ? req.query.action.trim().toLowerCase() : '';
    const actorQ = typeof req.query.actor === 'string' ? req.query.actor.trim().toLowerCase() : '';
    let filtered = auditLogs;
    if (actionQ) filtered = filtered.filter((e) => e.action.toLowerCase().includes(actionQ));
    if (actorQ) filtered = filtered.filter((e) => e.actor_username.toLowerCase().includes(actorQ));
    res.json(filtered.slice(0, limit));
  });

  return app;
}

export function attachEventWebSocketServer(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    const rawUrl = req.url || '';
    if (!rawUrl.startsWith('/api/v1/events/ws')) {
      return;
    }
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const authHeader = req.headers.authorization;
      const bearerToken =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice('Bearer '.length).trim()
          : '';
      const queryToken = url.searchParams.get('token') || '';
      const token = bearerToken || queryToken;
      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      await jwtVerify(token, jwtSecretBytes);
      wss.handleUpgrade(req, socket, head, (ws) => {
        wsSubscribers.add(ws);
        ws.on('close', () => wsSubscribers.delete(ws));
        ws.on('error', () => wsSubscribers.delete(ws));
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  return wss;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  attachEventWebSocketServer(server);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const intervalMs = Math.max(10, Number(process.env.HEALTH_CHECK_INTERVAL_SECS || 30)) * 1000;
  setInterval(() => {
    void runHealthCheckSweep(false);
  }, intervalMs);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CCTV Hub server listening on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.VITEST !== 'true' && process.env.CCTV_TEST !== 'true') {
  startServer().catch((err) => {
    console.error('Failed to start CCTV Hub server:', err);
    process.exit(1);
  });
}

