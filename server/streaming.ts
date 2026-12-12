import { sanitizeUrlNoCredentials } from './drivers.ts';

export type StreamQuality = 'main' | 'sub';

export interface MediaMtxPathConfig {
  source: string;
  sourceOnDemand: boolean;
  sourceOnDemandStartTimeout: string;
  sourceOnDemandCloseAfter: string;
  rtspTransport: 'tcp';
  record: false;
  runOnDemand?: string;
  runOnDemandCloseAfter?: string;
}

export function attachRtspCredentials(rawUrl: string, username: string, password: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.username && username) {
      parsed.username = username;
      parsed.password = password;
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function buildMediaMtxPathName(
  deviceId: string,
  channelNumber: number,
  quality: StreamQuality,
): string {
  const shortDev = deviceId.replace(/-/g, '').slice(0, 12);
  return `cam_${shortDev}_ch${channelNumber}_${quality}`;
}

export function isHevcCodec(codec: string): boolean {
  const upper = codec.trim().toUpperCase();
  return upper.includes('265') || upper.includes('HEVC');
}

export function isSafePathSegment(seg: string): boolean {
  return (
    seg.length > 0 &&
    seg.length <= 128 &&
    !seg.includes('..') &&
    /^[a-zA-Z0-9_.-]+$/.test(seg)
  );
}

/**
 * Generates MediaMTX path configuration guaranteeing:
 * - record: false (never records permanently)
 * - sourceOnDemand: true (one shared RTSP upstream per camera + quality)
 * - FFmpeg H.265 -> H.264 transcoding only when enabled and browser lacks HEVC support
 */
export function buildMediaMtxPathConfig(
  pathName: string,
  rawStreamUrl: string,
  username: string,
  password: string,
  codec: string,
  enableH265Transcode: boolean,
  browserSupportsH265: boolean,
): { config: MediaMtxPathConfig; transcoded: boolean } {
  const cleanUrl = sanitizeUrlNoCredentials(rawStreamUrl);
  const authUrl = attachRtspCredentials(cleanUrl, username, password);
  const shouldTranscode = enableH265Transcode && !browserSupportsH265 && isHevcCodec(codec);

  if (shouldTranscode) {
    return {
      config: {
        source: 'publisher',
        sourceOnDemand: false,
        sourceOnDemandStartTimeout: '10s',
        sourceOnDemandCloseAfter: '15s',
        rtspTransport: 'tcp',
        record: false,
        runOnDemand: `ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i "${authUrl}" -c:v libx264 -preset ultrafast -tune zerolatency -an -f rtsp rtsp://127.0.0.1:8554/${pathName}`,
        runOnDemandCloseAfter: '15s',
      },
      transcoded: true,
    };
  }

  return {
    config: {
      source: authUrl,
      sourceOnDemand: true,
      sourceOnDemandStartTimeout: '10s',
      sourceOnDemandCloseAfter: '15s',
      rtspTransport: 'tcp',
      record: false,
    },
    transcoded: false,
  };
}

export async function provisionMediaMtxPath(
  apiBaseUrl: string,
  pathName: string,
  config: MediaMtxPathConfig,
): Promise<void> {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const addResp = await fetch(`${base}/v3/config/paths/add/${pathName}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
      signal: controller.signal,
    });

    if (addResp.ok) return;

    if (addResp.status === 400 || addResp.status === 409) {
      const patchResp = await fetch(`${base}/v3/config/paths/patch/${pathName}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
        signal: controller.signal,
      });
      if (patchResp.ok) return;
      throw new Error('Gagal memperbarui jalur stream di MediaMTX');
    }

    throw new Error(`MediaMTX menolak konfigurasi stream (${addResp.status})`);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('MediaMTX sidecar timeout');
    }
    throw err instanceof Error ? err : new Error('MediaMTX sidecar tidak dapat dijangkau');
  } finally {
    clearTimeout(timer);
  }
}

function formatCompactUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function formatDahuaUnderscoreUtc(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}_${pad(d.getUTCMonth() + 1)}_${pad(d.getUTCDate())}_${pad(d.getUTCHours())}_${pad(d.getUTCMinutes())}_${pad(d.getUTCSeconds())}`;
}

export function buildPlaybackRtspUrl(
  protocol: string,
  host: string,
  rtspPort: number,
  channelNumber: number,
  externalToken: string | null,
  seekIso: string,
  endIso: string,
): string {
  if (protocol === 'isapi') {
    const trackId = channelNumber * 100 + 1;
    return `rtsp://${host}:${rtspPort}/Streaming/tracks/${trackId}?starttime=${formatCompactUtc(seekIso)}&endtime=${formatCompactUtc(endIso)}`;
  }
  if (protocol === 'dahua') {
    return `rtsp://${host}:${rtspPort}/cam/playback?channel=${channelNumber}&starttime=${formatDahuaUnderscoreUtc(seekIso)}&endtime=${formatDahuaUnderscoreUtc(endIso)}`;
  }
  const token = externalToken || `ch${channelNumber}`;
  return `rtsp://${host}:${rtspPort}/onvif/replay/${token}?starttime=${formatCompactUtc(seekIso)}&endtime=${formatCompactUtc(endIso)}`;
}

export function buildPlaybackPathName(
  deviceId: string,
  channelNumber: number,
  seekIso: string,
  speed: number,
): string {
  const shortDev = deviceId.replace(/-/g, '').slice(0, 12);
  const ts = Math.floor(new Date(seekIso).getTime() / 1000);
  const sp = String(speed).replace('.', 'p');
  return `pb_${shortDev}_ch${channelNumber}_${ts}_${sp}`;
}

export function buildMediaMtxPlaybackConfig(
  pathName: string,
  rawPlaybackUrl: string,
  username: string,
  password: string,
  codec: string,
  speed: number,
  enableH265Transcode: boolean,
  browserSupportsH265: boolean,
): { config: MediaMtxPathConfig; transcoded: boolean } {
  const cleanUrl = sanitizeUrlNoCredentials(rawPlaybackUrl);
  const authUrl = attachRtspCredentials(cleanUrl, username, password);
  const needsH265 = enableH265Transcode && !browserSupportsH265 && isHevcCodec(codec);
  const needsSpeed = Math.abs(speed - 1.0) > 0.05;

  if (needsH265 || (enableH265Transcode && needsSpeed)) {
    const vf = needsSpeed ? `-vf "setpts=PTS/${speed.toFixed(2)}" ` : '';
    return {
      config: {
        source: 'publisher',
        sourceOnDemand: false,
        sourceOnDemandStartTimeout: '10s',
        sourceOnDemandCloseAfter: '15s',
        rtspTransport: 'tcp',
        record: false,
        runOnDemand: `ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i "${authUrl}" ${vf}-c:v libx264 -preset ultrafast -tune zerolatency -an -f rtsp rtsp://127.0.0.1:8554/${pathName}`,
        runOnDemandCloseAfter: '15s',
      },
      transcoded: true,
    };
  }

  return {
    config: {
      source: authUrl,
      sourceOnDemand: true,
      sourceOnDemandStartTimeout: '10s',
      sourceOnDemandCloseAfter: '15s',
      rtspTransport: 'tcp',
      record: false,
    },
    transcoded: false,
  };
}

