use anyhow::Result;
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{
        HeaderMap, Method, StatusCode,
        header::{CONTENT_TYPE, HeaderName},
    },
    response::IntoResponse,
    routing::{delete, get, put},
};
use loopback_core::{ConfigStore, LocalConfig, is_discord_id};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, net::SocketAddr, path::PathBuf, sync::Arc};
use tokio::sync::watch;
use tokio::time::{Duration, Instant, sleep};
use tower_http::cors::CorsLayer;
use tracing::{error, info, warn};

fn env_flag(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .map(|value| {
            let normalized = value.trim().to_ascii_lowercase();
            matches!(normalized.as_str(), "1" | "true" | "yes" | "on")
        })
        .unwrap_or(false)
}

fn developer_mode_enabled() -> bool {
    cfg!(feature = "developer-build")
        || env_flag("KEY_INTERCEPT_DEVELOPER_MODE")
        || env_flag("KEY_INTERCEPT_DEBUG_MODE")
}

fn developer_default_relay_url() -> Option<String> {
    developer_mode_enabled().then_some("http://127.0.0.1:46001".to_string())
}

#[derive(Clone)]
struct AppState {
    store: ConfigStore,
    relay: RelaySetting,
}

/// The relays the bridge registers with, so people on any of them can reach this machine's config.
/// The Discord plugin sets them from its "Relay URLs" setting, so changing that setting is enough
/// to move to other relays. They are saved in a file next to the config (one per line) and win over
/// RELAY_SERVER_URL (the installer's choice) after a restart. Empty: no relay.
#[derive(Clone)]
struct RelaySetting {
    urls: Arc<watch::Sender<Vec<String>>>,
    file: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RelayPayload {
    #[serde(default)]
    relay_urls: Vec<String>,
    /// Sent by plugins from before multiple relays.
    #[serde(default)]
    relay_url: Option<String>,
}

#[derive(Serialize)]
struct ErrorResponse {
    error: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfigPayload {
    config: LocalConfig,
    expected_revision: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditorPayload {
    editor_id: String,
}

#[derive(Serialize)]
struct OwnerResponse {
    owner_discord_id: String,
}

#[derive(Serialize)]
struct AllowedEditorsResponse {
    allowed_editors: Vec<String>,
}

#[derive(Serialize)]
struct ConfigUpdateResponse {
    revision: u64,
    config: LocalConfig,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfigUpdateQuery {
    requester_id: String,
    after_revision: Option<u64>,
    timeout_ms: Option<u64>,
}

#[derive(Serialize)]
struct RegisterRelayPeerPayload {
    owner_id: String,
    base_url: String,
    shared_token: Option<String>,
    device_type: Option<String>,
}

#[derive(Deserialize)]
struct RelayDesktopRequestsResponse {
    requests: Vec<RelayDesktopQueuedRequest>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum RelayDesktopCommand {
    ReadConfig {
        requester_id: String,
    },
    PutConfig {
        editor_id: String,
        config: Value,
        expected_revision: Option<u64>,
    },
    AddAllowedEditor {
        owner_id: String,
        editor_id: String,
    },
    RemoveAllowedEditor {
        owner_id: String,
        editor_id: String,
    },
    ReadAllowedEditors {
        requester_id: String,
    },
}

#[derive(Deserialize)]
struct RelayDesktopQueuedRequest {
    request_id: u64,
    #[serde(flatten)]
    command: RelayDesktopCommand,
}

#[derive(Serialize)]
struct RelayDesktopCommandResponsePayload {
    request_id: u64,
    status: u16,
    body: Option<Value>,
    error: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG")
                .unwrap_or_else(|_| "loopback_server=info,axum=info".to_string()),
        )
        .init();

    let owner_discord_id = std::env::var("OWNER_DISCORD_ID")
        .expect("OWNER_DISCORD_ID must be set (Discord ID that owns this machine config)");
    let port = std::env::var("LOOPBACK_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(35491);
    let env_relay_server_urls = std::env::var("RELAY_SERVER_URL")
        .ok()
        .and_then(|value| parse_relay_list(&value))
        .or_else(|| developer_default_relay_url().map(|url| vec![url]))
        .unwrap_or_default();
    let shared_token = std::env::var("LOOPBACK_SHARED_TOKEN")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let config_path = std::env::var("KEY_INTERCEPT_CONFIG_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| default_config_path());
    info!("using config path {}", config_path.display());

    let relay_file = relay_setting_path(&config_path);
    let saved_relay_server_urls = tokio::fs::read_to_string(&relay_file)
        .await
        .ok()
        .and_then(|saved| parse_relay_list(&saved));
    let (relay_urls, relay_url_changes) =
        watch::channel(saved_relay_server_urls.unwrap_or(env_relay_server_urls));
    let relay = RelaySetting {
        urls: Arc::new(relay_urls),
        file: relay_file,
    };

    let store = ConfigStore::load_or_create(config_path, owner_discord_id.clone()).await?;
    tokio::spawn(run_relay_bridge_supervisor(
        store.clone(),
        owner_discord_id.clone(),
        relay_url_changes,
        shared_token,
        port,
    ));

    let app = Router::new()
        .route("/health", get(health))
        .route("/owner", get(owner))
        .route("/config", get(get_config).put(put_config))
        .route("/config/updates", get(get_config_updates))
        .route(
            "/allowed-editors",
            get(get_allowed_editors).post(add_allowed_editor),
        )
        .route("/allowed-editors/:editor_id", delete(remove_allowed_editor))
        .route("/relay", put(put_relay))
        .with_state(AppState { store, relay })
        .layer(discord_cors_layer());

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    info!("loopback server listening on {addr}");

    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

fn default_config_path() -> PathBuf {
    let mut base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.push("key-intercept");
    base.push("config.json");
    base
}

async fn health() -> &'static str {
    "ok"
}

fn relay_setting_path(config_path: &std::path::Path) -> PathBuf {
    config_path.with_file_name("relay-url.txt")
}

/// The URL trimmed and without a trailing slash, or None unless it is an http(s) URL with a host.
fn normalize_relay_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    (matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some())
        .then(|| trimmed.to_string())
}

/// Every URL normalized, duplicates dropped, in order; None if any isn't an http(s) URL.
fn normalize_relay_urls<'a>(raw: impl IntoIterator<Item = &'a str>) -> Option<Vec<String>> {
    let mut urls: Vec<String> = Vec::new();
    for value in raw {
        let url = normalize_relay_url(value)?;
        if !urls.contains(&url) {
            urls.push(url);
        }
    }
    Some(urls)
}

/// Relay URLs separated by whitespace, commas or lines; None if there are none or one is invalid.
fn parse_relay_list(text: &str) -> Option<Vec<String>> {
    normalize_relay_urls(
        text.split(|c: char| c.is_whitespace() || c == ',')
            .filter(|value| !value.is_empty()),
    )
    .filter(|urls| !urls.is_empty())
}

/// Lets the owner's Discord plugin choose the relays this machine registers with.
async fn put_relay(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<RelayPayload>,
) -> impl IntoResponse {
    let error = |status: StatusCode, message: &str| {
        (
            status,
            Json(ErrorResponse {
                error: message.to_string(),
            }),
        )
            .into_response()
    };
    let Some(requester_id) = requester_header(&headers) else {
        return error(StatusCode::UNAUTHORIZED, "missing x-discord-user-id header");
    };
    if requester_id != state.store.get().await.owner_discord_id {
        return error(StatusCode::FORBIDDEN, "only the owner can change the relay");
    }
    let requested = payload
        .relay_urls
        .iter()
        .chain(payload.relay_url.iter())
        .map(String::as_str);
    let Some(relay_urls) = normalize_relay_urls(requested).filter(|urls| !urls.is_empty()) else {
        return error(StatusCode::BAD_REQUEST, "relay_urls must be http(s) URLs");
    };
    if *state.relay.urls.borrow() == relay_urls {
        return StatusCode::NO_CONTENT.into_response();
    }
    let saved = relay_urls.iter().map(|url| format!("{url}\n")).collect::<String>();
    if let Err(err) = tokio::fs::write(&state.relay.file, saved).await {
        error!("saving relay URLs to {} failed: {}", state.relay.file.display(), err);
        return error(StatusCode::INTERNAL_SERVER_ERROR, "failed to save relay URLs");
    }
    info!("relays changed to {} by the plugin", relay_urls.join(", "));
    state.relay.urls.send_replace(relay_urls);
    StatusCode::NO_CONTENT.into_response()
}

async fn owner(State(state): State<AppState>) -> impl IntoResponse {
    let stored = state.store.get().await;
    Json(OwnerResponse {
        owner_discord_id: stored.owner_discord_id,
    })
}

async fn get_config(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(err) = state.store.refresh_from_disk_if_changed().await {
        warn!("GET /config disk refresh failed: {}", err);
    }
    let stored = state.store.get().await;

    let Some(requester) = requester_id(&headers, &query) else {
        info!("GET /config denied: missing requester id");
        return (
            StatusCode::UNAUTHORIZED,
            Json(ErrorResponse {
                error: "missing requester id".to_string(),
            }),
        )
            .into_response();
    };

    if requester != stored.owner_discord_id && !stored.allowed_editors.contains(&requester) {
        info!("GET /config denied for requester {}", requester);
        return (
            StatusCode::FORBIDDEN,
            Json(ErrorResponse {
                error: "requester is not allowed to read config".to_string(),
            }),
        )
            .into_response();
    };

    info!("GET /config success for requester {}", requester);
    Json(stored.config).into_response()
}

async fn put_config(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ConfigPayload>,
) -> impl IntoResponse {
    let Some(requester_id) = requester_header(&headers) else {
        info!("PUT /config denied: missing x-discord-user-id");
        return (
            StatusCode::UNAUTHORIZED,
            Json(ErrorResponse {
                error: "missing x-discord-user-id header".to_string(),
            }),
        )
            .into_response();
    };

    if let Err(err) = payload.config.validate() {
        info!(
            "PUT /config rejected for requester {}: {}",
            requester_id, err
        );
        return (StatusCode::BAD_REQUEST, Json(ErrorResponse { error: err })).into_response();
    }

    match state
        .store
        .update_config(&requester_id, payload.config, payload.expected_revision)
        .await
    {
        Ok(_) => {
            info!("PUT /config success for requester {}", requester_id);
            StatusCode::NO_CONTENT.into_response()
        }
        Err(err) => {
            info!("PUT /config denied for requester {}: {}", requester_id, err);
            let status = if err.to_string().contains("revision conflict") {
                StatusCode::CONFLICT
            } else {
                StatusCode::FORBIDDEN
            };
            (
                status,
                Json(ErrorResponse {
                    error: err.to_string(),
                }),
            )
                .into_response()
        }
    }
}

async fn get_allowed_editors(State(state): State<AppState>) -> impl IntoResponse {
    let mut editors = state
        .store
        .get()
        .await
        .allowed_editors
        .into_iter()
        .collect::<Vec<_>>();
    editors.sort();
    Json(AllowedEditorsResponse {
        allowed_editors: editors,
    })
}

async fn add_allowed_editor(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<EditorPayload>,
) -> impl IntoResponse {
    let Some(requester_id) = requester_header(&headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(ErrorResponse {
                error: "missing x-discord-user-id header".to_string(),
            }),
        )
            .into_response();
    };

    if !is_discord_id(&payload.editor_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ErrorResponse {
                error: "editor_id must be numeric".to_string(),
            }),
        )
            .into_response();
    }

