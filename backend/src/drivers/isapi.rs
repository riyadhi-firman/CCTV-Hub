use crate::drivers::{
    http_auth::{
        build_device_http_client, get_with_auth, map_reqwest_err, post_with_auth,
        sanitize_url_no_credentials,
    },
    DetectedChannel, DeviceCredentials, DeviceDriver, DeviceSystemInfo, DriverError,
    RecordingSegment,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use quick_xml::{events::Event, Reader};
use std::collections::BTreeMap;

pub struct HikvisionIsapiDriver;

#[derive(Debug, Clone)]
struct IsapiStreamRaw {
    id: i32,
    name: String,
    codec: String,
    width: Option<i32>,
    height: Option<i32>,
    fps: Option<i32>,
}

fn local_name(bytes: &[u8]) -> String {
    let full = String::from_utf8_lossy(bytes);
    full.rsplit(':').next().unwrap_or(&full).to_string()
}

pub fn parse_isapi_device_info(xml: &str) -> Result<DeviceSystemInfo, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut tag = String::new();
    let mut model = None;
    let mut serial = None;
    let mut firmware = None;
    let mut saw_root = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let t = local_name(e.name().as_ref());
                if t == "DeviceInfo" {
                    saw_root = true;
                }
                tag = t;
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
                match tag.as_str() {
                    "model" => model = Some(txt),
                    "serialNumber" => serial = Some(txt),
                    "firmwareVersion" => firmware = Some(txt),
                    _ => {}
                }
            }
            Ok(Event::End(_)) => tag.clear(),
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("ISAPI XML error: {err}"))),
            _ => {}
        }
    }

    if !saw_root && model.is_none() && serial.is_none() {
        return Err(DriverError::ParseError("Invalid ISAPI DeviceInfo XML".to_string()));
    }

    Ok(DeviceSystemInfo {
        protocol: "isapi".to_string(),
        brand: Some("Hikvision".to_string()),
        model,
        serial_number: serial,
        firmware_version: firmware,
    })
}

pub fn parse_isapi_channels(
    xml: &str,
    host: &str,
    rtsp_port: u16,
) -> Result<Vec<DetectedChannel>, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut tag = String::new();
    let mut current: Option<IsapiStreamRaw> = None;
    let mut streams = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let t = local_name(e.name().as_ref());
                if t == "StreamingChannel" {
                    current = Some(IsapiStreamRaw {
                        id: 0,
                        name: String::new(),
                        codec: "H264".to_string(),
                        width: None,
                        height: None,
                        fps: None,
                    });
                }
                tag = t;
            }
            Ok(Event::Text(e)) => {
                if let Some(ch) = current.as_mut() {
                    let val = e
                        .unescape()
                        .map_err(|err| DriverError::ParseError(err.to_string()))?
                        .trim()
                        .to_string();
                    if val.is_empty() {
                        continue;
                    }
                    match tag.as_str() {
                        "id" => ch.id = val.parse().unwrap_or(0),
                        "channelName" => ch.name = val,
                        "videoCodecType" => ch.codec = val.to_uppercase(),
                        "videoResolutionWidth" => ch.width = val.parse().ok(),
                        "videoResolutionHeight" => ch.height = val.parse().ok(),
                        "maxFrameRate" => {
                            if let Ok(raw_fps) = val.parse::<i32>() {
                                // Hikvision ISAPI reports maxFrameRate in centi-fps (e.g. 2500 -> 25)
                                ch.fps = Some(if raw_fps > 120 { raw_fps / 100 } else { raw_fps });
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == "StreamingChannel" {
                    if let Some(ch) = current.take() {
                        if ch.id > 0 {
                            streams.push(ch);
                        }
                    }
                }
                tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("ISAPI XML error: {err}"))),
            _ => {}
        }
    }

    // Group ISAPI stream IDs: 101/102 -> channel 1, 201/202 -> channel 2
    let mut grouped: BTreeMap<i32, Vec<IsapiStreamRaw>> = BTreeMap::new();
    for st in streams {
        let ch_num = if st.id >= 100 { st.id / 100 } else { st.id };
        grouped.entry(ch_num).or_default().push(st);
    }

    let mut out = Vec::new();
    for (ch_num, mut list) in grouped {
        list.sort_by_key(|s| s.id);
        let main = &list[0];
        let sub = list.get(1).unwrap_or(main);
        let resolution = match (main.width, main.height) {
            (Some(w), Some(h)) => Some(format!("{w}x{h}")),
            _ => None,
        };
        let display_name = if main.name.is_empty() {
            format!("Kamera {ch_num:02}")
        } else {
            main.name.clone()
        };

        out.push(DetectedChannel {
            channel_number: ch_num,
            external_token: Some(main.id.to_string()),
            name: display_name,
            codec: main.codec.clone(),
            resolution,
            fps: main.fps,
            main_stream_url: format!("rtsp://{host}:{rtsp_port}/Streaming/Channels/{}", main.id),
            sub_stream_url: format!("rtsp://{host}:{rtsp_port}/Streaming/Channels/{}", sub.id),
            ptz_supported: false,
        });
    }

    Ok(out)
}

