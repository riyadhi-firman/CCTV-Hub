use crate::drivers::{
    http_auth::{build_device_http_client, get_with_auth, map_reqwest_err, sanitize_url_no_credentials},
    DetectedChannel, DeviceCredentials, DeviceDriver, DeviceSystemInfo, DriverError, PtzCommand,
    RecordingSegment,
};
use async_trait::async_trait;
use base64::Engine as _;
use chrono::{DateTime, Utc};
use quick_xml::{events::Event, Reader};
use rand::RngCore;
use reqwest::Client;
use sha1::{Digest, Sha1};
use std::collections::BTreeMap;

pub struct OnvifDriver;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedOnvifProfile {
    pub token: String,
    pub name: String,
    pub video_source_token: String,
    pub codec: String,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub fps: Option<i32>,
    pub ptz_supported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedOnvifCapabilities {
    pub media_xaddr: Option<String>,
    pub ptz_xaddr: Option<String>,
    pub search_xaddr: Option<String>,
    pub replay_xaddr: Option<String>,
}

fn build_ws_security_header(username: &str, password: &str) -> String {
    let mut nonce_raw = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut nonce_raw);
    let nonce_b64 = base64::engine::general_purpose::STANDARD.encode(nonce_raw);
    let created = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let mut hasher = Sha1::new();
    hasher.update(nonce_raw);
    hasher.update(created.as_bytes());
    hasher.update(password.as_bytes());
    let digest_b64 = base64::engine::general_purpose::STANDARD.encode(hasher.finalize());

    format!(
        r#"<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>{}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">{}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">{}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">{}</Created></UsernameToken></Security></s:Header>"#,
        escape_xml(username),
        digest_b64,
        nonce_b64,
        created
    )
}

fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn soap_envelope(username: &str, password: &str, body: &str) -> String {
    let sec = if username.is_empty() {
        String::new()
    } else {
        build_ws_security_header(username, password)
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">{sec}<s:Body>{body}</s:Body></s:Envelope>"#
    )
}

async fn send_soap(
    client: &Client,
    url: &str,
    creds: &DeviceCredentials,
    body: &str,
) -> Result<String, DriverError> {
    let xml = soap_envelope(&creds.username, &creds.password, body);
    let resp = client
        .post(url)
        .header("Content-Type", "application/soap+xml; charset=utf-8")
        .body(xml)
        .send()
        .await
        .map_err(map_reqwest_err)?;

    let status = resp.status();
    let text = resp.text().await.map_err(map_reqwest_err)?;
    if status.as_u16() == 401 || text.contains("NotAuthorized") || text.contains("FailedAuthentication") {
        return Err(DriverError::AuthenticationFailed);
    }
    if !status.is_success() {
        return Err(DriverError::ParseError(format!(
            "ONVIF endpoint returned HTTP {status}"
        )));
    }
    Ok(text)
}

fn local_name(bytes: &[u8]) -> String {
    let full = String::from_utf8_lossy(bytes);
    full.rsplit(':').next().unwrap_or(&full).to_string()
}

pub fn parse_device_information_xml(xml: &str) -> Result<DeviceSystemInfo, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag = String::new();
    let mut brand = None;
    let mut model = None;
    let mut firmware = None;
    let mut serial = None;
    let mut saw_response = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag == "GetDeviceInformationResponse" {
                    saw_response = true;
                }
                current_tag = tag;
            }
            Ok(Event::Text(e)) => {
                let txt = e
                    .unescape()
                    .map_err(|err| DriverError::ParseError(err.to_string()))?
                    .trim()
                    .to_string();
                if txt.is_empty() {
                    continue;
                }
                match current_tag.as_str() {
                    "Manufacturer" => brand = Some(txt),
                    "Model" => model = Some(txt),
                    "FirmwareVersion" => firmware = Some(txt),
                    "SerialNumber" => serial = Some(txt),
                    _ => {}
                }
            }
            Ok(Event::End(_)) => current_tag.clear(),
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }

    if !saw_response && brand.is_none() && model.is_none() {
        return Err(DriverError::ParseError(
            "Missing GetDeviceInformationResponse in ONVIF XML".to_string(),
        ));
    }

    Ok(DeviceSystemInfo {
        protocol: "onvif".to_string(),
        brand,
        model,
        serial_number: serial,
        firmware_version: firmware,
    })
}