    match state
        .store
        .add_editor(&requester_id, payload.editor_id)
        .await
    {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => (
            StatusCode::FORBIDDEN,
            Json(ErrorResponse {
                error: err.to_string(),
            }),
        )
            .into_response(),
    }
}

async fn remove_allowed_editor(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(editor_id): Path<String>,
) -> impl IntoResponse {
    let Some(requester_id) = requester_header(&headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(ErrorResponse {
                error: "missing x-discord-user-id header".to_string(),
            }),
        )
            .into_response();
    };

    match state.store.remove_editor(&requester_id, &editor_id).await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => (
            StatusCode::FORBIDDEN,
            Json(ErrorResponse {
                error: err.to_string(),
            }),
        )
            .into_response(),
    }
}

fn requester_header(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-discord-user-id")
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned)
}

async fn get_config_updates(
    State(state): State<AppState>,
    Query(query): Query<ConfigUpdateQuery>,
) -> impl IntoResponse {
    if !is_discord_id(&query.requester_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ErrorResponse {
                error: "requester_id must be numeric".to_string(),
            }),
        )
            .into_response();
    }
    let stored = state.store.get().await;
    if query.requester_id != stored.owner_discord_id
        && !stored.allowed_editors.contains(&query.requester_id)
    {
        return (
            StatusCode::FORBIDDEN,
            Json(ErrorResponse {
                error: "requester is not allowed to read config".to_string(),
            }),
        )
            .into_response();
    }
    let after_revision = query.after_revision.unwrap_or(0);
    let timeout_ms = query.timeout_ms.unwrap_or(20_000).clamp(1_000, 30_000);
    let wait_for = Duration::from_millis(timeout_ms);
    if let Some(updated) = state
        .store
        .wait_for_config_change(after_revision, wait_for)
        .await
    {
        return Json(ConfigUpdateResponse {
            revision: updated.revision,
            config: updated.config,
        })
        .into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

fn requester_id(headers: &HeaderMap, query: &HashMap<String, String>) -> Option<String> {
    requester_header(headers).or_else(|| query.get("requester_id").cloned())
}

fn discord_cors_layer() -> CorsLayer {
    let origins = [
        "https://discord.com".parse().expect("valid discord origin"),
        "https://ptb.discord.com"
            .parse()
            .expect("valid discord ptb origin"),
        "https://canary.discord.com"
            .parse()
            .expect("valid discord canary origin"),
    ];

    CorsLayer::new()
        .allow_origin(origins)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([CONTENT_TYPE, HeaderName::from_static("x-discord-user-id")])
}

/// Runs one relay bridge per relay URL and starts them over on the new relays whenever the URLs
/// change.
async fn run_relay_bridge_supervisor(
    store: ConfigStore,
    owner_discord_id: String,
    mut relay_urls: watch::Receiver<Vec<String>>,
    shared_token: Option<String>,
    loopback_port: u16,
) {
    loop {
        let urls = relay_urls.borrow_and_update().clone();
        if urls.is_empty() {
            warn!("relay bridge disabled: no relay URL set");
        }
        // Dropping the set at the end of this iteration stops its bridges.
        let mut bridges = tokio::task::JoinSet::new();
        for url in urls {
            info!("relay bridge enabled for {}", url);
            bridges.spawn(run_relay_bridge(
                store.clone(),
                owner_discord_id.clone(),
                url,
                shared_token.clone(),
                loopback_port,
            ));
        }
        if relay_urls.changed().await.is_err() {
            return;
        }
    }
}

async fn run_relay_bridge(
    store: ConfigStore,
    owner_discord_id: String,
    relay_base_url: String,
    shared_token: Option<String>,
    loopback_port: u16,
) {
    let client = reqwest::Client::new();
    let register_url = format!("{relay_base_url}/register");
    let health_url = format!("{relay_base_url}/health");
    let requests_url = format!("{relay_base_url}/users/{owner_discord_id}/desktop/requests");
    let responses_url = format!("{relay_base_url}/users/{owner_discord_id}/desktop/responses");
    let mut registered = false;
    let mut next_health_probe = Instant::now();

    loop {
        if !registered {
            match register_relay_peer(
                &client,
                &register_url,
                &owner_discord_id,
                loopback_port,
                shared_token.as_deref(),
            )
            .await
            {
                Ok(()) => {
                    registered = true;
                    next_health_probe = Instant::now();
                    info!(
                        "registered loopback relay peer for owner {}",
                        owner_discord_id
                    );
                }
                Err(err) => {
                    if Instant::now() >= next_health_probe {
                        let health = probe_relay_health(&client, &health_url).await;
                        warn!(
                            "relay registration failed: {}; relay health probe: {}",
                            err, health
                        );
                        next_health_probe = Instant::now() + Duration::from_secs(15);
                    } else {
                        warn!("relay registration failed: {}", err);
                    }
                    sleep(Duration::from_secs(3)).await;
                    continue;
                }
            }

            async fn probe_relay_health(client: &reqwest::Client, health_url: &str) -> String {
                match client.get(health_url).send().await {
                    Ok(response) => {
                        let status = response.status();
                        if status.is_success() {
                            "reachable".to_string()
                        } else {
                            format!("status {}", status)
                        }
                    }
                    Err(err) => format!("request error: {err}"),
                }
            }
        }

        let requests = match pull_relay_desktop_requests(
            &client,
            &requests_url,
            shared_token.as_deref(),
        )
        .await
        {
            Ok(requests) => requests,
            Err(PullRequestsError::NotFound) => {
                warn!("relay peer missing; re-registering");
                registered = false;
                sleep(Duration::from_secs(1)).await;
                continue;
            }
            Err(PullRequestsError::Other(err)) => {
                warn!("relay desktop request pull failed: {}", err);
                sleep(Duration::from_secs(2)).await;
                continue;
            }
        };

        if requests.is_empty() {
            continue;
        }

        for request in requests {
            let response =
                execute_desktop_command(&store, &owner_discord_id, request.command).await;
            if let Err(err) = push_desktop_command_response(
                &client,
                &responses_url,
                shared_token.as_deref(),
                RelayDesktopCommandResponsePayload {
                    request_id: request.request_id,
                    status: response.0.as_u16(),
                    body: response.1,
                    error: response.2,
                },
            )
            .await
            {
                error!("failed pushing desktop command response: {}", err);
            }
        }
    }
}

async fn register_relay_peer(
    client: &reqwest::Client,
    register_url: &str,
    owner_discord_id: &str,
    loopback_port: u16,
    shared_token: Option<&str>,
) -> Result<()> {
    let payload = RegisterRelayPeerPayload {
        owner_id: owner_discord_id.to_string(),
        base_url: format!("http://127.0.0.1:{loopback_port}"),
        shared_token: shared_token.map(ToOwned::to_owned),
        device_type: Some("pc".to_string()),
    };
    client
        .post(register_url)
        .json(&payload)
        .send()
        .await?
        .error_for_status()?;
    Ok(())
}

enum PullRequestsError {
    NotFound,
    Other(anyhow::Error),
}

async fn pull_relay_desktop_requests(
    client: &reqwest::Client,
    requests_url: &str,
    shared_token: Option<&str>,
) -> Result<Vec<RelayDesktopQueuedRequest>, PullRequestsError> {
    let mut request = client.get(requests_url).query(&[("wait_seconds", 20_u64)]);
    if let Some(token) = shared_token {
        request = request.header("x-loopback-token", token);
    }
    let response = request
        .send()
        .await
        .map_err(|err| PullRequestsError::Other(err.into()))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(PullRequestsError::NotFound);
    }
    let response = response
        .error_for_status()
        .map_err(|err| PullRequestsError::Other(err.into()))?;
    let payload = response
        .json::<RelayDesktopRequestsResponse>()
        .await
        .map_err(|err| PullRequestsError::Other(err.into()))?;
    Ok(payload.requests)
}

