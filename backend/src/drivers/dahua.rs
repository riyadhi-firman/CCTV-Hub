use crate::drivers::{
    http_auth::{build_device_http_client, get_with_auth, map_reqwest_err},
    DetectedChannel, DeviceCredentials, DeviceDriver, DeviceSystemInfo, DriverError,
    RecordingSegment,
};
use async_trait::async_trait;
use chrono::{DateTime, NaiveDateTime, Utc};
use std::collections::BTreeMap;

pub struct DahuaDriver;

pub fn parse_dahua_system_info(body: &str) -> Result<DeviceSystemInfo, DriverError> {
    let mut model = None;
    let mut serial = None;
    let mut firmware = None;

    for line in body.lines() {
        let trimmed = line.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim();
            if val.is_empty() {
                continue;
            }
            match k.trim() {
                "deviceType" | "hardwareVersion" => {
                    if model.is_none() {
                        model = Some(val.to_string());
                    }
                }
                "serialNumber" => serial = Some(val.to_string()),
                "version" | "softwareVersion" => firmware = Some(val.to_string()),
                _ => {}
            }
        }
    }

    if model.is_none() && serial.is_none() && firmware.is_none() {
        return Err(DriverError::ParseError(
            "Invalid Dahua magicBox response".to_string(),
        ));
    }

    Ok(DeviceSystemInfo {
        protocol: "dahua".to_string(),
        brand: Some("Dahua".to_string()),
        model,
        serial_number: serial,
        firmware_version: firmware,
    })
}

pub fn parse_dahua_channels(
    body: &str,
    host: &str,
    rtsp_port: u16,
) -> Result<Vec<DetectedChannel>, DriverError> {
    let mut names: BTreeMap<i32, String> = BTreeMap::new();
    for line in body.lines() {
        let trimmed = line.trim();
        // Format: table.ChannelTitle[0].Name=Kamera Depan
        if let Some(rest) = trimmed.strip_prefix("table.ChannelTitle[") {
            if let Some((idx_str, suffix)) = rest.split_once("].Name=") {
                if let Ok(zero_idx) = idx_str.parse::<i32>() {
                    let ch_num = zero_idx + 1;
                    let name = suffix.trim();
                    names.insert(
                        ch_num,
                        if name.is_empty() {
                            format!("Channel {ch_num:02}")
                        } else {
                            name.to_string()
                        },
                    );
                }
            }
        }
    }

    let out = names
        .into_iter()
        .map(|(ch_num, name)| DetectedChannel {
            channel_number: ch_num,
            external_token: Some(format!("dahua_ch_{ch_num}")),
            name,
            codec: "H264".to_string(),
            resolution: None,
            fps: None,
            main_stream_url: format!(
                "rtsp://{host}:{rtsp_port}/cam/realmonitor?channel={ch_num}&subtype=0"
            ),
            sub_stream_url: format!(
                "rtsp://{host}:{rtsp_port}/cam/realmonitor?channel={ch_num}&subtype=1"
            ),
            ptz_supported: false,
        })
        .collect();

    Ok(out)
}

fn parse_dahua_datetime(val: &str) -> Option<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(val) {
        return Some(dt.with_timezone(&Utc));
    }
    NaiveDateTime::parse_from_str(val.trim(), "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|ndt| DateTime::from_naive_utc_and_offset(ndt, Utc))
}

