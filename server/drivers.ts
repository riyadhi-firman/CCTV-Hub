import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';

export interface DeviceCredentials {
  host: string;
  port: number;
  rtsp_port: number;
  username: string;
  password: string;
}

export interface DeviceSystemInfo {
  protocol: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  firmware_version: string | null;
}

export interface DetectedChannel {
  channel_number: number;
  external_token: string | null;
  name: string;
  codec: string;
  resolution: string | null;
  fps: number | null;
  main_stream_url: string;
  sub_stream_url: string;
  ptz_supported: boolean;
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

export interface RecordingSegment {
  start_time: string;
  end_time: string;
  playback_rtsp_url: string;
  recording_token: string | null;
}

export class DriverFailure extends Error {
  kind: 'auth' | 'unreachable' | 'unsupported' | 'parse';
  constructor(kind: 'auth' | 'unreachable' | 'unsupported' | 'parse', message: string) {
    super(message);
    this.kind = kind;
  }
}

export function sanitizeUrlNoCredentials(raw: string): string {
  try {
    const parsed = new URL(raw);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return raw.replace(/\/\/[^/@]+@/, '//');
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildWsSecurityHeader(username: string, password: string): string {
  const nonceRaw = crypto.randomBytes(16);
  const nonceB64 = nonceRaw.toString('base64');
  const created = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const digestB64 = crypto
    .createHash('sha1')
    .update(Buffer.concat([nonceRaw, Buffer.from(created, 'utf8'), Buffer.from(password, 'utf8')]))
    .digest('base64');

  return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${escapeXml(username)}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digestB64}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonceB64}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>`;
}

function buildSoapEnvelope(username: string, password: string, body: string): string {
  const sec = username ? buildWsSecurityHeader(username, password) : '';
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${sec}<s:Body>${body}</s:Body></s:Envelope>`;
}

function extractTagValue(xml: string, tagName: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}[^>]*>([^<]+)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : null;
}

export function parseOnvifDeviceInfo(xml: string): DeviceSystemInfo {
  const brand = extractTagValue(xml, 'Manufacturer');
  const model = extractTagValue(xml, 'Model');
  const firmware_version = extractTagValue(xml, 'FirmwareVersion');
  const serial_number = extractTagValue(xml, 'SerialNumber');

  if (!xml.includes('GetDeviceInformationResponse') && !brand && !model) {
    throw new DriverFailure('parse', 'Missing GetDeviceInformationResponse');
  }

  return {
    protocol: 'onvif',
    brand,
    model,
    serial_number,
    firmware_version,
  };
}

export function parseOnvifMediaXAddr(xml: string): string | null {
  const mediaMatch = xml.match(/<(?:[a-zA-Z0-9_-]+:)?Media[^>]*>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?XAddr[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?XAddr>/i);
  return mediaMatch ? mediaMatch[1].trim() : null;
}

export function parseOnvifProfiles(xml: string): Array<{
  token: string;
  name: string;
  videoSourceToken: string;
  codec: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  ptzSupported: boolean;
}> {
  const profiles: Array<{
    token: string;
    name: string;
    videoSourceToken: string;
    codec: string;
    width: number | null;
    height: number | null;
    fps: number | null;
    ptzSupported: boolean;
  }> = [];

  const profileRegex = /<(?:[a-zA-Z0-9_-]+:)?Profiles\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Profiles>/gi;
  let m: RegExpExecArray | null;
  while ((m = profileRegex.exec(xml)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const tokenMatch = attrs.match(/token="([^"]+)"/i);
    const token = tokenMatch ? tokenMatch[1] : `profile_${profiles.length + 1}`;
    const name = extractTagValue(inner, 'Name') || token;
    const videoSourceToken = extractTagValue(inner, 'SourceToken') || token;
    const codec = (extractTagValue(inner, 'Encoding') || 'H264').toUpperCase();
    const wRaw = extractTagValue(inner, 'Width');
    const hRaw = extractTagValue(inner, 'Height');
    const fpsRaw = extractTagValue(inner, 'FrameRateLimit');

    profiles.push({
      token,
      name,
      videoSourceToken,
      codec,
      width: wRaw ? Number.parseInt(wRaw, 10) || null : null,
      height: hRaw ? Number.parseInt(hRaw, 10) || null : null,
      fps: fpsRaw ? Number.parseInt(fpsRaw, 10) || null : null,
      ptzSupported: /PTZConfiguration/i.test(inner),
    });
  }
  return profiles;
}

export function parseIsapiDeviceInfo(xml: string): DeviceSystemInfo {
  const model = extractTagValue(xml, 'model');
  const serial_number = extractTagValue(xml, 'serialNumber');
  const firmware_version = extractTagValue(xml, 'firmwareVersion');
  if (!xml.includes('DeviceInfo') && !model && !serial_number) {
    throw new DriverFailure('parse', 'Invalid ISAPI DeviceInfo XML');
  }
  return {
    protocol: 'isapi',
    brand: 'Hikvision',
    model,
    serial_number,
    firmware_version,
  };
}

export function parseIsapiChannels(xml: string, host: string, rtspPort: number): DetectedChannel[] {
  const rawList: Array<{
    id: number;
    name: string;
    codec: string;
    width: number | null;
    height: number | null;
    fps: number | null;
  }> = [];

  const chRegex = /<(?:[a-zA-Z0-9_-]+:)?StreamingChannel\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?StreamingChannel>/gi;
  let m: RegExpExecArray | null;
  while ((m = chRegex.exec(xml)) !== null) {
    const inner = m[1];
    const id = Number.parseInt(extractTagValue(inner, 'id') || '0', 10);
    if (!id) continue;
    const name = extractTagValue(inner, 'channelName') || '';
    const codec = (extractTagValue(inner, 'videoCodecType') || 'H264').toUpperCase();
    const width = Number.parseInt(extractTagValue(inner, 'videoResolutionWidth') || '0', 10) || null;
    const height = Number.parseInt(extractTagValue(inner, 'videoResolutionHeight') || '0', 10) || null;
    const fpsRaw = Number.parseInt(extractTagValue(inner, 'maxFrameRate') || '0', 10);
    const fps = fpsRaw ? (fpsRaw > 120 ? Math.round(fpsRaw / 100) : fpsRaw) : null;
    rawList.push({ id, name, codec, width, height, fps });
  }

  const grouped = new Map<number, typeof rawList>();
  for (const st of rawList) {
    const chNum = st.id >= 100 ? Math.floor(st.id / 100) : st.id;
    const arr = grouped.get(chNum) || [];
    arr.push(st);
    grouped.set(chNum, arr);
  }

  return Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([chNum, list]) => {
      const ranked = [...list].sort((a, b) =>
        (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) || a.id - b.id,
      );
      const main = ranked[0];
      const sub = ranked[ranked.length - 1] || main;
      return {
        channel_number: chNum,
        external_token: String(main.id),
        name: main.name || `Kamera ${String(chNum).padStart(2, '0')}`,
        codec: main.codec,
        resolution: main.width && main.height ? `${main.width}x${main.height}` : null,
        fps: main.fps,
        main_stream_url: `rtsp://${host}:${rtspPort}/Streaming/Channels/${main.id}`,
        sub_stream_url: `rtsp://${host}:${rtspPort}/Streaming/Channels/${sub.id}`,
        ptz_supported: false,
      };
    });
}

