use crate::{
    audit::{self, AuditLogEntry},
    auth::{
        handlers as auth_handlers,
        models::{
            AuthTokenResponse, BootstrapAdminRequest, BootstrapStatusResponse, LoginRequest,
            RefreshRequest, UserPublic, UserRole,
        },
    },
    devices::{
        channels::{
            self, ApplyResyncRequest, ChannelPublic, ProbeChannelPreview, ProbeDeviceRequest,
            ProbeDeviceResponse, ProbeSnapshotRequest, ResyncDiffResponse, WizardChannelInput,
            WizardSaveRequest,
        },
        handlers as device_handlers,
        models::{
            CreateDeviceRequest, DeviceProtocol, DevicePublic, DeviceStatus, UpdateDeviceRequest,
        },
    },
    discovery::{self, DiscoveredDevice, DiscoveryResponse, PortScanRequest},
    drivers::PtzCommand,
    error::ErrorResponse,
    events::{self, DeviceEventPublic},
    monitor::{self, HealthSweepSummary, PtzControlRequest, PtzControlResponse},
    playback::{
        self, PlaybackSearchRequest, PlaybackSearchResponse, PlaybackSessionResponse,
        RecordingSegmentPublic, StartPlaybackRequest,
    },
    settings::{
        self, AppSettingsPublic, PublicBrandingSettings, TelegramTestRequest,
        TelegramTestResponse, UpdateAppSettingsRequest,
    },
    streaming::{
        self, LiveChannelItem, StartStreamRequest, StreamQuality, StreamSessionResponse,
    },
    system::{self, BytesMetrics, CpuMetrics, SystemMetrics},
    users::{self, CreateUserRequest, UpdateUserRequest},
};
use utoipa::{
    openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme},
    Modify, OpenApi,
};

struct SecurityAddon;

impl Modify for SecurityAddon {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        if let Some(components) = openapi.components.as_mut() {
            components.add_security_scheme(
                "bearer_auth",
                SecurityScheme::Http(
                    HttpBuilder::new()
                        .scheme(HttpAuthScheme::Bearer)
                        .bearer_format("JWT")
                        .build(),
                ),
            );
        }
    }
}

#[derive(OpenApi)]
#[openapi(
    info(
        title = "CCTV Hub API",
        version = "0.3.0",
        description = "API monitoring & manajemen DVR/NVR terpusat tanpa penyimpanan video di server."
    ),
    modifiers(&SecurityAddon),
    paths(
        auth_handlers::bootstrap_status,
        auth_handlers::bootstrap_admin,
        auth_handlers::login,
        auth_handlers::refresh,
        auth_handlers::logout,
        auth_handlers::me,
        users::list_users,
        users::create_user,
        users::update_user,
        users::delete_user,
        device_handlers::list_devices,
        device_handlers::get_device,
        device_handlers::create_device,
        device_handlers::update_device,
        device_handlers::delete_device,
        channels::probe_device_connection,
        channels::probe_snapshot,
        channels::wizard_save_device,
        channels::list_device_channels,
        channels::get_channel_snapshot,
        channels::resync_preview,
        channels::resync_apply,
        discovery::ws_discovery_scan,
        discovery::port_range_scan,
        streaming::list_all_live_channels,
        streaming::start_stream,
        playback::search_recordings,
        playback::start_playback,
        events::list_events,
        events::acknowledge_event,
        monitor::trigger_health_check_now,
        monitor::ptz_control_handler,
        settings::get_public_settings,
        settings::get_settings,
        settings::update_settings,
        settings::test_telegram_handler,
        system::get_system_metrics,
        audit::list_audit_logs,
    ),
    components(schemas(
        ErrorResponse,
        UserRole,
        UserPublic,
        BootstrapStatusResponse,
        BootstrapAdminRequest,
        LoginRequest,
        RefreshRequest,
        AuthTokenResponse,
        CreateUserRequest,
        UpdateUserRequest,
        DeviceProtocol,
        DeviceStatus,
        DevicePublic,
        CreateDeviceRequest,
        UpdateDeviceRequest,
        ChannelPublic,
        ProbeDeviceRequest,
        ProbeSnapshotRequest,
        ProbeChannelPreview,
        ProbeDeviceResponse,
        WizardChannelInput,
        WizardSaveRequest,
        ResyncDiffResponse,
        ApplyResyncRequest,
        DiscoveredDevice,
        DiscoveryResponse,
        PortScanRequest,
        StreamQuality,
        StartStreamRequest,
        StreamSessionResponse,
        LiveChannelItem,
        PlaybackSearchRequest,
        RecordingSegmentPublic,
        PlaybackSearchResponse,
        StartPlaybackRequest,
        PlaybackSessionResponse,
        DeviceEventPublic,
        HealthSweepSummary,
        PtzCommand,
        PtzControlRequest,
        PtzControlResponse,
        PublicBrandingSettings,
        AppSettingsPublic,
        UpdateAppSettingsRequest,
        TelegramTestRequest,
        TelegramTestResponse,
        CpuMetrics,
        BytesMetrics,
        SystemMetrics,
        AuditLogEntry,
    ))
)]
pub struct ApiDoc;
