use crate::error::{AppError, AppResult};
use ipnet::IpNet;
use std::net::{IpAddr, Ipv4Addr};
use tokio::net::lookup_host;

/// Validates that a DVR/NVR target host is permitted under SSRF network policy.
/// Rejects loopback, unspecified, multicast, link-local / cloud metadata (169.254.0.0/16),
/// and verifies every resolved IP belongs to the operator-configured ALLOWED_DEVICE_CIDRS.
pub async fn validate_device_host(host: &str, port: u16, allowed_cidrs: &[IpNet]) -> AppResult<()> {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.len() > 255 {
        return Err(AppError::BadRequest("Host tidak valid".to_string()));
    }
    if trimmed.eq_ignore_ascii_case("localhost") || trimmed.ends_with(".localhost") {
        return Err(AppError::SsrfBlocked(
            "Alamat loopback/localhost tidak diizinkan".to_string(),
        ));
    }

    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return check_ip_allowed(ip, allowed_cidrs);
    }

    // Resolve hostname once to prevent internal service probing via DNS
    let lookup_target = format!("{trimmed}:{port}");
    let addrs = lookup_host(&lookup_target)
        .await
        .map_err(|_| AppError::SsrfBlocked("Hostname perangkat tidak dapat di-resolve".to_string()))?;

    let mut found_any = false;
    for socket_addr in addrs {
        found_any = true;
        check_ip_allowed(socket_addr.ip(), allowed_cidrs)?;
    }

    if !found_any {
        return Err(AppError::SsrfBlocked(
            "Hostname perangkat tidak menghasilkan alamat IP".to_string(),
        ));
    }

    Ok(())
}

pub fn check_ip_allowed(ip: IpAddr, allowed_cidrs: &[IpNet]) -> AppResult<()> {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return Err(AppError::SsrfBlocked(format!(
            "Alamat IP {ip} diblokir oleh kebijakan keamanan jaringan"
        )));
    }

    if let IpAddr::V4(v4) = ip {
        if is_link_local_or_metadata(v4) {
            return Err(AppError::SsrfBlocked(format!(
                "Alamat link-local / metadata {v4} diblokir"
            )));
        }
    }

    if allowed_cidrs.is_empty() {
        return Err(AppError::SsrfBlocked(
            "Tidak ada rentang CIDR yang dikonfigurasi pada ALLOWED_DEVICE_CIDRS".to_string(),
        ));
    }

    if allowed_cidrs.iter().any(|net| net.contains(&ip)) {
        Ok(())
    } else {
        Err(AppError::SsrfBlocked(format!(
            "IP {ip} berada di luar rentang jaringan CCTV yang diizinkan"
        )))
    }
}

fn is_link_local_or_metadata(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    // 169.254.0.0/16 (APIPA + AWS/GCP/Azure metadata endpoint)
    octets[0] == 169 && octets[1] == 254
}

pub fn parse_cidr_or_ip(token: &str) -> Result<IpNet, String> {
    let trimmed = token.trim();
    if let Ok(net) = trimmed.parse::<IpNet>() {
        return Ok(net);
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Ok(IpNet::from(ip));
    }
    Err(format!("Format CIDR atau alamat IP tidak valid: {trimmed}"))
}

pub fn parse_allowed_cidrs(raw: &str) -> Result<(String, Vec<IpNet>), String> {
    let tokens: Vec<&str> = raw
        .split([',', '\n', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    if tokens.is_empty() {
        return Err("Minimal satu rentang CIDR atau alamat IP harus dikonfigurasi".to_string());
    }

    let mut parsed = Vec::with_capacity(tokens.len());
    let mut normalized = Vec::with_capacity(tokens.len());
    for token in tokens {
        let net = parse_cidr_or_ip(token)?;
        let net_str = net.to_string();
        if !normalized.contains(&net_str) {
            normalized.push(net_str);
            parsed.push(net);
        }
    }

    Ok((normalized.join(","), parsed))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_lan_cidrs() -> Vec<IpNet> {
        vec![
            "10.0.0.0/8".parse().expect("cidr"),
            "172.16.0.0/12".parse().expect("cidr"),
            "192.168.0.0/16".parse().expect("cidr"),
        ]
    }

    #[test]
    fn allows_valid_lan_ips() {
        let cidrs = default_lan_cidrs();
        assert!(check_ip_allowed("192.168.1.100".parse().expect("ip"), &cidrs).is_ok());
        assert!(check_ip_allowed("10.20.30.40".parse().expect("ip"), &cidrs).is_ok());
        assert!(check_ip_allowed("172.16.5.2".parse().expect("ip"), &cidrs).is_ok());
    }

    #[test]
    fn blocks_loopback_metadata_and_public_ips() {
        let cidrs = default_lan_cidrs();
        assert!(check_ip_allowed("127.0.0.1".parse().expect("ip"), &cidrs).is_err());
        assert!(check_ip_allowed("169.254.169.254".parse().expect("ip"), &cidrs).is_err());
        assert!(check_ip_allowed("0.0.0.0".parse().expect("ip"), &cidrs).is_err());
        assert!(check_ip_allowed("8.8.8.8".parse().expect("ip"), &cidrs).is_err());
    }
}