export function parseDahuaSystemInfo(body: string): DeviceSystemInfo {
  let model: string | null = null;
  let serial_number: string | null = null;
  let firmware_version: string | null = null;

  for (const line of body.split('\n')) {
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (!v) continue;
    if ((k === 'deviceType' || k === 'hardwareVersion') && !model) model = v;
    if (k === 'serialNumber') serial_number = v;
    if (k === 'version' || k === 'softwareVersion') firmware_version = v;
  }

  if (!model && !serial_number && !firmware_version) {
    throw new DriverFailure('parse', 'Invalid Dahua magicBox response');
  }

  return {
    protocol: 'dahua',
    brand: 'Dahua',
    model,
    serial_number,
    firmware_version,
  };
}

export function parseDahuaChannels(body: string, host: string, rtspPort: number): DetectedChannel[] {
  const map = new Map<number, string>();
  for (const line of body.split('\n')) {
    const m = line.trim().match(/^table\.ChannelTitle\[(\d+)\]\.Name=(.*)$/);
    if (m) {
      const chNum = Number.parseInt(m[1], 10) + 1;
      const name = m[2].trim() || `Channel ${String(chNum).padStart(2, '0')}`;
      map.set(chNum, name);
    }
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([chNum, name]) => ({
      channel_number: chNum,
      external_token: `dahua_ch_${chNum}`,
      name,
      codec: 'H264',
      resolution: null,
      fps: null,
      main_stream_url: `rtsp://${host}:${rtspPort}/cam/realmonitor?channel=${chNum}&subtype=0`,
      sub_stream_url: `rtsp://${host}:${rtspPort}/cam/realmonitor?channel=${chNum}&subtype=1`,
      ptz_supported: false,
    }));
}

export function parseWsDiscoveryXml(xml: string): DiscoveredDevice[] {
  const out: DiscoveredDevice[] = [];
  const matchRegex = /<(?:[a-zA-Z0-9_-]+:)?ProbeMatch\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?ProbeMatch>/gi;
  let m: RegExpExecArray | null;
  while ((m = matchRegex.exec(xml)) !== null) {
    const inner = m[1];
    const xaddrs = extractTagValue(inner, 'XAddrs') || '';
    const scopes = extractTagValue(inner, 'Scopes') || '';
    const firstUrl = xaddrs.split(/\s+/).find(Boolean);
    if (!firstUrl) continue;
    try {
      const parsed = new URL(firstUrl);
      const host = parsed.hostname;
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
      let name: string | null = null;
      let model: string | null = null;
      let brand: string | null = null;
      for (const s of scopes.split(/\s+/)) {
        if (s.startsWith('onvif://www.onvif.org/name/')) {
          name = decodeURIComponent(s.slice('onvif://www.onvif.org/name/'.length));
        } else if (s.startsWith('onvif://www.onvif.org/hardware/')) {
          model = decodeURIComponent(s.slice('onvif://www.onvif.org/hardware/'.length));
        } else if (s.startsWith('onvif://www.onvif.org/manufacturer/')) {
          brand = decodeURIComponent(s.slice('onvif://www.onvif.org/manufacturer/'.length));
        }
      }
      out.push({
        host,
        port,
        open_ports: [port],
        suggested_protocol: 'onvif',
        name,
        brand,
        model,
        source: 'ws-discovery',
        xaddr: firstUrl,
      });
    } catch {
      continue;
    }
  }
  return out;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new DriverFailure('unreachable', 'Timeout menghubungi perangkat');
    }
    throw new DriverFailure('unreachable', 'Perangkat tidak dapat dijangkau');
  } finally {
    clearTimeout(timer);
  }
}

function md5Hex(s: string): string {
  return crypto.createHash('md5').update(s).digest('hex');
}

