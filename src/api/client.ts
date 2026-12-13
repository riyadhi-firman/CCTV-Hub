import { useAuthStore } from '@/src/store/authStore';
import type {
  ApplyResyncRequest,
  AuditLogEntry,
  AuthTokenResponse,
  BootstrapAdminRequest,
  BootstrapStatusResponse,
  ChannelPublic,
  CreateDeviceRequest,
  CreateUserRequest,
  DevicePublic,
  DiscoveryResponse,
  ErrorResponse,
  LoginRequest,
  ProbeDeviceRequest,
  ProbeDeviceResponse,
  ResyncDiffResponse,
  UpdateDeviceRequest,
  UpdateUserRequest,
  UserPublic,
  WizardSaveRequest,
} from './schema';

const SERVER_URL_STORAGE_KEY = 'cctvhub_server_url';

export function getServerUrl(): string {
  try {
    const raw = window.localStorage.getItem(SERVER_URL_STORAGE_KEY) ?? '';
    return raw.trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setServerUrl(url: string): string {
  const cleaned = url.trim().replace(/\/+$/, '');
  try {
    if (cleaned) {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getServerUrl();
  if (!base) return path;
  return path.startsWith('/') ? `${base}${path}` : `${base}/${path}`;
}

export function resolveWsUrl(path: string): string {
  const base = getServerUrl();
  if (base) {
    const wsBase = base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    return path.startsWith('/') ? `${wsBase}${path}` : `${wsBase}/${path}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path.startsWith('/') ? path : `/${path}`}`;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let refreshInFlight: Promise<string | null> | null = null;

async function attemptTokenRefresh(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const { refreshToken, setSession, clearSession } = useAuthStore.getState();
    if (!refreshToken) {
      clearSession();
      return null;
    }
    try {
      const res = await fetch(resolveApiUrl('/api/v1/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!res.ok) {
        clearSession();
        return null;
      }
      const data = (await res.json()) as AuthTokenResponse;
      setSession(data);
      return data.access_token;
    } catch {
      clearSession();
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  requiresAuth = true,
  allowRetry = true,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (requiresAuth) {
    const token = useAuthStore.getState().accessToken;
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const res = await fetch(resolveApiUrl(path), { ...options, headers });

  if (res.status === 401 && requiresAuth && allowRetry) {
    const newToken = await attemptTokenRefresh();
    if (newToken) {
      return request<T>(path, options, requiresAuth, false);
    }
  }

  if (!res.ok) {
    let errPayload: ErrorResponse = {
      error: `Permintaan gagal (${res.status})`,
      code: 'HTTP_ERROR',
    };
    try {
      errPayload = (await res.json()) as ErrorResponse;
    } catch {
      // keep fallback error message
    }
    throw new ApiError(res.status, errPayload.code, errPayload.error);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

async function fetchBinaryBlob(path: string, options: RequestInit = {}): Promise<string> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = useAuthStore.getState().accessToken;
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(resolveApiUrl(path), { ...options, headers });
  if (!res.ok) {
    throw new ApiError(res.status, 'SNAPSHOT_ERROR', 'Snapshot tidak tersedia');
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export const apiClient = {
  getBootstrapStatus: () =>
    request<BootstrapStatusResponse>('/api/v1/auth/bootstrap-status', { method: 'GET' }, false),

  bootstrapAdmin: (body: BootstrapAdminRequest) =>
    request<AuthTokenResponse>(
      '/api/v1/auth/bootstrap',
      { method: 'POST', body: JSON.stringify(body) },
      false,
    ),

  login: (body: LoginRequest) =>
    request<AuthTokenResponse>(
      '/api/v1/auth/login',
      { method: 'POST', body: JSON.stringify(body) },
      false,
    ),

  logout: () => {
    const refreshToken = useAuthStore.getState().refreshToken;
    return request<void>(
      '/api/v1/auth/logout',
      { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) },
      true,
      false,
    );
  },

  me: () => request<UserPublic>('/api/v1/auth/me', { method: 'GET' }),

  listDevices: () => request<DevicePublic[]>('/api/v1/devices', { method: 'GET' }),

  createDevice: (body: CreateDeviceRequest) =>
    request<DevicePublic>('/api/v1/devices', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateDevice: (id: string, body: UpdateDeviceRequest) =>
    request<DevicePublic>(`/api/v1/devices/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteDevice: (id: string) =>
    request<void>(`/api/v1/devices/${id}`, { method: 'DELETE' }),

  // M2 Discovery, Probe, Wizard, Channels, Snapshot & Resync
  wsDiscovery: () =>
    request<DiscoveryResponse>('/api/v1/discovery/ws-discovery', { method: 'POST' }),

  portScan: (cidr: string, ports?: number[]) =>
    request<DiscoveryResponse>('/api/v1/discovery/port-scan', {
      method: 'POST',
      body: JSON.stringify({ cidr, ...(ports ? { ports } : {}) }),
    }),

  probeDevice: (body: ProbeDeviceRequest) =>
    request<ProbeDeviceResponse>('/api/v1/devices/probe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  probeSnapshotObjectUrl: (body: ProbeDeviceRequest & { channel_number: number }) =>
    fetchBinaryBlob('/api/v1/devices/probe-snapshot', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  wizardSaveDevice: (body: WizardSaveRequest) =>
    request<DevicePublic>('/api/v1/devices/wizard-save', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listDeviceChannels: (deviceId: string) =>
    request<ChannelPublic[]>(`/api/v1/devices/${deviceId}/channels`, { method: 'GET' }),

  channelSnapshotObjectUrl: (deviceId: string, channelNumber: number) =>
    fetchBinaryBlob(`/api/v1/devices/${deviceId}/channels/${channelNumber}/snapshot`, {
      method: 'GET',
    }),

  resyncPreview: (deviceId: string) =>
    request<ResyncDiffResponse>(`/api/v1/devices/${deviceId}/resync/preview`, {
      method: 'POST',
    }),

  resyncApply: (deviceId: string, body: ApplyResyncRequest) =>
    request<ChannelPublic[]>(`/api/v1/devices/${deviceId}/resync/apply`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listUsers: () => request<UserPublic[]>('/api/v1/users', { method: 'GET' }),

  createUser: (body: CreateUserRequest) =>
    request<UserPublic>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateUser: (id: string, body: UpdateUserRequest) =>
    request<UserPublic>(`/api/v1/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteUser: (id: string) =>
    request<void>(`/api/v1/users/${id}`, { method: 'DELETE' }),

  getUserAccess: (id: string) =>
    request<import('./schema').UserAccess>(`/api/v1/users/${id}`, { method: 'GET' }),

  updateUserAccess: (id: string, body: import('./schema').UserAccess) =>
    request<import('./schema').UserAccess>(`/api/v1/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  listAuditLogs: (limit = 100, action?: string, actor?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (action?.trim()) params.set('action', action.trim());
    if (actor?.trim()) params.set('actor', actor.trim());
    return request<AuditLogEntry[]>(`/api/v1/audit-logs?${params.toString()}`, { method: 'GET' });
  },

  listLiveChannels: () =>
    request<import('./schema').LiveChannelItem[]>('/api/v1/streams/channels', { method: 'GET' }),

  startStream: (body: import('./schema').StartStreamRequest) =>
    request<import('./schema').StreamSessionResponse>('/api/v1/streams/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  searchRecordings: (body: import('./schema').PlaybackSearchRequest) =>
    request<import('./schema').PlaybackSearchResponse>('/api/v1/playback/search', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  startPlayback: (body: import('./schema').StartPlaybackRequest) =>
    request<import('./schema').PlaybackSessionResponse>('/api/v1/playback/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listEvents: (limit = 100, acknowledged?: boolean) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (acknowledged !== undefined) params.set('acknowledged', String(acknowledged));
    return request<import('./schema').DeviceEventPublic[]>(`/api/v1/events?${params.toString()}`, {
      method: 'GET',
    });
  },

  acknowledgeEvent: (id: string) =>
    request<import('./schema').DeviceEventPublic>(`/api/v1/events/${id}/ack`, {
      method: 'POST',
    }),

  triggerHealthCheckNow: () =>
    request<import('./schema').HealthSweepSummary>('/api/v1/monitor/check-now', {
      method: 'POST',
    }),

  ptzControl: (body: import('./schema').PtzControlRequest) =>
    request<import('./schema').PtzControlResponse>('/api/v1/ptz/control', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPublicSettings: () =>
    request<import('./schema').PublicBrandingSettings>(
      '/api/v1/settings/public',
      { method: 'GET' },
      false,
    ),

  getSettings: () =>
    request<import('./schema').AppSettingsPublic>('/api/v1/settings', { method: 'GET' }),

  updateSettings: (body: import('./schema').UpdateAppSettingsRequest) =>
    request<import('./schema').AppSettingsPublic>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  testTelegramBot: (body: import('./schema').TelegramTestRequest = {}) =>
    request<import('./schema').TelegramTestResponse>('/api/v1/settings/telegram/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getSystemMetrics: () =>
    request<import('./schema').SystemMetrics>('/api/v1/system/metrics', { method: 'GET' }),
};
