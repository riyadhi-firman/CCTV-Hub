/**
 * TypeScript client contracts aligned with Rust `utoipa` OpenAPI schema (`/api/openapi.json`).
 * Note: Device passwords and raw credentialed stream URLs are never returned by any API endpoint.
 */

export type UserRole = 'admin' | 'operator' | 'viewer';

export type DeviceProtocol = 'auto' | 'onvif' | 'isapi' | 'dahua' | 'rtsp';

export type DeviceStatus = 'pending' | 'online' | 'offline' | 'auth_error';

export interface ErrorResponse {
  error: string;
  code: string;
}

export interface UserPublic {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

export interface BootstrapStatusResponse {
  needs_setup: boolean;
  env_admin_configured: boolean;
}

export interface BootstrapAdminRequest {
  username: string;
  display_name: string;
  password: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface RefreshRequest {
  refresh_token?: string;
}

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in_secs: number;
  user: UserPublic;
}

export interface CreateUserRequest {
  username: string;
  display_name: string;
  password: string;
  role: UserRole;
}

export interface UpdateUserRequest {
  display_name?: string;
  role?: UserRole;
  is_active?: boolean;
  password?: string;
}

export interface UserAccess {
  device_ids: string[];
  channel_ids: string[];
}

export interface DevicePublic {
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
  has_credentials: boolean;
  status: DeviceStatus;
  channel_count: number;
  last_seen_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateDeviceRequest {
  name: string;
  host: string;
  port: number;
  rtsp_port?: number;
  protocol?: DeviceProtocol;
  brand?: string | null;
  username: string;
  password: string;
}

export interface UpdateDeviceRequest {
  name?: string;
  host?: string;
  port?: number;
  rtsp_port?: number;
  protocol?: DeviceProtocol;
  brand?: string | null;
  username?: string;
  password?: string;
}

export interface ChannelPublic {
  id: string;
  device_id: string;
  channel_number: number;
  external_token: string | null;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  main_stream_preview: string;
  sub_stream_preview: string;
  ptz_supported: boolean;
  is_enabled: boolean;
  status: string;
}

export interface DiscoveredDevice {
  host: string;
  port: number;
  open_ports: number[];
  suggested_protocol: string;
  name: string | null;
  brand: string | null;
  model: string | null;
  source: string;
  xaddr: string | null;
}

export interface DiscoveryResponse {
  devices: DiscoveredDevice[];
  scanned_hosts: number;
}

export interface ProbeDeviceRequest {
  host: string;
  port: number;
  rtsp_port?: number;
  protocol?: DeviceProtocol;
  username: string;
  password: string;
}

export interface ProbeChannelPreview {
  channel_number: number;
  external_token: string | null;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  main_stream_preview: string;
  sub_stream_preview: string;
  ptz_supported: boolean;
}

export interface ProbeDeviceResponse {
  protocol: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  firmware_version: string | null;
  channels: ProbeChannelPreview[];
}

export interface WizardChannelInput {
  channel_number: number;
  external_token: string | null;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  main_stream_url?: string | null;
  sub_stream_url?: string | null;
  ptz_supported: boolean;
  is_enabled: boolean;
}

export interface WizardSaveRequest {
  name: string;
  host: string;
  port: number;
  rtsp_port?: number;
  protocol?: DeviceProtocol;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  firmware_version?: string | null;
  username: string;
  password: string;
  channels: WizardChannelInput[];
}

export interface ResyncDiffResponse {
  device_id: string;
  protocol: string;
  added: ProbeChannelPreview[];
  removed: ChannelPublic[];
  updated: ProbeChannelPreview[];
  unchanged_count: number;
}

export interface ApplyResyncRequest {
  add_channels: WizardChannelInput[];
  remove_channel_numbers: number[];
  update_channels: WizardChannelInput[];
}

export type StreamQuality = 'main' | 'sub';

export interface LiveChannelItem {
  id: string;
  device_id: string;
  device_name: string;
  device_status: string;
  channel_number: number;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  ptz_supported: boolean;
  is_enabled: boolean;
  status: string;
}

export interface StartStreamRequest {
  channel_id: string;
  quality: StreamQuality;
  browser_supports_h265: boolean;
}

export interface StreamSessionResponse {
  channel_id: string;
  path_name: string;
  quality: StreamQuality;
  codec: string;
  transcoded: boolean;
  whep_url: string;
  hls_url: string;
}

export interface PlaybackSearchRequest {
  channel_id: string;
  from: string;
  to: string;
}

export interface RecordingSegmentPublic {
  segment_id: string;
  start_time: string;
  end_time: string;
  duration_secs: number;
  recording_token: string | null;
  playback_preview: string;
}

export interface PlaybackSearchResponse {
  channel_id: string;
  device_name: string;
  channel_name: string;
  protocol: string;
  segments: RecordingSegmentPublic[];
}

export interface StartPlaybackRequest {
  channel_id: string;
  seek_time: string;
  end_time: string;
  speed: number;
  browser_supports_h265: boolean;
}

export interface PlaybackSessionResponse {
  channel_id: string;
  path_name: string;
  seek_time: string;
  end_time: string;
  speed: number;
  codec: string;
  transcoded: boolean;
  whep_url: string;
  hls_url: string;
}

export type PtzCommand =
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'zoom_in'
  | 'zoom_out'
  | 'stop';

export interface PtzControlRequest {
  channel_id: string;
  command: PtzCommand;
  speed?: number;
}

export interface PtzControlResponse {
  ok: boolean;
  command: PtzCommand;
}

export interface DeviceEventPublic {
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

export interface HealthSweepSummary {
  checked_devices: number;
  online_count: number;
  offline_count: number;
}

export interface AuditLogEntry {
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

export interface PublicBrandingSettings {
  app_name: string;
  app_subtitle: string;
  logo_data_url: string | null;
  accent_color: string;
  default_grid_layout: 1 | 4 | 9 | 16;
}

export interface AppSettingsPublic {
  app_name: string;
  app_subtitle: string;
  logo_data_url: string | null;
  accent_color: string;
  default_grid_layout: 1 | 4 | 9 | 16;
  allowed_device_cidrs: string;
  telegram_enabled: boolean;
  has_telegram_bot_token: boolean;
  telegram_bot_token_masked: string | null;
  telegram_chat_id: string | null;
  telegram_notify_events: string[];
  updated_at: string;
}

export interface UpdateAppSettingsRequest {
  app_name?: string;
  app_subtitle?: string;
  logo_data_url?: string | null;
  clear_logo?: boolean;
  accent_color?: string;
  default_grid_layout?: 1 | 4 | 9 | 16;
  allowed_device_cidrs?: string;
  telegram_enabled?: boolean;
  telegram_bot_token?: string;
  clear_telegram_bot_token?: boolean;
  telegram_chat_id?: string | null;
  telegram_notify_events?: string[];
}

export interface TelegramTestRequest {
  bot_token?: string;
  chat_id?: string;
}

export interface TelegramTestResponse {
  ok: boolean;
  message: string;
}

export interface SystemMetrics {
  cpu: {
    percent: number;
    cores: number;
  };
  ram: {
    used_bytes: number;
    total_bytes: number;
    percent: number;
  };
  disk: {
    used_bytes: number;
    total_bytes: number;
    percent: number;
  };
  uptime_secs: number;
}
