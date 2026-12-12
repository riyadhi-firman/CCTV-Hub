use crate::drivers::{
    DetectedChannel, DeviceCredentials, DeviceDriver, DeviceSystemInfo, DriverError,
};
use async_trait::async_trait;
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

pub struct GenericRtspDriver;

pub fn parse_rtsp_sdp_codec(sdp: &str) -> String {
    for line in sdp.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("a=rtpmap:") {
            if lower.contains("h265") || lower.contains("hevc") {
                return "H265".to_string();
            }
            if lower.contains("h264") {
                return "H264".to_string();
            }
        }
    }
    "H264".to_string()
}

#[async_trait]
impl DeviceDriver for GenericRtspDriver {
    fn protocol_name(&self) -> &'static str {
        "rtsp"
    }

    async fn probe_info(&self, creds: &DeviceCredentials) -> Result<DeviceSystemInfo, DriverError> {
        let addr = format!("{}:{}", creds.host, creds.rtsp_port);
        let mut stream = timeout(Duration::from_secs(3), TcpStream::connect(&addr))
            .await
            .map_err(|_| DriverError::Unreachable)?
            .map_err(|_| DriverError::Unreachable)?;

        let rtsp_url = format!("rtsp://{}:{}/", creds.host, creds.rtsp_port);
        let req = format!("OPTIONS {rtsp_url} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: CCTVHub/0.1\r\n\r\n");
        timeout(Duration::from_secs(3), stream.write_all(req.as_bytes()))
            .await
            .map_err(|_| DriverError::Unreachable)?
            .map_err(|_| DriverError::Unreachable)?;

        let mut buf = [0u8; 1024];
        let n = timeout(Duration::from_secs(3), stream.read(&mut buf))
            .await
            .map_err(|_| DriverError::Unreachable)?
            .map_err(|_| DriverError::Unreachable)?;

        let text = String::from_utf8_lossy(&buf[..n]);
        if !text.starts_with("RTSP/1.") {
            return Err(DriverError::ParseError("Invalid RTSP handshake".to_string()));
        }

        Ok(DeviceSystemInfo {
            protocol: "rtsp".to_string(),
            brand: None,
            model: Some("Generic RTSP Device".to_string()),
            serial_number: None,
            firmware_version: None,
        })
    }

    async fn detect_channels(
        &self,
        creds: &DeviceCredentials,
    ) -> Result<Vec<DetectedChannel>, DriverError> {
        // Verify RTSP port responds, then register default stream1/stream2 template
        let _ = self.probe_info(creds).await?;
        let main_url = format!("rtsp://{}:{}/stream1", creds.host, creds.rtsp_port);
        let sub_url = format!("rtsp://{}:{}/stream2", creds.host, creds.rtsp_port);

        Ok(vec![DetectedChannel {
            channel_number: 1,
            external_token: Some("rtsp_ch_1".to_string()),
            name: "Stream Utama RTSP".to_string(),
            codec: "H264".to_string(),
            resolution: None,
            fps: None,
            main_stream_url: main_url,
            sub_stream_url: sub_url,
            ptz_supported: false,
        }])
    }

    async fn fetch_snapshot(
        &self,
        _creds: &DeviceCredentials,
        _channel_number: i32,
    ) -> Result<Vec<u8>, DriverError> {
        Err(DriverError::Unsupported(
            "Snapshot HTTP tidak tersedia pada mode RTSP generik".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sdp_codec_h265_and_h264() {
        let sdp_hevc = "v=0\nm=video 0 RTP/AVP 96\na=rtpmap:96 H265/90000\n";
        assert_eq!(parse_rtsp_sdp_codec(sdp_hevc), "H265");

        let sdp_avc = "v=0\nm=video 0 RTP/AVP 96\na=rtpmap:96 H264/90000\n";
        assert_eq!(parse_rtsp_sdp_codec(sdp_avc), "H264");
    }
}