function extractDigestParam(header: string, key: string): string | null {
  const re = new RegExp(`${key}=(?:"([^"]+)"|([^,\\s]+))`, 'i');
  const m = header.match(re);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

async function fetchWithDigestOrBasic(
  url: string,
  username: string,
  password: string,
): Promise<Response> {
  const first = await fetchWithTimeout(url);
  if (first.status !== 401) return first;

  const wwwAuth = first.headers.get('www-authenticate') || '';
  if (wwwAuth.toLowerCase().startsWith('digest ')) {
    const realm = extractDigestParam(wwwAuth, 'realm');
    const nonce = extractDigestParam(wwwAuth, 'nonce');
    const qop = extractDigestParam(wwwAuth, 'qop');
    const opaque = extractDigestParam(wwwAuth, 'opaque');
    if (realm && nonce) {
      const u = new URL(url);
      const uri = `${u.pathname}${u.search}`;
      const ha1 = md5Hex(`${username}:${realm}:${password}`);
      const ha2 = md5Hex(`GET:${uri}`);
      let authHeader: string;
      if (qop && qop.includes('auth')) {
        const nc = '00000001';
        const cnonce = 'd4f1a2b3';
        const resp = md5Hex(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
        authHeader = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}", qop=auth, nc=${nc}, cnonce="${cnonce}"`;
      } else {
        const resp = md5Hex(`${ha1}:${nonce}:${ha2}`);
        authHeader = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}"`;
      }
      if (opaque) authHeader += `, opaque="${opaque}"`;
      const retried = await fetchWithTimeout(url, { headers: { Authorization: authHeader } });
      if (retried.status === 401) throw new DriverFailure('auth', 'Autentikasi ditolak');
      return retried;
    }
  }

  const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const retried = await fetchWithTimeout(url, { headers: { Authorization: basic } });
  if (retried.status === 401) throw new DriverFailure('auth', 'Autentikasi ditolak');
  return retried;
}

async function postWithDigestOrBasic(
  url: string,
  username: string,
  password: string,
  contentType: string,
  body: string,
): Promise<Response> {
  const first = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  });
  if (first.status !== 401) return first;

  const wwwAuth = first.headers.get('www-authenticate') || '';
  if (wwwAuth.toLowerCase().startsWith('digest ')) {
    const realm = extractDigestParam(wwwAuth, 'realm');
    const nonce = extractDigestParam(wwwAuth, 'nonce');
    const qop = extractDigestParam(wwwAuth, 'qop');
    const opaque = extractDigestParam(wwwAuth, 'opaque');
    if (realm && nonce) {
      const u = new URL(url);
      const uri = `${u.pathname}${u.search}`;
      const ha1 = md5Hex(`${username}:${realm}:${password}`);
      const ha2 = md5Hex(`POST:${uri}`);
      let authHeader: string;
      if (qop && qop.includes('auth')) {
        const nc = '00000001';
        const cnonce = 'd4f1a2b3';
        const resp = md5Hex(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
        authHeader = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}", qop=auth, nc=${nc}, cnonce="${cnonce}"`;
      } else {
        const resp = md5Hex(`${ha1}:${nonce}:${ha2}`);
        authHeader = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}"`;
      }
      if (opaque) authHeader += `, opaque="${opaque}"`;
      const retried = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': contentType, Authorization: authHeader },
        body,
      });
      if (retried.status === 401) throw new DriverFailure('auth', 'Autentikasi ditolak');
      return retried;
    }
  }

  const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const retried = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, Authorization: basic },
    body,
  });
  if (retried.status === 401) throw new DriverFailure('auth', 'Autentikasi ditolak');
  return retried;
}

async function sendOnvifSoap(url: string, creds: DeviceCredentials, body: string): Promise<string> {
  const xml = buildSoapEnvelope(creds.username, creds.password, body);
  const resp = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: xml,
  });
  const text = await resp.text();
  if (resp.status === 401 || text.includes('NotAuthorized') || text.includes('FailedAuthentication')) {
    throw new DriverFailure('auth', 'Autentikasi ONVIF ditolak');
  }
  if (!resp.ok) {
    throw new DriverFailure('parse', `ONVIF HTTP ${resp.status}`);
  }
  return text;
}

async function probeOnvif(creds: DeviceCredentials): Promise<{
  info: DeviceSystemInfo;
  channels: DetectedChannel[];
}> {
  const deviceUrl = `http://${creds.host}:${creds.port}/onvif/device_service`;
  const infoXml = await sendOnvifSoap(
    deviceUrl,
    creds,
    '<GetDeviceInformation xmlns="http://www.onvif.org/ver10/device/wsdl"/>',
  );
  const info = parseOnvifDeviceInfo(infoXml);

  let mediaUrl = `http://${creds.host}:${creds.port}/onvif/media_service`;
  try {
    const capXml = await sendOnvifSoap(
      deviceUrl,
      creds,
      '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>All</Category></GetCapabilities>',
    );
    mediaUrl = parseOnvifMediaXAddr(capXml) || mediaUrl;
  } catch {
    // keep fallback media_service path
  }

  const profilesXml = await sendOnvifSoap(
    mediaUrl,
    creds,
    '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>',
  );
  const profiles = parseOnvifProfiles(profilesXml);

  const grouped = new Map<string, typeof profiles>();
  for (const p of profiles) {
    const arr = grouped.get(p.videoSourceToken) || [];
    arr.push(p);
    grouped.set(p.videoSourceToken, arr);
  }

  const channels: DetectedChannel[] = [];
  let idx = 0;
  for (const list of grouped.values()) {
    idx += 1;
    list.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    const main = list[0];
    const sub = list[list.length - 1] || main;

    const getStreamUri = async (token: string) => {
      try {
        const resXml = await sendOnvifSoap(
          mediaUrl,
          creds,
          `<GetStreamUri xmlns="http://www.onvif.org/ver10/media/wsdl"><StreamSetup><Stream xmlns="http://www.onvif.org/ver10/schema">RTP-Unicast</Stream><Transport xmlns="http://www.onvif.org/ver10/schema"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>${escapeXml(token)}</ProfileToken></GetStreamUri>`,
        );
        return extractTagValue(resXml, 'Uri');
      } catch {
        return null;
      }
    };

    const mainUri =
      (await getStreamUri(main.token)) ||
      `rtsp://${creds.host}:${creds.rtsp_port}/onvif/${main.token}`;
    const subUri =
      sub.token !== main.token
        ? (await getStreamUri(sub.token)) || mainUri
        : mainUri;

    channels.push({
      channel_number: idx,
      external_token: main.token,
      name: main.name,
      codec: main.codec,
      resolution: main.width && main.height ? `${main.width}x${main.height}` : null,
      fps: main.fps,
      main_stream_url: sanitizeUrlNoCredentials(mainUri),
      sub_stream_url: sanitizeUrlNoCredentials(subUri),
      ptz_supported: list.some((p) => p.ptzSupported),
    });
  }

  return { info, channels };
}