pub fn parse_dahua_media_files(
    body: &str,
    host: &str,
    rtsp_port: u16,
    channel_number: i32,
) -> Result<Vec<RecordingSegment>, DriverError> {
    let mut start_map: BTreeMap<usize, DateTime<Utc>> = BTreeMap::new();
    let mut end_map: BTreeMap<usize, DateTime<Utc>> = BTreeMap::new();

    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("items[") {
            if let Some((idx_str, suffix)) = rest.split_once("].") {
                if let Ok(idx) = idx_str.parse::<usize>() {
                    if let Some((field, val)) = suffix.split_once('=') {
                        match field.trim() {
                            "StartTime" => {
                                if let Some(dt) = parse_dahua_datetime(val) {
                                    start_map.insert(idx, dt);
                                }
                            }
                            "EndTime" => {
                                if let Some(dt) = parse_dahua_datetime(val) {
                                    end_map.insert(idx, dt);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    for (idx, start_dt) in start_map {
        if let Some(&end_dt) = end_map.get(&idx) {
            if end_dt > start_dt {
                let s_param = start_dt.format("%Y_%m_%d_%H_%M_%S");
                let e_param = end_dt.format("%Y_%m_%d_%H_%M_%S");
                out.push(RecordingSegment {
                    start_time: start_dt,
                    end_time: end_dt,
                    playback_rtsp_url: format!(
                        "rtsp://{host}:{rtsp_port}/cam/playback?channel={channel_number}&starttime={s_param}&endtime={e_param}"
                    ),
                    recording_token: Some(format!("dahua_ch{channel_number}_{}", start_dt.timestamp())),
                });
            }
        }
    }

    out.sort_by_key(|s| s.start_time);
    Ok(out)
}

#[async_trait]
impl DeviceDriver for DahuaDriver {
    fn protocol_name(&self) -> &'static str {
        "dahua"
    }

    async fn probe_info(&self, creds: &DeviceCredentials) -> Result<DeviceSystemInfo, DriverError> {
        let client = build_device_http_client()?;
        let url = format!(
            "http://{}:{}/cgi-bin/magicBox.cgi?action=getSystemInfo",
            creds.host, creds.port
        );
        let resp = get_with_auth(&client, &url, &creds.username, &creds.password).await?;
        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let body = resp.text().await.map_err(map_reqwest_err)?;
        parse_dahua_system_info(&body)
    }

    async fn detect_channels(
        &self,
        creds: &DeviceCredentials,
    ) -> Result<Vec<DetectedChannel>, DriverError> {
        let client = build_device_http_client()?;
        let url = format!(
            "http://{}:{}/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle",
            creds.host, creds.port
        );
        let resp = get_with_auth(&client, &url, &creds.username, &creds.password).await?;
        if !resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let body = resp.text().await.map_err(map_reqwest_err)?;
        parse_dahua_channels(&body, &creds.host, creds.rtsp_port)
    }

    async fn fetch_snapshot(
        &self,
        creds: &DeviceCredentials,
        channel_number: i32,
    ) -> Result<Vec<u8>, DriverError> {
        let client = build_device_http_client()?;
        let url = format!(
            "http://{}:{}/cgi-bin/snapshot.cgi?channel={channel_number}",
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
        let base = format!(
            "http://{}:{}/cgi-bin/mediaFileFind.cgi",
            creds.host, creds.port
        );

        let create_resp = get_with_auth(
            &client,
            &format!("{base}?action=factory.create"),
            &creds.username,
            &creds.password,
        )
        .await?;
        if !create_resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }
        let create_body = create_resp.text().await.map_err(map_reqwest_err)?;
        let object_id = create_body
            .lines()
            .find_map(|l| l.trim().strip_prefix("result="))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| DriverError::ParseError("Missing Dahua mediaFileFind object ID".to_string()))?
            .to_string();

        let start_str = from.format("%Y-%m-%d%%20%H:%M:%S");
        let end_str = to.format("%Y-%m-%d%%20%H:%M:%S");
        let find_url = format!(
            "{base}?action=findFile&object={object_id}&condition.Channel={channel_number}&condition.StartTime={start_str}&condition.EndTime={end_str}"
        );
        let find_resp = get_with_auth(&client, &find_url, &creds.username, &creds.password).await?;
        if !find_resp.status().is_success() {
            return Err(DriverError::Unreachable);
        }

        let next_url = format!("{base}?action=findNextFile&object={object_id}&count=100");
        let next_resp = get_with_auth(&client, &next_url, &creds.username, &creds.password).await?;
        let next_body = next_resp.text().await.map_err(map_reqwest_err)?;

        // Best-effort close & destroy handle on DVR
        let _ = get_with_auth(
            &client,
            &format!("{base}?action=close&object={object_id}"),
            &creds.username,
            &creds.password,
        )
        .await;
        let _ = get_with_auth(
            &client,
            &format!("{base}?action=destroy&object={object_id}"),
            &creds.username,
            &creds.password,
        )
        .await;

        parse_dahua_media_files(&next_body, &creds.host, creds.rtsp_port, channel_number)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dahua_system_info_and_channel_titles() {
        let sys = "deviceType=DHI-XVR5108HS-I3\nserialNumber=8K04391PAZ00112\n";
        let info = parse_dahua_system_info(sys).expect("dahua info");
        assert_eq!(info.brand.as_deref(), Some("Dahua"));
        assert_eq!(info.model.as_deref(), Some("DHI-XVR5108HS-I3"));

        let titles = "table.ChannelTitle[0].Name=Kasir 1\ntable.ChannelTitle[1].Name=Gudang Belakang\n";
        let channels = parse_dahua_channels(titles, "192.168.1.108", 554).expect("dahua ch");
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].channel_number, 1);
        assert_eq!(channels[0].name, "Kasir 1");
        assert_eq!(
            channels[1].sub_stream_url,
            "rtsp://192.168.1.108:554/cam/realmonitor?channel=2&subtype=1"
        );
    }

    #[test]
    fn parses_dahua_media_file_find_results() {
        let body = "found=1\nitems[0].StartTime=2026-12-12 03:00:00\nitems[0].EndTime=2026-12-12 03:30:00\nitems[0].Type=dav\n";
        let segs = parse_dahua_media_files(body, "192.168.1.108", 554, 2).expect("dahua media");
        assert_eq!(segs.len(), 1);
        assert_eq!(
            segs[0].playback_rtsp_url,
            "rtsp://192.168.1.108:554/cam/playback?channel=2&starttime=2026_12_12_03_00_00&endtime=2026_12_12_03_30_00"
        );
    }
}
