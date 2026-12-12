use crate::{
    auth::middleware::AuthUser,
    error::{AppError, AppResult},
    ssrf::check_ip_allowed,
    state::AppState,
};
use axum::{extract::State, routing::post, Json, Router};
use ipnet::IpNet;
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpStream, UdpSocket},
    sync::Semaphore,
    time::{timeout, Instant},
};
use url::Url;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DiscoveredDevice {
    pub host: String,
    pub port: u16,
    pub open_ports: Vec<u16>,
    pub suggested_protocol: String,
    pub name: Option<String>,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub source: String,
    pub xaddr: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PortScanRequest {
    /// Target CIDR (maksimal /24, misal "192.168.1.0/24")
    pub cidr: String,
    /// Daftar port opsional (default: 80, 554, 8000, 37777, 8080, 8899)
    pub ports: Option<Vec<u16>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DiscoveryResponse {
    pub devices: Vec<DiscoveredDevice>,
    pub scanned_hosts: usize,
}

fn local_name(bytes: &[u8]) -> String {
    let full = String::from_utf8_lossy(bytes);
    full.rsplit(':').next().unwrap_or(&full).to_string()
}

pub fn build_ws_discovery_probe(message_id: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>uuid:{message_id}</w:MessageID>
    <w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe>
      <d:Types>dn:NetworkVideoTransmitter</d:Types>
    </d:Probe>
  </e:Body>
</e:Envelope>"#
    )
}

pub fn parse_ws_discovery_response(xml: &str) -> Vec<DiscoveredDevice> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag = String::new();
    let mut in_match = false;
    let mut xaddrs_raw = String::new();
    let mut scopes_raw = String::new();
    let mut results = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag == "ProbeMatch" {
                    in_match = true;
                    xaddrs_raw.clear();
                    scopes_raw.clear();
                }
                current_tag = tag;
            }
            Ok(Event::Text(e)) => {
                if !in_match {
                    continue;
                }
                if let Ok(val) = e.unescape() {
                    match current_tag.as_str() {
                        "XAddrs" => xaddrs_raw.push_str(val.trim()),
                        "Scopes" => scopes_raw.push_str(val.trim()),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == "ProbeMatch" && in_match {
                    in_match = false;
                    if let Some(dev) = extract_device_from_match(&xaddrs_raw, &scopes_raw) {
                        results.push(dev);
                    }
                }
                current_tag.clear();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    results
}

fn extract_device_from_match(xaddrs: &str, scopes: &str) -> Option<DiscoveredDevice> {
    let first_url = xaddrs.split_whitespace().next()?;
    let parsed = Url::parse(first_url).ok()?;
    let host = parsed.host_str()?.to_string();
    let port = parsed.port_or_known_default().unwrap_or(80);

    let mut name = None;
    let mut model = None;
    let mut brand = None;

    for scope in scopes.split_whitespace() {
        if let Some(val) = scope.strip_prefix("onvif://www.onvif.org/name/") {
            name = Some(val.replace("%20", " "));
        } else if let Some(val) = scope.strip_prefix("onvif://www.onvif.org/hardware/") {
            model = Some(val.replace("%20", " "));
        } else if let Some(val) = scope.strip_prefix("onvif://www.onvif.org/manufacturer/") {
            brand = Some(val.replace("%20", " "));
        }
    }

    Some(DiscoveredDevice {
        host,
        port,
        open_ports: vec![port],
        suggested_protocol: "onvif".to_string(),
        name,
        brand,
        model,
        source: "ws-discovery".to_string(),
        xaddr: Some(first_url.to_string()),
    })
}

#[utoipa::path(
    post,
    path = "/api/v1/discovery/ws-discovery",
    responses((status = 200, body = DiscoveryResponse)),
    security(("bearer_auth" = []))
)]
pub async fn ws_discovery_scan(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<DiscoveryResponse>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }

    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("UDP socket bind failed: {e}")))?;
    let _ = socket.set_broadcast(true);

    let probe = build_ws_discovery_probe(&Uuid::new_v4().to_string());
    let multicast_addr: SocketAddr = "239.255.255.250:3702"
        .parse()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Invalid multicast addr: {e}")))?;

    socket
        .send_to(probe.as_bytes(), multicast_addr)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to send WS-Discovery probe: {e}")))?;

    let deadline = Instant::now() + Duration::from_millis(2200);
    let mut buf = vec![0u8; 8192];
    let mut found: BTreeMap<(String, u16), DiscoveredDevice> = BTreeMap::new();

    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match timeout(remaining, socket.recv_from(&mut buf)).await {
            Ok(Ok((len, peer))) => {
                let xml = String::from_utf8_lossy(&buf[..len]);
                let allowed_cidrs = state.allowed_cidrs.read().await.clone();
                for mut dev in parse_ws_discovery_response(&xml) {
                    if let Ok(ip) = dev.host.parse::<IpAddr>() {
                        if check_ip_allowed(ip, &allowed_cidrs).is_err() {
                            continue;
                        }
                    } else if check_ip_allowed(peer.ip(), &allowed_cidrs).is_ok() {
                        dev.host = peer.ip().to_string();
                    } else {
                        continue;
                    }
                    found.entry((dev.host.clone(), dev.port)).or_insert(dev);
                }
            }
            _ => break,
        }
    }

    Ok(Json(DiscoveryResponse {
        devices: found.into_values().collect(),
        scanned_hosts: 0,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/discovery/port-scan",
    request_body = PortScanRequest,
    responses((status = 200, body = DiscoveryResponse)),
    security(("bearer_auth" = []))
)]
pub async fn port_range_scan(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<PortScanRequest>,
) -> AppResult<Json<DiscoveryResponse>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }

    let net: IpNet = payload
        .cidr
        .trim()
        .parse()
        .map_err(|_| AppError::BadRequest("Format CIDR tidak valid (contoh: 192.168.1.0/24)".to_string()))?;

    let ipv4_net = match net {
        IpNet::V4(v4) => v4,
        IpNet::V6(_) => {
            return Err(AppError::BadRequest(
                "Port scan hanya mendukung subnet IPv4".to_string(),
            ))
        }
    };

    if ipv4_net.prefix_len() < 24 {
        return Err(AppError::BadRequest(
            "Rentang subnet maksimal adalah /24 (254 host)".to_string(),
        ));
    }

    let candidate_hosts: Vec<Ipv4Addr> = ipv4_net.hosts().take(254).collect();
    if candidate_hosts.is_empty() {
        return Err(AppError::BadRequest("Rentang CIDR tidak memiliki host aktif".to_string()));
    }

    let allowed_cidrs = state.allowed_cidrs.read().await.clone();
    for ip in &candidate_hosts {
        check_ip_allowed(IpAddr::V4(*ip), &allowed_cidrs)?;
    }

    let ports: Vec<u16> = payload
        .ports
        .unwrap_or_else(|| vec![80, 554, 8000, 37777, 8080, 8899])
        .into_iter()
        .filter(|p| *p > 0)
        .take(12)
        .collect();

    if ports.is_empty() {
        return Err(AppError::BadRequest("Minimal satu port harus dipilih".to_string()));
    }

    let semaphore = Arc::new(Semaphore::new(64));
    let mut handles = Vec::new();

    for ip in &candidate_hosts {
        for &port in &ports {
            let sem = semaphore.clone();
            let target_ip = *ip;
            handles.push(tokio::spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let addr = SocketAddr::new(IpAddr::V4(target_ip), port);
                match timeout(Duration::from_millis(320), TcpStream::connect(addr)).await {
                    Ok(Ok(_stream)) => Some((target_ip.to_string(), port)),
                    _ => None,
                }
            }));
        }
    }

    let mut per_host: BTreeMap<String, HashSet<u16>> = BTreeMap::new();
    for handle in handles {
        if let Ok(Some((host, port))) = handle.await {
            per_host.entry(host).or_default().insert(port);
        }
    }

    let devices = per_host
        .into_iter()
        .map(|(host, open_set)| {
            let mut open_ports: Vec<u16> = open_set.into_iter().collect();
            open_ports.sort_unstable();
            let primary_port = open_ports
                .iter()
                .copied()
                .find(|p| *p == 80 || *p == 8080 || *p == 8899)
                .unwrap_or(open_ports[0]);
            let suggested_protocol = if open_ports.contains(&8000) {
                "isapi"
            } else if open_ports.contains(&37777) {
                "dahua"
            } else if open_ports.contains(&80) || open_ports.contains(&8899) {
                "onvif"
            } else {
                "rtsp"
            };
            DiscoveredDevice {
                host,
                port: primary_port,
                open_ports,
                suggested_protocol: suggested_protocol.to_string(),
                name: None,
                brand: None,
                model: None,
                source: "port-scan".to_string(),
                xaddr: None,
            }
        })
        .collect();

    Ok(Json(DiscoveryResponse {
        devices,
        scanned_hosts: candidate_hosts.len(),
    }))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ws-discovery", post(ws_discovery_scan))
        .route("/port-scan", post(port_range_scan))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ws_discovery_probe_matches() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
                    xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
          <s:Body>
            <d:ProbeMatches>
              <d:ProbeMatch>
                <d:Types>dn:NetworkVideoTransmitter</d:Types>
                <d:Scopes>onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/hardware/DS-2CD2143G2 onvif://www.onvif.org/name/Kamera%20Lobi onvif://www.onvif.org/manufacturer/Hikvision</d:Scopes>
                <d:XAddrs>http://192.168.1.88:80/onvif/device_service</d:XAddrs>
              </d:ProbeMatch>
            </d:ProbeMatches>
          </s:Body>
        </s:Envelope>"#;

        let parsed = parse_ws_discovery_response(xml);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].host, "192.168.1.88");
        assert_eq!(parsed[0].port, 80);
        assert_eq!(parsed[0].name.as_deref(), Some("Kamera Lobi"));
        assert_eq!(parsed[0].model.as_deref(), Some("DS-2CD2143G2"));
        assert_eq!(parsed[0].brand.as_deref(), Some("Hikvision"));
    }
}