async function probeIsapi(creds: DeviceCredentials): Promise<{
  info: DeviceSystemInfo;
  channels: DetectedChannel[];
}> {
  const infoResp = await fetchWithDigestOrBasic(
    `http://${creds.host}:${creds.port}/ISAPI/System/deviceInfo`,
    creds.username,
    creds.password,
  );
  if (!infoResp.ok) throw new DriverFailure('unreachable', 'ISAPI unreachable');
  const info = parseIsapiDeviceInfo(await infoResp.text());

  let channels: DetectedChannel[] = [];
  const chResp = await fetchWithDigestOrBasic(
    `http://${creds.host}:${creds.port}/ISAPI/Streaming/channels`,
    creds.username,
    creds.password,
  );
  if (chResp.ok) {
    channels = parseIsapiChannels(await chResp.text(), creds.host, creds.rtsp_port);
  }
  return { info, channels };
}

async function probeDahua(creds: DeviceCredentials): Promise<{
  info: DeviceSystemInfo;
  channels: DetectedChannel[];
}> {
  const infoResp = await fetchWithDigestOrBasic(
    `http://${creds.host}:${creds.port}/cgi-bin/magicBox.cgi?action=getSystemInfo`,
    creds.username,
    creds.password,
  );
  if (!infoResp.ok) throw new DriverFailure('unreachable', 'Dahua unreachable');
  const info = parseDahuaSystemInfo(await infoResp.text());

  let channels: DetectedChannel[] = [];
  const chResp = await fetchWithDigestOrBasic(
    `http://${creds.host}:${creds.port}/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle`,
    creds.username,
    creds.password,
  );
  if (chResp.ok) {
    channels = parseDahuaChannels(await chResp.text(), creds.host, creds.rtsp_port);
  }
  return { info, channels };
}

async function probeGenericRtsp(creds: DeviceCredentials): Promise<{
  info: DeviceSystemInfo;
  channels: DetectedChannel[];
}> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: creds.host, port: creds.rtsp_port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new DriverFailure('unreachable', 'RTSP timeout'));
    }, 3000);

    socket.on('connect', () => {
      socket.write(`OPTIONS rtsp://${creds.host}:${creds.rtsp_port}/ RTSP/1.0\r\nCSeq: 1\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      clearTimeout(timer);
      const txt = chunk.toString('utf8');
      socket.destroy();
      if (txt.startsWith('RTSP/1.')) resolve();
      else reject(new DriverFailure('parse', 'Invalid RTSP handshake'));
    });
    socket.on('error', () => {
      clearTimeout(timer);
      reject(new DriverFailure('unreachable', 'RTSP unreachable'));
    });
  });

  return {
    info: {
      protocol: 'rtsp',
      brand: null,
      model: 'Generic RTSP Device',
      serial_number: null,
      firmware_version: null,
    },
    channels: [
      {
        channel_number: 1,
        external_token: 'rtsp_ch_1',
        name: 'Stream Utama RTSP',
        codec: 'H264',
        resolution: null,
        fps: null,
        main_stream_url: `rtsp://${creds.host}:${creds.rtsp_port}/stream1`,
        sub_stream_url: `rtsp://${creds.host}:${creds.rtsp_port}/stream2`,
        ptz_supported: false,
      },
    ],
  };
}

export async function autoProbeDevice(
  preferredProtocol: string,
  creds: DeviceCredentials,
): Promise<{ info: DeviceSystemInfo; channels: DetectedChannel[] }> {
  const runOne = (proto: string) => {
    switch (proto) {
      case 'onvif':
        return probeOnvif(creds);
      case 'isapi':
        return probeIsapi(creds);
      case 'dahua':
        return probeDahua(creds);
      default:
        return probeGenericRtsp(creds);
    }
  };

  if (preferredProtocol !== 'auto') {
    return runOne(preferredProtocol);
  }

  let sawAuthError = false;
  for (const proto of ['onvif', 'isapi', 'dahua', 'rtsp']) {
    try {
      return await runOne(proto);
    } catch (err) {
      if (err instanceof DriverFailure && err.kind === 'auth') {
        sawAuthError = true;
      }
    }
  }
  if (sawAuthError) {
    throw new DriverFailure('auth', 'Autentikasi ke DVR/NVR ditolak (cek username/password)');
  }
  throw new DriverFailure('unreachable', 'Perangkat DVR/NVR tidak dapat dijangkau pada protokol ONVIF/ISAPI/Dahua/RTSP');
}