pub fn parse_capabilities_xml(xml: &str) -> Result<ParsedOnvifCapabilities, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut section = String::new();
    let mut current_tag = String::new();
    let mut media_xaddr = None;
    let mut ptz_xaddr = None;
    let mut search_xaddr = None;
    let mut replay_xaddr = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if matches!(tag.as_str(), "Media" | "PTZ" | "Search" | "Replay") {
                    section = tag.clone();
                }
                current_tag = tag;
            }
            Ok(Event::Text(e)) => {
                if current_tag == "XAddr" {
                    let val = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if !val.is_empty() {
                        match section.as_str() {
                            "Media" => media_xaddr = Some(val),
                            "PTZ" => ptz_xaddr = Some(val),
                            "Search" => search_xaddr = Some(val),
                            "Replay" => replay_xaddr = Some(val),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = local_name(e.name().as_ref());
                if matches!(tag.as_str(), "Media" | "PTZ" | "Search" | "Replay") {
                    section.clear();
                }
                current_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }

    Ok(ParsedOnvifCapabilities {
        media_xaddr,
        ptz_xaddr,
        search_xaddr,
        replay_xaddr,
    })
}

pub fn parse_find_recordings_token(xml: &str) -> Result<String, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                current_tag = local_name(e.name().as_ref());
                if current_tag.eq_ignore_ascii_case("SearchToken") || current_tag.eq_ignore_ascii_case("Token") {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref().ends_with(b"token") {
                            let token = attr
                                .unescape_value()
                                .map_err(|err| DriverError::ParseError(err.to_string()))?
                                .trim()
                                .to_string();
                            if !token.is_empty() {
                                return Ok(token);
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if current_tag.eq_ignore_ascii_case("SearchToken") || current_tag.eq_ignore_ascii_case("Token") {
                    let token = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if !token.is_empty() {
                        return Ok(token);
                    }
                }
            }
            Ok(Event::CData(e)) => {
                if current_tag.eq_ignore_ascii_case("SearchToken") || current_tag.eq_ignore_ascii_case("Token") {
                    let token = String::from_utf8_lossy(e.as_ref()).trim().to_string();
                    if !token.is_empty() {
                        return Ok(token);
                    }
                }
            }
            Ok(Event::End(_)) => current_tag.clear(),
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }
    Err(DriverError::ParseError(
        "Missing SearchToken in ONVIF FindRecordings response".to_string(),
    ))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedOnvifRecording {
    pub recording_token: String,
    pub earliest: DateTime<Utc>,
    pub latest: DateTime<Utc>,
}

pub fn parse_recording_search_results(xml: &str) -> Result<Vec<ParsedOnvifRecording>, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag = String::new();
    let mut in_item = false;
    let mut token = String::new();
    let mut earliest: Option<DateTime<Utc>> = None;
    let mut latest: Option<DateTime<Utc>> = None;
    let mut out = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag == "RecordingInformation" {
                    in_item = true;
                    token.clear();
                    earliest = None;
                    latest = None;
                }
                current_tag = tag;
            }
            Ok(Event::Text(e)) => {
                if in_item {
                    let val = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if val.is_empty() {
                        continue;
                    }
                    match current_tag.as_str() {
                        "RecordingToken" => token = val,
                        "EarliestRecording" | "DataFrom" => {
                            if let Ok(dt) = DateTime::parse_from_rfc3339(&val) {
                                earliest = Some(dt.with_timezone(&Utc));
                            }
                        }
                        "LatestRecording" | "DataUntil" => {
                            if let Ok(dt) = DateTime::parse_from_rfc3339(&val) {
                                latest = Some(dt.with_timezone(&Utc));
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == "RecordingInformation" {
                    if let (false, Some(s), Some(e_dt)) = (token.is_empty(), earliest, latest) {
                        if e_dt > s {
                            out.push(ParsedOnvifRecording {
                                recording_token: token.clone(),
                                earliest: s,
                                latest: e_dt,
                            });
                        }
                    }
                    in_item = false;
                }
                current_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }

    Ok(out)
}

pub fn parse_profiles_xml(xml: &str) -> Result<Vec<ParsedOnvifProfile>, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut profiles = Vec::new();
    let mut active: Option<ParsedOnvifProfile> = None;
    let mut in_video_source = false;
    let mut in_video_encoder = false;
    let mut in_ptz = false;
    let mut current_tag = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag == "Profiles" {
                    let token = e
                        .attributes()
                        .flatten()
                        .find(|a| local_name(a.key.as_ref()) == "token")
                        .and_then(|a| a.unescape_value().ok())
                        .map(|v| v.to_string())
                        .unwrap_or_default();
                    active = Some(ParsedOnvifProfile {
                        token,
                        name: String::new(),
                        video_source_token: String::new(),
                        codec: "H264".to_string(),
                        width: None,
                        height: None,
                        fps: None,
                        ptz_supported: false,
                    });
                } else if active.is_some() {
                    match tag.as_str() {
                        "VideoSourceConfiguration" => in_video_source = true,
                        "VideoEncoderConfiguration" => in_video_encoder = true,
                        "PTZConfiguration" => {
                            in_ptz = true;
                            if let Some(p) = active.as_mut() {
                                p.ptz_supported = true;
                            }
                        }
                        _ => {}
                    }
                }
                current_tag = tag;
            }
            Ok(Event::Text(e)) => {
                if let Some(p) = active.as_mut() {
                    let val = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if val.is_empty() {
                        continue;
                    }
                    if current_tag == "Name" && !in_video_source && !in_video_encoder && !in_ptz && p.name.is_empty() {
                        p.name = val;
                    } else if in_video_source && current_tag == "SourceToken" {
                        p.video_source_token = val;
                    } else if in_video_encoder {
                        match current_tag.as_str() {
                            "Encoding" => p.codec = val.to_uppercase(),
                            "Width" => p.width = val.parse().ok(),
                            "Height" => p.height = val.parse().ok(),
                            "FrameRateLimit" => p.fps = val.parse().ok(),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = local_name(e.name().as_ref());
                match tag.as_str() {
                    "VideoSourceConfiguration" => in_video_source = false,
                    "VideoEncoderConfiguration" => in_video_encoder = false,
                    "PTZConfiguration" => in_ptz = false,
                    "Profiles" => {
                        if let Some(mut p) = active.take() {
                            if p.name.is_empty() {
                                p.name = p.token.clone();
                            }
                            if p.video_source_token.is_empty() {
                                p.video_source_token = p.token.clone();
                            }
                            profiles.push(p);
                        }
                    }
                    _ => {}
                }
                current_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }

    Ok(profiles)
}

pub fn parse_uri_xml(xml: &str) -> Result<String, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => current_tag = local_name(e.name().as_ref()),
            Ok(Event::Text(e)) => {
                if current_tag == "Uri" {
                    let uri = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if !uri.is_empty() {
                        return Ok(uri);
                    }
                }
            }
            Ok(Event::End(_)) => current_tag.clear(),
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("XML parse error: {err}"))),
            _ => {}
        }
    }
    Err(DriverError::ParseError("Missing Uri in ONVIF response".to_string()))
}

#[async_trait]
impl DeviceDriver for OnvifDriver {
    fn protocol_name(&self) -> &'static str {
        "onvif"
    }

    async fn probe_info(&self, creds: &DeviceCredentials) -> Result<DeviceSystemInfo, DriverError> {
        let client = build_device_http_client()?;
        let url = format!("http://{}:{}/onvif/device_service", creds.host, creds.port);
        let xml = send_soap(
            &client,
            &url,
            creds,
            r#"<GetDeviceInformation xmlns="http://www.onvif.org/ver10/device/wsdl"/>"#,
        )
        .await?;
        parse_device_information_xml(&xml)
    }

    async fn detect_channels(&self, creds: &DeviceCredentials) -> Result<Vec<DetectedChannel>, DriverError> {
        let client = build_device_http_client()?;
        let device_url = format!("http://{}:{}/onvif/device_service", creds.host, creds.port);
        let cap_xml = send_soap(
            &client,
            &device_url,
            creds,
            r#"<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>All</Category></GetCapabilities>"#,
        )
        .await
        .unwrap_or_default();

        let media_url = parse_capabilities_xml(&cap_xml)
            .ok()
            .and_then(|c| c.media_xaddr)
            .unwrap_or_else(|| format!("http://{}:{}/onvif/media_service", creds.host, creds.port));

        let profiles_xml = send_soap(
            &client,
            &media_url,
            creds,
            r#"<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>"#,
        )
        .await?;

        let profiles = parse_profiles_xml(&profiles_xml)?;
        if profiles.is_empty() {
            return Ok(Vec::new());
        }

        // Group profiles by video_source_token so main (highest pixels) & sub (lowest pixels) pair cleanly
        let mut grouped: BTreeMap<String, Vec<ParsedOnvifProfile>> = BTreeMap::new();
        for p in profiles {
            grouped
                .entry(p.video_source_token.clone())
                .or_default()
                .push(p);
        }

        let mut channels = Vec::new();
        for (idx, (_source_token, mut list)) in grouped.into_iter().enumerate() {
            list.sort_by_key(|p| {
                let pixels = p.width.unwrap_or(0) * p.height.unwrap_or(0);
                std::cmp::Reverse(pixels)
            });

            let main_p = &list[0];
            let sub_p = list.last().unwrap_or(main_p);

            let main_uri = fetch_stream_uri(&client, &media_url, creds, &main_p.token)
                .await
                .unwrap_or_else(|_| {
                    format!("rtsp://{}:{}/onvif/{}", creds.host, creds.rtsp_port, main_p.token)
                });
            let sub_uri = if sub_p.token != main_p.token {
                fetch_stream_uri(&client, &media_url, creds, &sub_p.token)
                    .await
                    .unwrap_or_else(|_| main_uri.clone())
            } else {
                main_uri.clone()
            };

            let resolution = match (main_p.width, main_p.height) {
                (Some(w), Some(h)) => Some(format!("{w}x{h}")),
                _ => None,
            };

            channels.push(DetectedChannel {
                channel_number: (idx + 1) as i32,
                external_token: Some(main_p.token.clone()),
                name: main_p.name.clone(),
                codec: main_p.codec.clone(),
                resolution,
                fps: main_p.fps,
                main_stream_url: sanitize_url_no_credentials(&main_uri),
                sub_stream_url: sanitize_url_no_credentials(&sub_uri),
                ptz_supported: list.iter().any(|p| p.ptz_supported),
            });
        }

        Ok(channels)
    }

    async fn fetch_snapshot(
        &self,
        creds: &DeviceCredentials,
        channel_number: i32,
    ) -> Result<Vec<u8>, DriverError> {
        let client = build_device_http_client()?;
        let device_url = format!("http://{}:{}/onvif/device_service", creds.host, creds.port);
        let cap_xml = send_soap(
            &client,
            &device_url,
            creds,
            r#"<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>Media</Category></GetCapabilities>"#,
        )
        .await
        .unwrap_or_default();

        let media_url = parse_capabilities_xml(&cap_xml)
            .ok()
            .and_then(|c| c.media_xaddr)
            .unwrap_or_else(|| format!("http://{}:{}/onvif/media_service", creds.host, creds.port));

        let profiles_xml = send_soap(
            &client,
            &media_url,
            creds,
            r#"<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>"#,
        )
        .await?;
        let profiles = parse_profiles_xml(&profiles_xml)?;

        let mut grouped: BTreeMap<String, Vec<ParsedOnvifProfile>> = BTreeMap::new();
        for p in profiles {
            grouped
                .entry(p.video_source_token.clone())
                .or_default()
                .push(p);
        }

        let target_profile = grouped
            .values()
            .nth(channel_number.saturating_sub(1) as usize)
            .and_then(|list| list.first())
            .ok_or_else(|| DriverError::Unsupported("Channel snapshot tidak ditemukan".to_string()))?;

        let snap_body = format!(
            r#"<GetSnapshotUri xmlns="http://www.onvif.org/ver10/media/wsdl"><ProfileToken>{}</ProfileToken></GetSnapshotUri>"#,
            escape_xml(&target_profile.token)
        );
        let snap_xml = send_soap(&client, &media_url, creds, &snap_body).await?;
        let snap_uri = parse_uri_xml(&snap_xml)?;

        let resp = get_with_auth(&client, &snap_uri, &creds.username, &creds.password).await?;
        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let bytes = resp.bytes().await.map_err(map_reqwest_err)?;
        Ok(bytes.to_vec())
    }

    async fn query_recordings(
        &self,
        creds: &DeviceCredentials,
        channel_number: i32,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<RecordingSegment>, DriverError> {
        let client = build_device_http_client()?;
        let device_url = format!("http://{}:{}/onvif/device_service", creds.host, creds.port);
        let cap_xml = send_soap(
            &client,
            &device_url,
            creds,
            r#"<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>All</Category></GetCapabilities>"#,
        )
        .await
        .unwrap_or_default();

        let caps = parse_capabilities_xml(&cap_xml).ok();
        let search_url = caps
            .as_ref()
            .and_then(|c| c.search_xaddr.clone())
            .unwrap_or_else(|| format!("http://{}:{}/onvif/search_service", creds.host, creds.port));
        let replay_url = caps
            .and_then(|c| c.replay_xaddr)
            .unwrap_or_else(|| format!("http://{}:{}/onvif/replay_service", creds.host, creds.port));

        let find_body = format!(
            r#"<FindRecordings xmlns="http://www.onvif.org/ver10/search/wsdl"><Scope><IncludedSources><Token>ch{channel_number}</Token></IncludedSources></Scope><MaxMatches>100</MaxMatches><KeepAliveTime>PT60S</KeepAliveTime></FindRecordings>"#
        );
        let find_xml = send_soap(&client, &search_url, creds, &find_body).await?;
        let search_token = parse_find_recordings_token(&find_xml)?;

        let results_body = format!(
            r#"<GetRecordingSearchResults xmlns="http://www.onvif.org/ver10/search/wsdl"><SearchToken>{}</SearchToken><MinResults>1</MinResults><MaxResults>100</MaxResults><WaitTime>PT5S</WaitTime></GetRecordingSearchResults>"#,
            escape_xml(&search_token)
        );
        let results_xml = send_soap(&client, &search_url, creds, &results_body).await?;
        let recordings = parse_recording_search_results(&results_xml)?;

        let mut segments = Vec::new();
        for rec in recordings {
            // Keep recordings intersecting requested [from, to]
            if rec.latest <= from || rec.earliest >= to {
                continue;
            }
            let clamped_start = if rec.earliest < from { from } else { rec.earliest };
            let clamped_end = if rec.latest > to { to } else { rec.latest };

            let replay_body = format!(
                r#"<GetReplayUri xmlns="http://www.onvif.org/ver10/replay/wsdl"><StreamSetup><Stream xmlns="http://www.onvif.org/ver10/schema">RTP-Unicast</Stream><Transport xmlns="http://www.onvif.org/ver10/schema"><Protocol>RTSP</Protocol></Transport></StreamSetup><RecordingToken>{}</RecordingToken></GetReplayUri>"#,
                escape_xml(&rec.recording_token)
            );
            let replay_uri = match send_soap(&client, &replay_url, creds, &replay_body).await {
                Ok(xml) => parse_uri_xml(&xml).unwrap_or_else(|_| {
                    format!(
                        "rtsp://{}:{}/onvif/replay/{}",
                        creds.host, creds.rtsp_port, rec.recording_token
                    )
                }),
                Err(_) => format!(
                    "rtsp://{}:{}/onvif/replay/{}",
                    creds.host, creds.rtsp_port, rec.recording_token
                ),
            };

            let clean = sanitize_url_no_credentials(&replay_uri);
            let sep = if clean.contains('?') { '&' } else { '?' };
            let playback_rtsp_url = format!(
                "{clean}{sep}starttime={}&endtime={}",
                clamped_start.format("%Y%m%dT%H%M%SZ"),
                clamped_end.format("%Y%m%dT%H%M%SZ")
            );

            segments.push(RecordingSegment {
                start_time: clamped_start,
                end_time: clamped_end,
                playback_rtsp_url,
                recording_token: Some(rec.recording_token),
            });
        }

        segments.sort_by_key(|s| s.start_time);
        Ok(segments)
    }

    async fn ptz_control(
        &self,
        creds: &DeviceCredentials,
        channel_token: &str,
        cmd: PtzCommand,
        speed: f32,
    ) -> Result<(), DriverError> {
        let client = build_device_http_client()?;
        let device_url = format!("http://{}:{}/onvif/device_service", creds.host, creds.port);
        let cap_xml = send_soap(
            &client,
            &device_url,
            creds,
            r#"<GetCapabilities xmlns="http://www.onvif.org/ver10/device/wsdl"><Category>PTZ</Category></GetCapabilities>"#,
        )
        .await
        .unwrap_or_default();

        let ptz_url = parse_capabilities_xml(&cap_xml)
            .ok()
            .and_then(|c| c.ptz_xaddr)
            .unwrap_or_else(|| format!("http://{}:{}/onvif/ptz_service", creds.host, creds.port));

        let body = build_ptz_soap_body(channel_token, cmd, speed);
        let _ = send_soap(&client, &ptz_url, creds, &body).await?;
        Ok(())
    }
}

pub fn build_ptz_soap_body(profile_token: &str, cmd: PtzCommand, speed: f32) -> String {
    let clamped = speed.clamp(0.1, 1.0);
    let tok = escape_xml(profile_token);
    match cmd {
        PtzCommand::Stop => format!(
            r#"<tptz:Stop xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>"#
        ),
        PtzCommand::PanLeft => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="-{clamped:.2}" y="0"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
        PtzCommand::PanRight => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="{clamped:.2}" y="0"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
        PtzCommand::TiltUp => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="0" y="{clamped:.2}"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
        PtzCommand::TiltDown => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:PanTilt x="0" y="-{clamped:.2}"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
        PtzCommand::ZoomIn => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:Zoom x="{clamped:.2}"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
        PtzCommand::ZoomOut => format!(
            r#"<tptz:ContinuousMove xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><tptz:ProfileToken>{tok}</tptz:ProfileToken><tptz:Velocity><tt:Zoom x="-{clamped:.2}"/></tptz:Velocity></tptz:ContinuousMove>"#
        ),
    }
}

async fn fetch_stream_uri(
    client: &Client,
    media_url: &str,
    creds: &DeviceCredentials,
    profile_token: &str,
) -> Result<String, DriverError> {
    let body = format!(
        r#"<GetStreamUri xmlns="http://www.onvif.org/ver10/media/wsdl"><StreamSetup><Stream xmlns="http://www.onvif.org/ver10/schema">RTP-Unicast</Stream><Transport xmlns="http://www.onvif.org/ver10/schema"><Protocol>RTSP</Protocol></Transport></StreamSetup><ProfileToken>{}</ProfileToken></GetStreamUri>"#,
        escape_xml(profile_token)
    );
    let xml = send_soap(client, media_url, creds, &body).await?;
    parse_uri_xml(&xml)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_device_information_fixture() {
        let fixture = r#"<?xml version="1.0" encoding="UTF-8"?>
        <SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
          <SOAP-ENV:Body>
            <tds:GetDeviceInformationResponse>
              <tds:Manufacturer>Hikvision</tds:Manufacturer>
              <tds:Model>DS-7616NI-K2</tds:Model>
              <tds:FirmwareVersion>V4.30.085</tds:FirmwareVersion>
              <tds:SerialNumber>DS7616NIK220240101AA</tds:SerialNumber>
            </tds:GetDeviceInformationResponse>
          </SOAP-ENV:Body>
        </SOAP-ENV:Envelope>"#;

        let info = parse_device_information_xml(fixture).expect("should parse");
        assert_eq!(info.brand.as_deref(), Some("Hikvision"));
        assert_eq!(info.model.as_deref(), Some("DS-7616NI-K2"));
        assert_eq!(info.firmware_version.as_deref(), Some("V4.30.085"));
        assert_eq!(info.serial_number.as_deref(), Some("DS7616NIK220240101AA"));
    }

    #[test]
    fn parses_profiles_and_capabilities_fixtures() {
        let cap_fixture = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
          <s:Body><tds:GetCapabilitiesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
            <tds:Capabilities>
              <tt:Media><tt:XAddr>http://192.168.1.64:80/onvif/media_service</tt:XAddr></tt:Media>
              <tt:PTZ><tt:XAddr>http://192.168.1.64:80/onvif/ptz_service</tt:XAddr></tt:PTZ>
            </tds:Capabilities>
          </tds:GetCapabilitiesResponse></s:Body>
        </s:Envelope>"#;
        let caps = parse_capabilities_xml(cap_fixture).expect("caps");
        assert_eq!(
            caps.media_xaddr.as_deref(),
            Some("http://192.168.1.64:80/onvif/media_service")
        );
        assert_eq!(
            caps.ptz_xaddr.as_deref(),
            Some("http://192.168.1.64:80/onvif/ptz_service")
        );

        let profiles_fixture = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
          <s:Body><trt:GetProfilesResponse>
            <trt:Profiles token="Profile_101">
              <tt:Name>Gerbang Utama</tt:Name>
              <tt:VideoSourceConfiguration token="VSC_1"><tt:SourceToken>VideoSource_1</tt:SourceToken></tt:VideoSourceConfiguration>
              <tt:VideoEncoderConfiguration token="VEC_1">
                <tt:Encoding>H265</tt:Encoding>
                <tt:Resolution><tt:Width>2560</tt:Width><tt:Height>1440</tt:Height></tt:Resolution>
                <tt:RateControl><tt:FrameRateLimit>25</tt:FrameRateLimit></tt:RateControl>
              </tt:VideoEncoderConfiguration>
              <tt:PTZConfiguration token="PTZ_1"/>
            </trt:Profiles>
            <trt:Profiles token="Profile_102">
              <tt:Name>Gerbang Utama Sub</tt:Name>
              <tt:VideoSourceConfiguration token="VSC_1"><tt:SourceToken>VideoSource_1</tt:SourceToken></tt:VideoSourceConfiguration>
              <tt:VideoEncoderConfiguration token="VEC_2">
                <tt:Encoding>H264</tt:Encoding>
                <tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution>
                <tt:RateControl><tt:FrameRateLimit>15</tt:FrameRateLimit></tt:RateControl>
              </tt:VideoEncoderConfiguration>
            </trt:Profiles>
          </trt:GetProfilesResponse></s:Body>
        </s:Envelope>"#;

        let profiles = parse_profiles_xml(profiles_fixture).expect("profiles");
        assert_eq!(profiles.len(), 2);
        assert_eq!(profiles[0].codec, "H265");
        assert_eq!(profiles[0].width, Some(2560));
        assert_eq!(profiles[0].fps, Some(25));
        assert!(profiles[0].ptz_supported);
        assert_eq!(profiles[1].width, Some(640));
        assert!(!profiles[1].ptz_supported);
    }

    #[test]
    fn parses_profile_g_search_results() {
        let find_xml = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
          <s:Body><tse:FindRecordingsResponse xmlns:tse="http://www.onvif.org/ver10/search/wsdl">
            <tse:SearchToken>SearchToken_42</tse:SearchToken>
          </tse:FindRecordingsResponse></s:Body></s:Envelope>"#;
        assert_eq!(
            parse_find_recordings_token(find_xml).expect("token"),
            "SearchToken_42"
        );

        let cdata_xml = r#"<FindRecordingsResponse><SearchToken><![CDATA[SearchToken_43]]></SearchToken></FindRecordingsResponse>"#;
        assert_eq!(
            parse_find_recordings_token(cdata_xml).expect("CDATA token"),
            "SearchToken_43"
        );

        let res_xml = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tse="http://www.onvif.org/ver10/search/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
          <s:Body><tse:GetRecordingSearchResultsResponse>
            <tse:ResultList><tse:RecordingInformation>
              <tt:RecordingToken>REC_CH1_A</tt:RecordingToken>
              <tt:EarliestRecording>2026-12-12T08:00:00Z</tt:EarliestRecording>
              <tt:LatestRecording>2026-12-12T09:15:00Z</tt:LatestRecording>
            </tse:RecordingInformation></tse:ResultList>
          </tse:GetRecordingSearchResultsResponse></s:Body></s:Envelope>"#;
        let items = parse_recording_search_results(res_xml).expect("results");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].recording_token, "REC_CH1_A");
    }

    #[test]
    fn builds_onvif_ptz_soap_commands() {
        let pan = build_ptz_soap_body("Profile_1", PtzCommand::PanLeft, 0.7);
        assert!(pan.contains("ContinuousMove"));
        assert!(pan.contains("x=\"-0.70\""));

        let zoom = build_ptz_soap_body("Profile_1", PtzCommand::ZoomIn, 0.5);
        assert!(zoom.contains("tt:Zoom x=\"0.50\""));

        let stop = build_ptz_soap_body("Profile_1", PtzCommand::Stop, 0.5);
        assert!(stop.contains("tptz:Stop"));
    }
}
