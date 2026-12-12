use crate::drivers::DriverError;
use base64::Engine as _;
use md5::{Digest, Md5};
use reqwest::{header, Client, Response, StatusCode};
use std::time::Duration;
use url::Url;

pub fn build_device_http_client() -> Result<Client, DriverError> {
    Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .danger_accept_invalid_certs(true)
        .build()
        .map_err(|e| DriverError::ParseError(format!("Failed to build HTTP client: {e}")))
}

/// Strips any embedded `username:password@` from RTSP/HTTP URLs before logging or displaying.
pub fn sanitize_url_no_credentials(raw: &str) -> String {
    if let Ok(mut parsed) = Url::parse(raw) {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
        return parsed.to_string();
    }
    raw.to_string()
}

/// Attaches credentials only on the server side when handing off stream URLs to MediaMTX.
pub fn attach_rtsp_credentials(raw_url: &str, username: &str, password: &str) -> String {
    if let Ok(mut parsed) = Url::parse(raw_url) {
        if parsed.username().is_empty() && !username.is_empty() {
            let _ = parsed.set_username(username);
            let _ = parsed.set_password(Some(password));
        }
        return parsed.to_string();
    }
    raw_url.to_string()
}

/// Performs an HTTP GET supporting both Basic and HTTP Digest (RFC 2617) authentication.
pub async fn get_with_auth(
    client: &Client,
    url: &str,
    username: &str,
    password: &str,
) -> Result<Response, DriverError> {
    let initial = client
        .get(url)
        .send()
        .await
        .map_err(map_reqwest_err)?;

    if initial.status() != StatusCode::UNAUTHORIZED {
        return Ok(initial);
    }

    let www_auth = initial
        .headers()
        .get(header::WWW_AUTHENTICATE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
        .to_string();

    if www_auth.to_ascii_lowercase().starts_with("digest ") {
        if let Some(auth_val) = build_digest_header("GET", url, username, password, &www_auth) {
            let retried = client
                .get(url)
                .header(header::AUTHORIZATION, auth_val)
                .send()
                .await
                .map_err(map_reqwest_err)?;
            if retried.status() == StatusCode::UNAUTHORIZED {
                return Err(DriverError::AuthenticationFailed);
            }
            return Ok(retried);
        }
    }

    let basic = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"))
    );
    let retried = client
        .get(url)
        .header(header::AUTHORIZATION, basic)
        .send()
        .await
        .map_err(map_reqwest_err)?;

    if retried.status() == StatusCode::UNAUTHORIZED {
        return Err(DriverError::AuthenticationFailed);
    }
    Ok(retried)
}

/// Performs an HTTP POST with XML/text body supporting both Basic and HTTP Digest auth.
pub async fn post_with_auth(
    client: &Client,
    url: &str,
    username: &str,
    password: &str,
    content_type: &str,
    body: &str,
) -> Result<Response, DriverError> {
    let initial = client
        .post(url)
        .header(header::CONTENT_TYPE, content_type)
        .body(body.to_string())
        .send()
        .await
        .map_err(map_reqwest_err)?;

    if initial.status() != StatusCode::UNAUTHORIZED {
        return Ok(initial);
    }

    let www_auth = initial
        .headers()
        .get(header::WWW_AUTHENTICATE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default()
        .to_string();

    if www_auth.to_ascii_lowercase().starts_with("digest ") {
        if let Some(auth_val) = build_digest_header("POST", url, username, password, &www_auth) {
            let retried = client
                .post(url)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::AUTHORIZATION, auth_val)
                .body(body.to_string())
                .send()
                .await
                .map_err(map_reqwest_err)?;
            if retried.status() == StatusCode::UNAUTHORIZED {
                return Err(DriverError::AuthenticationFailed);
            }
            return Ok(retried);
        }
    }

    let basic = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"))
    );
    let retried = client
        .post(url)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::AUTHORIZATION, basic)
        .body(body.to_string())
        .send()
        .await
        .map_err(map_reqwest_err)?;

    if retried.status() == StatusCode::UNAUTHORIZED {
        return Err(DriverError::AuthenticationFailed);
    }
    Ok(retried)
}

pub fn map_reqwest_err(err: reqwest::Error) -> DriverError {
    if err.is_timeout() || err.is_connect() {
        DriverError::Unreachable
    } else {
        DriverError::ParseError(err.to_string())
    }
}

fn build_digest_header(
    method: &str,
    full_url: &str,
    username: &str,
    password: &str,
    challenge: &str,
) -> Option<String> {
    let parsed = Url::parse(full_url).ok()?;
    let uri = match parsed.query() {
        Some(q) => format!("{}?{}", parsed.path(), q),
        None => parsed.path().to_string(),
    };

    let realm = extract_digest_param(challenge, "realm")?;
    let nonce = extract_digest_param(challenge, "nonce")?;
    let qop = extract_digest_param(challenge, "qop");
    let opaque = extract_digest_param(challenge, "opaque");

    let ha1 = md5_hex(&format!("{username}:{realm}:{password}"));
    let ha2 = md5_hex(&format!("{method}:{uri}"));

    let (response_hash, extra_qop) = if let Some(qop_val) = qop.filter(|q| q.contains("auth")) {
        let nc = "00000001";
        let cnonce = "c9a7b2e1";
        let qop_choice = if qop_val.split(',').any(|p| p.trim() == "auth") {
            "auth"
        } else {
            "auth-int"
        };
        let resp = md5_hex(&format!("{ha1}:{nonce}:{nc}:{cnonce}:{qop_choice}:{ha2}"));
        (
            resp,
            format!(", qop={qop_choice}, nc={nc}, cnonce=\"{cnonce}\""),
        )
    } else {
        (md5_hex(&format!("{ha1}:{nonce}:{ha2}")), String::new())
    };

    let mut header_val = format!(
        "Digest username=\"{username}\", realm=\"{realm}\", nonce=\"{nonce}\", uri=\"{uri}\", response=\"{response_hash}\"{extra_qop}"
    );
    if let Some(op) = opaque {
        header_val.push_str(&format!(", opaque=\"{op}\""));
    }
    Some(header_val)
}

fn extract_digest_param(header: &str, key: &str) -> Option<String> {
    let lower = header.to_ascii_lowercase();
    let needle = format!("{key}=");
    let pos = lower.find(&needle)?;
    let rest = &header[pos + needle.len()..];
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest.find(',').unwrap_or(rest.len());
        Some(rest[..end].trim().to_string())
    }
}

fn md5_hex(input: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}