export async function fetchChannelSnapshot(
  protocol: string,
  creds: DeviceCredentials,
  channelNumber: number,
): Promise<Buffer> {
  const effectiveProto = protocol === 'auto' ? 'onvif' : protocol;

  if (effectiveProto === 'isapi') {
    const streamId = channelNumber * 100 + 1;
    const resp = await fetchWithDigestOrBasic(
      `http://${creds.host}:${creds.port}/ISAPI/Streaming/channels/${streamId}/picture`,
      creds.username,
      creds.password,
    );
    if (!resp.ok) throw new DriverFailure('unreachable', 'Gagal mengambil snapshot ISAPI');
    return Buffer.from(await resp.arrayBuffer());
  }

  if (effectiveProto === 'dahua') {
    const resp = await fetchWithDigestOrBasic(
      `http://${creds.host}:${creds.port}/cgi-bin/snapshot.cgi?channel=${channelNumber}`,
      creds.username,
      creds.password,
    );
    if (!resp.ok) throw new DriverFailure('unreachable', 'Gagal mengambil snapshot Dahua');
    return Buffer.from(await resp.arrayBuffer());
  }

  if (effectiveProto === 'onvif') {
    const deviceUrl = `http://${creds.host}:${creds.port}/onvif/device_service`;
    let mediaUrl = `http://${creds.host}:${creds.port}/onvif/media_service`;
    try {
      const capXml = await sendOnvifSoap(
        deviceUrl,
        creds,
        '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>Media</Category></GetCapabilities>',
      );
      mediaUrl = parseOnvifMediaXAddr(capXml) || mediaUrl;
    } catch {
      // keep fallback
    }
    const profilesXml = await sendOnvifSoap(
      mediaUrl,
      creds,
      '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>',
    );
    const profiles = parseOnvifProfiles(profilesXml);
    const grouped = new Map<string, typeof profiles>();
    for (const p of profiles) {
      const arr = grouped.get(p.videoSourceToken) || [];
      arr.push(p);
      grouped.set(p.videoSourceToken, arr);
    }
    const targetList = Array.from(grouped.values())[Math.max(0, channelNumber - 1)];
    const target = targetList?.[0];
    if (!target) {
      throw new DriverFailure('unsupported', 'Channel snapshot tidak ditemukan');
    }
    const snapXml = await sendOnvifSoap(
      mediaUrl,
      creds,
      `<GetSnapshotUri xmlns="http://www.onvif.org/ver10/media/wsdl"><ProfileToken>${escapeXml(target.token)}</ProfileToken></GetSnapshotUri>`,
    );
    const snapUri = extractTagValue(snapXml, 'Uri');
    if (!snapUri) {
      throw new DriverFailure('unsupported', 'Perangkat tidak menyediakan SnapshotUri');
    }
    const resp = await fetchWithDigestOrBasic(snapUri, creds.username, creds.password);
    if (!resp.ok) throw new DriverFailure('unreachable', 'Gagal mengunduh gambar snapshot');
    return Buffer.from(await resp.arrayBuffer());
  }

  throw new DriverFailure('unsupported', 'Snapshot HTTP tidak tersedia pada mode RTSP generik');
}

export function parseOnvifSearchResults(xml: string): Array<{
  recordingToken: string;
  earliest: string;
  latest: string;
}> {
  const out: Array<{ recordingToken: string; earliest: string; latest: string }> = [];
  const itemRe = /<(?:[a-zA-Z0-9_-]+:)?RecordingInformation\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?RecordingInformation>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const inner = m[1];
    const token = extractTagValue(inner, 'RecordingToken');
    const earliest = extractTagValue(inner, 'EarliestRecording') || extractTagValue(inner, 'DataFrom');
    const latest = extractTagValue(inner, 'LatestRecording') || extractTagValue(inner, 'DataUntil');
    if (token && earliest && latest && new Date(latest).getTime() > new Date(earliest).getTime()) {
      out.push({
        recordingToken: token,
        earliest: new Date(earliest).toISOString(),
        latest: new Date(latest).toISOString(),
      });
    }
  }
  return out;
}

function formatCompactUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function formatDahuaUnderscoreUtc(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}_${pad(d.getUTCMonth() + 1)}_${pad(d.getUTCDate())}_${pad(d.getUTCHours())}_${pad(d.getUTCMinutes())}_${pad(d.getUTCSeconds())}`;
}

export function parseIsapiSearchResults(
  xml: string,
  host: string,
  rtspPort: number,
  channelNumber: number,
): RecordingSegment[] {
  const out: RecordingSegment[] = [];
  const itemRe = /<(?:[a-zA-Z0-9_-]+:)?searchMatchItem\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?searchMatchItem>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const inner = m[1];
    const startRaw = extractTagValue(inner, 'startTime');
    const endRaw = extractTagValue(inner, 'endTime');
    const playbackUri = extractTagValue(inner, 'playbackURI');
    if (!startRaw || !endRaw) continue;
    const sDate = new Date(startRaw);
    const eDate = new Date(endRaw);
    if (Number.isNaN(sDate.getTime()) || Number.isNaN(eDate.getTime()) || eDate <= sDate) continue;
    const trackId = channelNumber * 100 + 1;
    const cleanUri = playbackUri
      ? sanitizeUrlNoCredentials(playbackUri.replace(/&amp;/g, '&'))
      : `rtsp://${host}:${rtspPort}/Streaming/tracks/${trackId}?starttime=${formatCompactUtc(sDate.toISOString())}&endtime=${formatCompactUtc(eDate.toISOString())}`;
    out.push({
      start_time: sDate.toISOString(),
      end_time: eDate.toISOString(),
      playback_rtsp_url: cleanUri,
      recording_token: `isapi_${trackId}_${Math.floor(sDate.getTime() / 1000)}`,
    });
  }
  return out.sort((a, b) => a.start_time.localeCompare(b.start_time));
}

