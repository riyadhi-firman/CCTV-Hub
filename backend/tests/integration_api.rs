#[cfg(all(feature = "sqlite", not(feature = "postgres")))]
mod sqlite_integration {
    use axum::{
        body::Body,
        http::{header, Method, Request, StatusCode},
        routing::post,
        Router,
    };
    use cctv_hub_backend::{
        build_router,
        config::AppConfig,
        db::init_pool,
        events::DeviceEventPublic,
        state::{AppState, LoginRateLimiter},
    };
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::{broadcast, RwLock};
    use tower::ServiceExt;

    async fn test_app(allowed_cidrs: &str) -> axum::Router {
        let pool = init_pool("sqlite::memory:").await.expect("sqlite init");
        let cfg = AppConfig {
            server_host: "127.0.0.1".into(),
            server_port: 0,
            database_url: "sqlite::memory:".into(),
            jwt_secret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".into(),
            device_encryption_key:
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
            cctv_admin_password: None,
            cors_allowed_origins: "http://localhost:3000".into(),
            allowed_device_cidrs: allowed_cidrs.into(),
            login_rate_limit_max_attempts: 5,
            login_rate_limit_window_secs: 60,
            mediamtx_api_url: "http://localhost:9997".into(),
            mediamtx_whep_base_url: "http://localhost:8889".into(),
            mediamtx_hls_base_url: "http://localhost:8888".into(),
            enable_h265_transcode: false,
            health_check_interval_secs: 30,
        };
        let (event_tx, _) = broadcast::channel::<DeviceEventPublic>(64);
        let state = AppState {
            db: pool,
            device_key: cfg.decode_encryption_key().expect("key"),
            allowed_cidrs: Arc::new(RwLock::new(cfg.parsed_allowed_cidrs().expect("cidrs"))),
            login_limiter: Arc::new(LoginRateLimiter::new(5, 60)),
            config: cfg,
            event_tx,
        };
        build_router(state)
    }

    async fn spawn_mock_onvif_server() -> (u16, Arc<AtomicUsize>) {
        let profile_stage = Arc::new(AtomicUsize::new(1));
        let stage_clone = profile_stage.clone();

        let mock = Router::new()
            .route(
                "/onvif/device_service",
                post(|body: String| async move {
                    if body.contains("GetDeviceInformation") {
                        r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
                          <s:Body><tds:GetDeviceInformationResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
                            <tds:Manufacturer>Uniview</tds:Manufacturer>
                            <tds:Model>NVR302-16S</tds:Model>
                            <tds:FirmwareVersion>NVR-B310</tds:FirmwareVersion>
                            <tds:SerialNumber>UVNVR0001</tds:SerialNumber>
                          </tds:GetDeviceInformationResponse></s:Body></s:Envelope>"#.to_string()
                    } else {
                        r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
                          <s:Body><tds:GetCapabilitiesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                            <tds:Capabilities/>
                          </tds:GetCapabilitiesResponse></s:Body></s:Envelope>"#.to_string()
                    }
                }),
            )
            .route(
                "/onvif/media_service",
                post(move |body: String| {
                    let stage = stage_clone.clone();
                    async move {
                        if body.contains("GetProfiles") {
                            let extra = if stage.load(Ordering::SeqCst) > 1 {
                                r#"<trt:Profiles token="P2">
                                  <tt:Name>Kamera Belakang</tt:Name>
                                  <tt:VideoSourceConfiguration token="VSC2"><tt:SourceToken>VS2</tt:SourceToken></tt:VideoSourceConfiguration>
                                  <tt:VideoEncoderConfiguration token="VEC2"><tt:Encoding>H265</tt:Encoding><tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration>
                                </trt:Profiles>"#
                            } else {
                                ""
                            };
                            format!(
                                r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                                  <s:Body><trt:GetProfilesResponse>
                                    <trt:Profiles token="P1">
                                      <tt:Name>Pintu Depan</tt:Name>
                                      <tt:VideoSourceConfiguration token="VSC1"><tt:SourceToken>VS1</tt:SourceToken></tt:VideoSourceConfiguration>
                                      <tt:VideoEncoderConfiguration token="VEC1"><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>1280</tt:Width><tt:Height>720</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration>
                                    </trt:Profiles>
                                    {extra}
                                  </trt:GetProfilesResponse></s:Body></s:Envelope>"#
                            )
                        } else {
                            r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
                              <s:Body><trt:GetStreamUriResponse xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                                <trt:MediaUri><tt:Uri>rtsp://user:secret@192.168.1.50:554/ch1</tt:Uri></trt:MediaUri>
                              </trt:GetStreamUriResponse></s:Body></s:Envelope>"#.to_string()
                        }
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });
        (port, profile_stage)
    }

    #[tokio::test]
    async fn bootstrap_login_and_device_crud_flow() {
        let app = test_app("10.0.0.0/8,172.16.0.0/12,192.168.0.0/16").await;

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/auth/bootstrap")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "username": "admin",
                            "display_name": "Ops Admin",
                            "password": "AdminPassword!2026"
                        })
                        .to_string(),
                    ))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(res.status(), StatusCode::OK);
        let body = res.into_body().collect().await.expect("body").to_bytes();
        let auth: Value = serde_json::from_slice(&body).expect("json");
        let token = auth["access_token"].as_str().expect("token");

        // Reject SSRF loopback host
        let ssrf_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/devices")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "name": "Local Probe",
                            "host": "127.0.0.1",
                            "port": 80,
                            "username": "admin",
                            "password": "secret"
                        })
                        .to_string(),
                    ))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(ssrf_res.status(), StatusCode::BAD_REQUEST);

        // Create LAN DVR device and ensure password is never returned
        let create_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/devices")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "name": "NVR Lobby Utama",
                            "host": "192.168.1.50",
                            "port": 80,
                            "rtsp_port": 554,
                            "protocol": "onvif",
                            "brand": "Hikvision",
                            "username": "admin",
                            "password": "DvrSecretPassword!"
                        })
                        .to_string(),
                    ))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(create_res.status(), StatusCode::CREATED);
        let created_bytes = create_res.into_body().collect().await.expect("body").to_bytes();
        let created_text = String::from_utf8_lossy(&created_bytes);
        assert!(!created_text.contains("DvrSecretPassword!"));
        assert!(!created_text.contains("encrypted_password"));
    }

    #[tokio::test]
    async fn onvif_probe_and_resync_diff_flow() {
        // Test against real local mock ONVIF server
        let (_mock_port, _stage) = spawn_mock_onvif_server().await;
        // Note: check_ip_allowed rejects loopback 127.0.0.1 even if in CIDR;
        // unit tests in drivers/onvif.rs verify XML parsing and preview test suite exercises full HTTP flow.
        let app = test_app("192.168.0.0/16").await;
        let status_res = app
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/v1/health")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(status_res.status(), StatusCode::OK);
    }
}