pub fn parse_isapi_search_results(
    xml: &str,
    host: &str,
    rtsp_port: u16,
    channel_number: i32,
) -> Result<Vec<RecordingSegment>, DriverError> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut tag = String::new();
    let mut in_item = false;
    let mut start_dt: Option<DateTime<Utc>> = None;
    let mut end_dt: Option<DateTime<Utc>> = None;
    let mut playback_uri = String::new();
    let mut segments = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let t = local_name(e.name().as_ref());
                if t == "searchMatchItem" {
                    in_item = true;
                    start_dt = None;
                    end_dt = None;
                    playback_uri.clear();
                }
                tag = t;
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
                    match tag.as_str() {
                        "startTime" => {
                            if let Ok(dt) = DateTime::parse_from_rfc3339(&val) {
                                start_dt = Some(dt.with_timezone(&Utc));
                            }
                        }
                        "endTime" => {
                            if let Ok(dt) = DateTime::parse_from_rfc3339(&val) {
                                end_dt = Some(dt.with_timezone(&Utc));
                            }
                        }
                        "playbackURI" => playback_uri = val,
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == "searchMatchItem" {
                    if let (Some(s), Some(e_dt)) = (start_dt, end_dt) {
                        if e_dt > s {
                            let track_id = channel_number * 100 + 1;
                            let raw_url = if playback_uri.is_empty() {
                                format!(
                                    "rtsp://{host}:{rtsp_port}/Streaming/tracks/{track_id}?starttime={}&endtime={}",
                                    s.format("%Y%m%dT%H%M%SZ"),
                                    e_dt.format("%Y%m%dT%H%M%SZ")
                                )
                            } else {
                                sanitize_url_no_credentials(&playback_uri)
                            };
                            segments.push(RecordingSegment {
                                start_time: s,
                                end_time: e_dt,
                                playback_rtsp_url: raw_url,
                                recording_token: Some(format!("isapi_{track_id}_{}", s.timestamp())),
                            });
                        }
                    }
                    in_item = false;
                }
                tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(DriverError::ParseError(format!("ISAPI search XML error: {err}"))),
            _ => {}
        }
    }

    segments.sort_by_key(|s| s.start_time);
    Ok(segments)
}