async fn push_desktop_command_response(
    client: &reqwest::Client,
    responses_url: &str,
    shared_token: Option<&str>,
    payload: RelayDesktopCommandResponsePayload,
) -> Result<()> {
    let mut request = client.post(responses_url).json(&payload);
    if let Some(token) = shared_token {
        request = request.header("x-loopback-token", token);
    }
    request.send().await?.error_for_status()?;
    Ok(())
}

async fn execute_desktop_command(
    store: &ConfigStore,
    owner_discord_id: &str,
    command: RelayDesktopCommand,
) -> (StatusCode, Option<Value>, Option<String>) {
    match command {
        RelayDesktopCommand::ReadConfig { requester_id } => {
            let stored = store.get().await;
            if requester_id != stored.owner_discord_id
                && !stored.allowed_editors.contains(&requester_id)
            {
                return (
                    StatusCode::FORBIDDEN,
                    None,
                    Some("requester is not allowed to read config".to_string()),
                );
            }
            match serde_json::to_value(stored.config) {
                Ok(config) => (StatusCode::OK, Some(config), None),
                Err(err) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    None,
                    Some(format!("failed to serialize config: {err}")),
                ),
            }
        }
        RelayDesktopCommand::PutConfig {
            editor_id,
            config,
            expected_revision,
        } => {
            let parsed = match serde_json::from_value::<LocalConfig>(config) {
                Ok(config) => config,
                Err(err) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        None,
                        Some(format!("invalid config payload: {err}")),
                    );
                }
            };
            if let Err(err) = parsed.validate() {
                return (StatusCode::BAD_REQUEST, None, Some(err));
            }
            match store
                .update_config(&editor_id, parsed, expected_revision)
                .await
            {
                Ok(()) => (StatusCode::NO_CONTENT, None, None),
                Err(err) => {
                    if err.to_string().contains("revision conflict") {
                        (StatusCode::CONFLICT, None, Some(err.to_string()))
                    } else {
                        (StatusCode::FORBIDDEN, None, Some(err.to_string()))
                    }
                }
            }
        }
        RelayDesktopCommand::AddAllowedEditor {
            owner_id,
            editor_id,
        } => {
            if owner_id != owner_discord_id {
                return (
                    StatusCode::FORBIDDEN,
                    None,
                    Some("owner_id does not match this loopback owner".to_string()),
                );
            }
            if !is_discord_id(&editor_id) {
                return (
                    StatusCode::BAD_REQUEST,
                    None,
                    Some("editor_id must be numeric".to_string()),
                );
            }
            match store.add_editor(&owner_id, editor_id).await {
                Ok(()) => (StatusCode::NO_CONTENT, None, None),
                Err(err) => (StatusCode::FORBIDDEN, None, Some(err.to_string())),
            }
        }
        RelayDesktopCommand::RemoveAllowedEditor {
            owner_id,
            editor_id,
        } => {
            if owner_id != owner_discord_id {
                return (
                    StatusCode::FORBIDDEN,
                    None,
                    Some("owner_id does not match this loopback owner".to_string()),
                );
            }
            if !is_discord_id(&editor_id) {
                return (
                    StatusCode::BAD_REQUEST,
                    None,
                    Some("editor_id must be numeric".to_string()),
                );
            }
            match store.remove_editor(&owner_id, &editor_id).await {
                Ok(()) => (StatusCode::NO_CONTENT, None, None),
                Err(err) => (StatusCode::FORBIDDEN, None, Some(err.to_string())),
            }
        }
        RelayDesktopCommand::ReadAllowedEditors { requester_id } => {
            let stored = store.get().await;
            if requester_id != stored.owner_discord_id {
                return (
                    StatusCode::FORBIDDEN,
                    None,
                    Some("only owner can read allowed editors".to_string()),
                );
            }
            let mut allowed = stored.allowed_editors.into_iter().collect::<Vec<_>>();
            allowed.sort();
            (
                StatusCode::OK,
                Some(serde_json::json!({ "allowed_editors": allowed })),
                None,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use tempfile::tempdir;

    #[test]
    fn normalize_relay_url_accepts_http_urls_only() {
        assert_eq!(
            normalize_relay_url(" https://example.org/ki-relay/ ").as_deref(),
            Some("https://example.org/ki-relay")
        );
        assert_eq!(
            normalize_relay_url("http://127.0.0.1:46001").as_deref(),
            Some("http://127.0.0.1:46001")
        );
        assert_eq!(normalize_relay_url("example.org"), None);
        assert_eq!(normalize_relay_url("file:///etc/passwd"), None);
        assert_eq!(normalize_relay_url(""), None);
    }

    #[test]
    fn parse_relay_list_reads_one_or_more_urls() {
        assert_eq!(
            parse_relay_list("https://a.example/ki-relay/\n"),
            Some(vec!["https://a.example/ki-relay".to_string()])
        );
        assert_eq!(
            parse_relay_list(" https://a.example, http://127.0.0.1:46001\nhttps://a.example/ "),
            Some(vec!["https://a.example".to_string(), "http://127.0.0.1:46001".to_string()])
        );
        assert_eq!(parse_relay_list("https://a.example example.org"), None);
        assert_eq!(parse_relay_list(" \n"), None);
    }

    #[tokio::test]
    async fn put_relay_lets_only_the_owner_switch_and_saves_the_choice() {
        let dir = tempdir().unwrap();
        let config_path = dir.path().join("config.json");
        let store = ConfigStore::load_or_create(config_path.clone(), "1".to_string())
            .await
            .unwrap();
        let (sender, mut changes) = watch::channel(vec!["https://old.example".to_string()]);
        changes.borrow_and_update();
        let state = AppState {
            store,
            relay: RelaySetting {
                urls: Arc::new(sender),
                file: relay_setting_path(&config_path),
            },
        };
        let put = |requester: Option<&str>, payload: Value| {
            let mut headers = HeaderMap::new();
            if let Some(requester) = requester {
                headers.insert("x-discord-user-id", HeaderValue::from_str(requester).unwrap());
            }
            let payload: RelayPayload = serde_json::from_value(payload).unwrap();
            let state = state.clone();
            async move { put_relay(State(state), headers, Json(payload)).await.into_response().status() }
        };
        let urls = |urls: &[&str]| serde_json::json!({ "relay_urls": urls });

        assert_eq!(put(None, urls(&["https://new.example"])).await, StatusCode::UNAUTHORIZED);
        assert_eq!(put(Some("2"), urls(&["https://new.example"])).await, StatusCode::FORBIDDEN);
        assert_eq!(put(Some("1"), urls(&["https://new.example", "not a url"])).await, StatusCode::BAD_REQUEST);
        assert_eq!(put(Some("1"), urls(&[])).await, StatusCode::BAD_REQUEST);
        assert!(!changes.has_changed().unwrap(), "rejected requests change nothing");

        assert_eq!(
            put(Some("1"), urls(&["https://new.example/ki-relay/", "https://other.example"])).await,
            StatusCode::NO_CONTENT
        );
        assert!(changes.has_changed().unwrap());
        let expected = vec!["https://new.example/ki-relay".to_string(), "https://other.example".to_string()];
        assert_eq!(*changes.borrow_and_update(), expected);
        let saved = std::fs::read_to_string(dir.path().join("relay-url.txt")).unwrap();
        assert_eq!(parse_relay_list(&saved), Some(expected));

        assert_eq!(
            put(Some("1"), urls(&["https://new.example/ki-relay", "https://other.example/"])).await,
            StatusCode::NO_CONTENT
        );
        assert!(!changes.has_changed().unwrap(), "the same relays again don't restart the bridges");

        assert_eq!(
            put(Some("1"), serde_json::json!({ "relay_url": "https://legacy.example" })).await,
            StatusCode::NO_CONTENT
        );
        assert_eq!(*changes.borrow_and_update(), vec!["https://legacy.example".to_string()], "older plugins still switch");
    }
}