export function parseDahuaMediaFiles(
  body: string,
  host: string,
  rtspPort: number,
  channelNumber: number,
): RecordingSegment[] {
  const items = new Map<number, { start?: string; end?: string }>();
  for (const line of body.split('\n')) {
    const m = line.trim().match(/^items\[(\d+)\]\.(StartTime|EndTime)=(.+)$/);
    if (!m) continue;
    const idx = Number.parseInt(m[1], 10);
    const entry = items.get(idx) || {};
    const iso = m[3].trim().includes('T')
      ? new Date(m[3].trim()).toISOString()
      : new Date(`${m[3].trim().replace(' ', 'T')}Z`).toISOString();
    if (m[2] === 'StartTime') entry.start = iso;
    else entry.end = iso;
    items.set(idx, entry);
  }
  const out: RecordingSegment[] = [];
  for (const entry of items.values()) {
    if (!entry.start || !entry.end) continue;
    if (new Date(entry.end) <= new Date(entry.start)) continue;
    out.push({
      start_time: entry.start,
      end_time: entry.end,
      playback_rtsp_url: `rtsp://${host}:${rtspPort}/cam/playback?channel=${channelNumber}&starttime=${formatDahuaUnderscoreUtc(entry.start)}&endtime=${formatDahuaUnderscoreUtc(entry.end)}`,
      recording_token: `dahua_ch${channelNumber}_${Math.floor(new Date(entry.start).getTime() / 1000)}`,
    });
  }
  return out.sort((a, b) => a.start_time.localeCompare(b.start_time));
}