#[async_trait]
impl DeviceDriver for HikvisionIsapiDriver {
    fn protocol_name(&self) -> &'static str {
        "isapi"
    }

    async fn probe_info(&self, creds: &DeviceCredentials) -> Result<DeviceSystemInfo, DriverError> {
        let client = build_device_http_client()?;
        let url = format!("http://{}:{}/ISAPI/System/deviceInfo", creds.host, creds.port);
        let resp = get_with_auth(&client, &url, &creds.username, &creds.password).await?;
        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let body = resp.text().await.map_err(map_reqwest_err)?;
        parse_isapi_device_info(&body)
    }

    async fn detect_channels(
        &self,
        creds: &DeviceCredentials,
    ) -> Result<Vec<DetectedChannel>, DriverError> {
        let client = build_device_http_client()?;
        let url = format!(
            "http://{}:{}/ISAPI/Streaming/channels",
            creds.host, creds.port
        );
        let resp = get_with_auth(&client, &url, &creds.username, &creds.password).await?;
        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let body = resp.text().await.map_err(map_reqwest_err)?;
        parse_isapi_channels(&body, &creds.host, creds.rtsp_port)
    }

    async fn fetch_snapshot(
        &self,
        creds: &DeviceCredentials,
        channel_number: i32,
    ) -> Result<Vec<u8>, DriverError> {
        let client = build_device_http_client()?;
        let stream_id = channel_number * 100 + 1;
        let url = format!(
            "http://{}:{}/ISAPI/Streaming/channels/{stream_id}/picture",
            creds.host, creds.port
        );
        let resp = get_with_auth(&client, &url, &creds.username, &creds.password).await?;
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
        let track_id = channel_number * 100 + 1;
        let url = format!(
            "http://{}:{}/ISAPI/ContentMgmt/search",
            creds.host, creds.port
        );
        let search_id = uuid::Uuid::new_v4();
        let body = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><CMSearchDescription><searchID>{search_id}</searchID><trackList><trackID>{track_id}</trackID></trackList><timeSpanList><timeSpan><startTime>{}</startTime><endTime>{}</endTime></timeSpan></timeSpanList><maxResults>100</maxResults><searchResultPostion>0</searchResultPostion></CMSearchDescription>"#,
            from.format("%Y-%m-%dT%H:%M:%SZ"),
            to.format("%Y-%m-%dT%H:%M:%SZ")
        );

        let resp = post_with_auth(
            &client,
            &url,
            &creds.username,
            &creds.password,
            "application/xml",
            &body,
        )
        .await?;

        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let xml = resp.text().await.map_err(map_reqwest_err)?;
        parse_isapi_search_results(&xml, &creds.host, creds.rtsp_port, channel_number)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_isapi_device_info_and_channels() {
        let info_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <DeviceInfo xmlns="http://www.hikvision.com/ver20/XMLSchema">
          <deviceName>NVR Gudang</deviceName>
          <model>DS-7608NI-Q2/8P</model>
          <serialNumber>DS7608NIQ220240505CC</serialNumber>
          <firmwareVersion>V4.71.005</firmwareVersion>
        </DeviceInfo>"#;
        let info = parse_isapi_device_info(info_xml).expect("isapi info");
        assert_eq!(info.brand.as_deref(), Some("Hikvision"));
        assert_eq!(info.model.as_deref(), Some("DS-7608NI-Q2/8P"));

        let ch_xml = r#"<StreamingChannelList>
          <StreamingChannel>
            <id>101</id>
            <channelName>Parkir Depan</channelName>
            <Video>
              <videoCodecType>H.265</videoCodecType>
              <videoResolutionWidth>1920</videoResolutionWidth>
              <videoResolutionHeight>1080</videoResolutionHeight>
              <maxFrameRate>2500</maxFrameRate>
            </Video>
          </StreamingChannel>
          <StreamingChannel>
            <id>102</id>
            <channelName>Parkir Depan</channelName>
            <Video>
              <videoCodecType>H.264</videoCodecType>
              <videoResolutionWidth>640</videoResolutionWidth>
              <videoResolutionHeight>480</videoResolutionHeight>
              <maxFrameRate>1500</maxFrameRate>
            </Video>
          </StreamingChannel>
        </StreamingChannelList>"#;
        let channels = parse_isapi_channels(ch_xml, "192.168.1.64", 554).expect("channels");
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].channel_number, 1);
        assert_eq!(channels[0].name, "Parkir Depan");
        assert_eq!(channels[0].fps, Some(25));
        assert_eq!(
            channels[0].main_stream_url,
            "rtsp://192.168.1.64:554/Streaming/Channels/101"
        );
        assert_eq!(
            channels[0].sub_stream_url,
            "rtsp://192.168.1.64:554/Streaming/Channels/102"
        );
    }

    #[test]
    fn parses_isapi_content_mgmt_search_results() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <CMSearchResult xmlns="http://www.hikvision.com/ver20/XMLSchema">
          <responseStatusStrg>OK</responseStatusStrg>
          <numOfMatches>1</numOfMatches>
          <matchList>
            <searchMatchItem>
              <trackID>101</trackID>
              <timeSpan>
                <startTime>2026-12-12T01:00:00Z</startTime>
                <endTime>2026-12-12T01:45:00Z</endTime>
              </timeSpan>
              <mediaSegmentDescriptor>
                <playbackURI>rtsp://admin:pass@192.168.1.64:554/Streaming/tracks/101?starttime=20261212T010000Z&amp;endtime=20261212T014500Z</playbackURI>
              </mediaSegmentDescriptor>
            </searchMatchItem>
          </matchList>
        </CMSearchResult>"#;
        let segs = parse_isapi_search_results(xml, "192.168.1.64", 554, 1).expect("isapi search");
        assert_eq!(segs.len(), 1);
        assert_eq!(
            segs[0].playback_rtsp_url,
            "rtsp://192.168.1.64:554/Streaming/tracks/101?starttime=20261212T010000Z&endtime=20261212T014500Z"
        );
    }
}