export async function queryDeviceRecordings(
  protocol: string,
  creds: DeviceCredentials,
  channelNumber: number,
  fromIso: string,
  toIso: string,
): Promise<RecordingSegment[]> {
  const effectiveProto = protocol === 'auto' ? 'onvif' : protocol;
  const fromMs = new Date(fromIso).getTime();
  const toMs = new Date(toIso).getTime();

  if (effectiveProto === 'isapi') {
    const trackId = channelNumber * 100 + 1;
    const body = `<?xml version="1.0" encoding="utf-8"?><CMSearchDescription><searchID>${crypto.randomUUID()}</searchID><trackList><trackID>${trackId}</trackID></trackList><timeSpanList><timeSpan><startTime>${new Date(fromIso).toISOString().replace(/\.\d{3}Z$/, 'Z')}</startTime><endTime>${new Date(toIso).toISOString().replace(/\.\d{3}Z$/, 'Z')}</endTime></timeSpan></timeSpanList><maxResults>100</maxResults><searchResultPostion>0</searchResultPostion></CMSearchDescription>`;
    const resp = await postWithDigestOrBasic(
      `http://${creds.host}:${creds.port}/ISAPI/ContentMgmt/search`,
      creds.username,
      creds.password,
      'application/xml',
      body,
    );
    if (!resp.ok) throw new DriverFailure('unreachable', 'Gagal query rekaman ISAPI');
    return parseIsapiSearchResults(await resp.text(), creds.host, creds.rtsp_port, channelNumber);
  }

  if (effectiveProto === 'dahua') {
    const base = `http://${creds.host}:${creds.port}/cgi-bin/mediaFileFind.cgi`;
    const createResp = await fetchWithDigestOrBasic(
      `${base}?action=factory.create`,
      creds.username,
      creds.password,
    );
    if (!createResp.ok) throw new DriverFailure('unreachable', 'Gagal menghubungi mediaFileFind Dahua');
    const createBody = await createResp.text();
    const objMatch = createBody.match(/result=([^\r\n]+)/);
    const objectId = objMatch ? objMatch[1].trim() : '';
    if (!objectId) throw new DriverFailure('parse', 'Response factory.create Dahua tidak valid');

    const toDahuaSpace = (iso: string) =>
      new Date(iso).toISOString().slice(0, 19).replace('T', '%20');
    const findResp = await fetchWithDigestOrBasic(
      `${base}?action=findFile&object=${encodeURIComponent(objectId)}&condition.Channel=${channelNumber}&condition.StartTime=${toDahuaSpace(fromIso)}&condition.EndTime=${toDahuaSpace(toIso)}`,
      creds.username,
      creds.password,
    );
    if (!findResp.ok) throw new DriverFailure('unreachable', 'Gagal mencari file rekaman Dahua');

    const nextResp = await fetchWithDigestOrBasic(
      `${base}?action=findNextFile&object=${encodeURIComponent(objectId)}&count=100`,
      creds.username,
      creds.password,
    );
    const body = await nextResp.text();
    await fetchWithDigestOrBasic(
      `${base}?action=close&object=${encodeURIComponent(objectId)}`,
      creds.username,
      creds.password,
    ).catch(() => {});
    await fetchWithDigestOrBasic(
      `${base}?action=destroy&object=${encodeURIComponent(objectId)}`,
      creds.username,
      creds.password,
    ).catch(() => {});

    return parseDahuaMediaFiles(body, creds.host, creds.rtsp_port, channelNumber);
  }

  if (effectiveProto === 'onvif') {
    const deviceUrl = `http://${creds.host}:${creds.port}/onvif/device_service`;
    let searchUrl = `http://${creds.host}:${creds.port}/onvif/search_service`;
    let replayUrl = `http://${creds.host}:${creds.port}/onvif/replay_service`;
    try {
      const capXml = await sendOnvifSoap(
        deviceUrl,
        creds,
        '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>All</Category></GetCapabilities>',
      );
      const searchMatch = capXml.match(/<(?:[a-zA-Z0-9_-]+:)?Search[^>]*>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?XAddr[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?XAddr>/i);
      const replayMatch = capXml.match(/<(?:[a-zA-Z0-9_-]+:)?Replay[^>]*>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?XAddr[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?XAddr>/i);
      if (searchMatch) searchUrl = searchMatch[1].trim();
      if (replayMatch) replayUrl = replayMatch[1].trim();
    } catch {
      // keep fallback endpoints
    }

    const findXml = await sendOnvifSoap(
      searchUrl,
      creds,
      `<FindRecordings xmlns="http://www.onvif.org/ver10/search/wsdl"><Scope><IncludedSources><Token>ch${channelNumber}</Token></IncludedSources></Scope><MaxMatches>100</MaxMatches><KeepAliveTime>PT60S</KeepAliveTime></FindRecordings>`,
    );
    const searchToken = extractTagValue(findXml, 'SearchToken');
    if (!searchToken) {
      throw new DriverFailure('parse', 'ONVIF SearchToken tidak ditemukan');
    }

    const resXml = await sendOnvifSoap(
      searchUrl,
      creds,
      `<GetRecordingSearchResults xmlns="http://www.onvif.org/ver10/search/wsdl"><SearchToken>${escapeXml(searchToken)}</SearchToken><MinResults>1</MinResults><MaxResults>100</MaxResults><WaitTime>PT5S</WaitTime></GetRecordingSearchResults>`,
    );

    const parsed = parseOnvifSearchResults(resXml);
    const out: RecordingSegment[] = [];
    for (const item of parsed) {
      const sMs = Math.max(fromMs, new Date(item.earliest).getTime());
      const eMs = Math.min(toMs, new Date(item.latest).getTime());
      if (eMs <= sMs) continue;

      let replayUri = `rtsp://${creds.host}:${creds.rtsp_port}/onvif/replay/${item.recordingToken}`;
      try {
        const repXml = await sendOnvifSoap(
          replayUrl,
          creds,
          `<GetReplayUri xmlns="http://www.onvif.org/ver10/replay/wsdl"><StreamSetup><Stream xmlns="http://www.onvif.org/ver10/schema">RTP-Unicast</Stream><Transport xmlns="http://www.onvif.org/ver10/schema"><Protocol>RTSP</Protocol></Transport></StreamSetup><RecordingToken>${escapeXml(item.recordingToken)}</RecordingToken></GetReplayUri>`,
        );
        replayUri = extractTagValue(repXml, 'Uri') || replayUri;
      } catch {
        // fallback replay url
      }
      const clean = sanitizeUrlNoCredentials(replayUri);
      const sep = clean.includes('?') ? '&' : '?';
      const sIso = new Date(sMs).toISOString();
      const eIso = new Date(eMs).toISOString();
      out.push({
        start_time: sIso,
        end_time: eIso,
        playback_rtsp_url: `${clean}${sep}starttime=${formatCompactUtc(sIso)}&endtime=${formatCompactUtc(eIso)}`,
        recording_token: item.recordingToken,
      });
    }
    return out.sort((a, b) => a.start_time.localeCompare(b.start_time));
  }

  throw new DriverFailure('unsupported', 'Mode RTSP generik tidak mendukung query segmen rekaman DVR/NVR');
}

export async function runWsDiscovery(): Promise<DiscoveredDevice[]> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const found = new Map<string, DiscoveredDevice>();

    const probe = `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>uuid:${crypto.randomUUID()}</w:MessageID>
    <w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body>
</e:Envelope>`;

    const finish = () => {
      try {
        socket.close();
      } catch {
        // ignore close race
      }
      resolve(Array.from(found.values()));
    };

    socket.on('error', () => finish());
    socket.on('message', (msg, rinfo) => {
      const xml = msg.toString('utf8');
      for (const dev of parseWsDiscoveryXml(xml)) {
        const key = `${dev.host || rinfo.address}:${dev.port}`;
        if (!found.has(key)) found.set(key, dev);
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        socket.send(probe, 3702, '239.255.255.250');
      } catch {
        // ignore send errors in restricted sandboxes
      }
      setTimeout(finish, 2000);
    });
  });
}

export async function tcpPortScanHosts(
  hosts: string[],
  ports: number[],
): Promise<DiscoveredDevice[]> {
  const perHost = new Map<string, Set<number>>();
  const tasks: Array<() => Promise<void>> = [];

  for (const host of hosts) {
    for (const port of ports) {
      tasks.push(
        () =>
          new Promise<void>((resolve) => {
            const s = net.createConnection({ host, port });
            const timer = setTimeout(() => {
              s.destroy();
              resolve();
            }, 300);
            s.on('connect', () => {
              clearTimeout(timer);
              const set = perHost.get(host) || new Set<number>();
              set.add(port);
              perHost.set(host, set);
              s.destroy();
              resolve();
            });
            s.on('error', () => {
              clearTimeout(timer);
              resolve();
            });
          }),
      );
    }
  }

  // Bounded concurrency of 48 sockets
  const concurrency = 48;
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
      while (index < tasks.length) {
        const nextIdx = index++;
        await tasks[nextIdx]();
      }
    }),
  );

  return Array.from(perHost.entries()).map(([host, portSet]) => {
    const open_ports = Array.from(portSet).sort((a, b) => a - b);
    const port = open_ports.find((p) => p === 80 || p === 8080 || p === 8899) ?? open_ports[0];
    const suggested_protocol = open_ports.includes(8000)
      ? 'isapi'
      : open_ports.includes(37777)
        ? 'dahua'
        : open_ports.includes(80) || open_ports.includes(8899)
          ? 'onvif'
          : 'rtsp';
    return {
      host,
      port,
      open_ports,
      suggested_protocol,
      name: null,
      brand: null,
      model: null,
      source: 'port-scan',
      xaddr: null,
    };
  });
}

export type PtzCommand =
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'zoom_in'
  | 'zoom_out'
  | 'stop';

export function buildOnvifPtzSoapBody(
  profileToken: string,
  cmd: PtzCommand,
  speed: number,
): string {
  const clamped = Math.min(1, Math.max(0.1, speed)).toFixed(2);
  const tok = escapeXml(profileToken);
  switch (cmd) {
    case 'stop':
      return `<tptz:Stop xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>`;
    case 'pan_left':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="-${clamped}" y="0"/></tptz:Velocity></tptz:ContinuousMove>`;
    case 'pan_right':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="${clamped}" y="0"/></tptz:Velocity></tptz:ContinuousMove>`;
    case 'tilt_up':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="0" y="${clamped}"/></tptz:Velocity></tptz:ContinuousMove>`;
    case 'tilt_down':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="0" y="-${clamped}"/></tptz:Velocity></tptz:ContinuousMove>`;
    case 'zoom_in':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:Zoom x="${clamped}"/></tptz:Velocity></tptz:ContinuousMove>`;
    case 'zoom_out':
      return `<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>${tok}</tptz:ProfileToken><tptz:Velocity><tt:Zoom x="-${clamped}"/></tptz:Velocity></tptz:ContinuousMove>`;
  }
}

export async function executeOnvifPtz(
  creds: DeviceCredentials,
  profileToken: string,
  cmd: PtzCommand,
  speed: number,
): Promise<void> {
  const deviceUrl = `http://${creds.host}:${creds.port}/onvif/device_service`;
  let ptzUrl = `http://${creds.host}:${creds.port}/onvif/ptz_service`;
  try {
    const capXml = await sendOnvifSoap(
      deviceUrl,
      creds,
      '<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>PTZ</Category></GetCapabilities>',
    );
    const ptzMatch = capXml.match(/<(?:[a-zA-Z0-9_-]+:)?PTZ[^>]*>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?XAddr[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?XAddr>/i);
    if (ptzMatch) ptzUrl = ptzMatch[1].trim();
  } catch {
    // keep fallback ptz_service
  }

  const soapBody = buildOnvifPtzSoapBody(profileToken, cmd, speed);
  await sendOnvifSoap(ptzUrl, creds, soapBody);
}

export interface PolledVendorEvent {
  event_type: 'video_loss' | 'motion' | 'hdd_error';
  severity: 'info' | 'warning' | 'critical';
  channel_number: number | null;
  message: string;
}

export function parseIsapiEventsXml(xml: string): PolledVendorEvent[] {
  const out: PolledVendorEvent[] = [];
  const evtRe = /<(?:[a-zA-Z0-9_-]+:)?EventNotificationAlert\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?EventNotificationAlert>/gi;
  let m: RegExpExecArray | null;
  while ((m = evtRe.exec(xml)) !== null) {
    const inner = m[1];
    const typeRaw = (extractTagValue(inner, 'eventType') || '').toLowerCase();
    const stateRaw = (extractTagValue(inner, 'eventState') || 'active').toLowerCase();
    if (stateRaw === 'inactive') continue;
    const chStr = extractTagValue(inner, 'channelID') || extractTagValue(inner, 'dynChannelID');
    const chNum = chStr ? Number.parseInt(chStr, 10) || null : null;

    if (typeRaw.includes('videoloss')) {
      out.push({
        event_type: 'video_loss',
        severity: 'critical',
        channel_number: chNum,
        message: chNum ? `Video loss terdeteksi pada Channel ${chNum}` : 'Video loss terdeteksi pada perangkat',
      });
    } else if (typeRaw.includes('disk') || typeRaw.includes('hdd')) {
      out.push({
        event_type: 'hdd_error',
        severity: 'critical',
        channel_number: null,
        message: 'Gangguan penyimpanan HDD terdeteksi pada DVR/NVR',
      });
    } else if (typeRaw.includes('vmd') || typeRaw.includes('motion')) {
      out.push({
        event_type: 'motion',
        severity: 'info',
        channel_number: chNum,
        message: chNum ? `Deteksi gerakan (motion) pada Channel ${chNum}` : 'Deteksi gerakan pada kamera',
      });
    }
  }
  return out;
}

export async function pollDeviceHealthAndEvents(
  protocol: string,
  creds: DeviceCredentials,
): Promise<{
  online: boolean;
  error: string | null;
  events: PolledVendorEvent[];
}> {
  const effectiveProto = protocol === 'auto' ? 'onvif' : protocol;
  try {
    await autoProbeDevice(effectiveProto, creds);
  } catch (err) {
    return {
      online: false,
      error: err instanceof DriverFailure ? err.message : 'Perangkat tidak merespons',
      events: [],
    };
  }

  // Optional vendor event polling (ISAPI / Dahua) when online
  const events: PolledVendorEvent[] = [];
  if (effectiveProto === 'isapi') {
    try {
      const resp = await fetchWithDigestOrBasic(
        `http://${creds.host}:${creds.port}/ISAPI/Event/notification/alertStream`,
        creds.username,
        creds.password,
      );
      if (resp.ok) {
        events.push(...parseIsapiEventsXml(await resp.text()));
      }
    } catch {
      // ignore if device doesn't expose alertStream snapshot
    }
  }
  return { online: true, error: null, events };
}

