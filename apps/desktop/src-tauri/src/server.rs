//! Serves the same commands the Tauri webview invokes over HTTP so a browser can drive the app.

use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, MethodRouter},
    Json, Router,
};
use futures_util::{FutureExt, StreamExt};
use serde::Deserialize;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::SystemTime,
};
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::ReceiverStream;
use tower_http::compression::{
    predicate::{NotForContentType, Predicate, SizeAbove},
    CompressionLayer,
};

use crate::{
    IpcCommand,
    pairing::{self, Pairing},
    projects::{
        directory_listing, open_repository_at, project_at, project_with_id,
        remove_sidebar_project_at, sidebar_project_list,
    },
    graph::{walk_commit_graph_page, GraphWindowComplete},
};

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

fn asset(path: &str) -> Option<&'static [u8]> {
    ASSETS
        .iter()
        .find(|(name, _)| *name == path)
        .map(|(_, contents)| *contents)
}

const TOKEN_COOKIE: &str = "git_nav_token";

#[derive(Clone)]
pub(crate) struct Options {
    pub host: IpAddr,
    pub port: u16,
    pub token: Option<String>,
    pub public_url: Option<String>,
}

struct ServerState {
    token: Option<String>,
    pairing: Option<Pairing>,
}

/// `Err(String)` from a command becomes a 500 whose body is the message, matching `invoke`'s reject.
pub(crate) struct CommandError(String);

impl IntoResponse for CommandError {
    fn into_response(self) -> Response {
        (StatusCode::INTERNAL_SERVER_ERROR, self.0).into_response()
    }
}

impl From<String> for CommandError {
    fn from(message: String) -> Self {
        Self(message)
    }
}

pub(crate) type CommandResult = Result<Json<Value>, CommandError>;

pub(crate) fn ok<T: serde::Serialize>(value: T) -> CommandResult {
    Ok(Json(serde_json::to_value(value).map_err(|error| CommandError(error.to_string()))?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PathArg<T> {
    path: T,
}

/// Git work is blocking, so each command runs on the blocking pool rather than stalling the runtime.
pub(crate) async fn blocking<T, F>(task: F) -> Result<T, CommandError>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| CommandError(error.to_string()))?
        .map_err(CommandError)
}

/// Whether a command is reachable over HTTP. The match is exhaustive over every declared command,
/// so adding one without deciding how the browser reaches it is a compile error rather than a 405.
enum Exposure {
    Api(MethodRouter<Arc<ServerState>>),
    /// Acts on the machine running the app, so it has no meaning for a remote browser.
    DesktopOnly,
}

fn exposure(command: &IpcCommand) -> Exposure {
    match command {
        IpcCommand::sidebar_projects => Exposure::Api(post(sidebar_projects)),
        IpcCommand::remove_sidebar_project => Exposure::Api(post(remove_sidebar_project)),
        IpcCommand::open_repository => Exposure::Api(post(open_repository)),
        IpcCommand::new_window | IpcCommand::choose_repository | IpcCommand::zoom => {
            Exposure::DesktopOnly
        }
        IpcCommand::open_repository_in_new_window
        | IpcCommand::window_session
        | IpcCommand::save_window_project
        | IpcCommand::clear_window_project
        | IpcCommand::take_opened_repositories => Exposure::DesktopOnly,
        IpcCommand::update_command => Exposure::DesktopOnly,
        // A browser cannot put anything on the path of the machine it is reading.
        IpcCommand::command_line_link | IpcCommand::install_command_line_link => {
            Exposure::DesktopOnly
        }
        IpcCommand::open_worktree => Exposure::Api(post(crate::desktop::__http_open_worktree)),
        IpcCommand::open_url => Exposure::DesktopOnly,
        IpcCommand::project_snapshot => Exposure::Api(post(project_snapshot)),
        IpcCommand::project_by_id => Exposure::Api(post(project_by_id)),
        IpcCommand::project_icon => Exposure::Api(post(crate::project_icons::__http_project_icon)),
        IpcCommand::stream_commit_graph => Exposure::Api(get(stream_commit_graph)),
        IpcCommand::repository_fingerprint => Exposure::Api(post(crate::graph::__http_repository_fingerprint)),
        IpcCommand::branch_sync => Exposure::Api(post(crate::worktrees::__http_branch_sync)),
        IpcCommand::worktree_status => Exposure::Api(post(crate::worktrees::__http_worktree_status)),
        IpcCommand::inferred_squash_merge_edges => Exposure::Api(post(crate::cleanup::__http_inferred_squash_merge_edges)),
        IpcCommand::branch_pull_requests => Exposure::Api(post(crate::pull_requests::__http_branch_pull_requests)),
        IpcCommand::watch_repository => Exposure::Api(post(__http_watch_repository)),
        IpcCommand::unwatch_repository => Exposure::Api(post(crate::sync::__http_unwatch_repository)),
        IpcCommand::refresh_repository => Exposure::Api(post(__http_refresh_repository)),
        IpcCommand::squashed_branch_candidates => Exposure::Api(post(crate::cleanup::__http_squashed_branch_candidates)),
        IpcCommand::preview_cleanup_candidates => Exposure::Api(post(crate::cleanup::__http_preview_cleanup_candidates)),
        IpcCommand::delete_squashed_branches => Exposure::Api(post(crate::cleanup::__http_delete_squashed_branches)),
        IpcCommand::preview_fast_forward_candidates => Exposure::Api(post(crate::fast_forward::__http_preview_fast_forward_candidates)),
        IpcCommand::fast_forward_merged_branches => Exposure::Api(post(crate::fast_forward::__http_fast_forward_merged_branches)),
        IpcCommand::delete_branch => Exposure::Api(post(crate::operations::__http_delete_branch)),
        IpcCommand::compare_refs => Exposure::Api(post(crate::compare::__http_compare_refs)),
        IpcCommand::viewed_files => Exposure::Api(post(crate::compare::__http_viewed_files)),
        IpcCommand::set_file_viewed => Exposure::Api(post(crate::compare::__http_set_file_viewed)),
        IpcCommand::reference_picker_commits => Exposure::Api(post(crate::references::__http_reference_picker_commits)),
        IpcCommand::repository_references => Exposure::Api(post(crate::references::__http_repository_references)),
        IpcCommand::resolve_revision => Exposure::Api(post(crate::references::__http_resolve_revision)),
        IpcCommand::select_branch_range => Exposure::Api(post(crate::compare::__http_select_branch_range)),
        IpcCommand::diff_file => Exposure::Api(post(crate::diff::__http_diff_file)),
        IpcCommand::predict_rebase_conflicts => Exposure::Api(post(crate::conflicts::__http_predict_rebase_conflicts)),
        IpcCommand::predict_cherry_pick_conflicts => Exposure::Api(post(crate::conflicts::__http_predict_cherry_pick_conflicts)),
        IpcCommand::branch_operation_state => Exposure::Api(post(crate::worktrees::__http_branch_operation_state)),
        IpcCommand::repository_state => Exposure::Api(post(crate::worktrees::__http_repository_state)),
        IpcCommand::set_repository_default_branch => Exposure::Api(post(crate::git::__http_set_repository_default_branch)),
        IpcCommand::merge_base => Exposure::Api(post(crate::compare::__http_merge_base)),
        IpcCommand::rebase_onto => Exposure::Api(post(crate::operations::__http_rebase_onto)),
        IpcCommand::checkout_ref => Exposure::Api(post(crate::operations::__http_checkout_ref)),
        IpcCommand::push_ref => Exposure::Api(post(crate::operations::__http_push_ref)),
        IpcCommand::pull_branch => Exposure::Api(post(crate::operations::__http_pull_branch)),
        IpcCommand::merge_ref => Exposure::Api(post(crate::operations::__http_merge_ref)),
        IpcCommand::predict_merge_conflicts => Exposure::Api(post(crate::conflicts::__http_predict_merge_conflicts)),
        IpcCommand::predict_revert_conflicts => Exposure::Api(post(crate::conflicts::__http_predict_revert_conflicts)),
        IpcCommand::create_branch => Exposure::Api(post(crate::operations::__http_create_branch)),
        IpcCommand::rename_branch => Exposure::Api(post(crate::operations::__http_rename_branch)),
        IpcCommand::create_tag => Exposure::Api(post(crate::operations::__http_create_tag)),
        IpcCommand::delete_tag => Exposure::Api(post(crate::operations::__http_delete_tag)),
        IpcCommand::cherry_pick_range => Exposure::Api(post(crate::operations::__http_cherry_pick_range)),
        IpcCommand::revert_range => Exposure::Api(post(crate::operations::__http_revert_range)),
        IpcCommand::reset_branch => Exposure::Api(post(crate::operations::__http_reset_branch)),
        IpcCommand::stash_list => Exposure::Api(post(crate::stash::__http_stash_list)),
        IpcCommand::commit_details => Exposure::Api(post(crate::graph::__http_commit_details)),
        IpcCommand::ref_divergence => Exposure::Api(post(crate::graph::__http_ref_divergence)),
        IpcCommand::tag_details => Exposure::Api(post(crate::graph::__http_tag_details)),
        IpcCommand::diff_stat => Exposure::Api(post(crate::diff::__http_diff_stat)),
        IpcCommand::stash_changes => Exposure::Api(post(crate::stash::__http_stash_changes)),
        IpcCommand::stash_action => Exposure::Api(post(crate::stash::__http_stash_action)),
        IpcCommand::undo_ref_updates => Exposure::Api(post(crate::operations::__http_undo_ref_updates)),
        IpcCommand::working_tree => Exposure::Api(post(crate::working_tree::__http_working_tree)),
        IpcCommand::working_tree_fingerprint => Exposure::Api(post(crate::working_tree::__http_working_tree_fingerprint)),
        IpcCommand::stage_files => Exposure::Api(post(crate::working_tree::__http_stage_files)),
        IpcCommand::unstage_files => Exposure::Api(post(crate::working_tree::__http_unstage_files)),
        IpcCommand::commit_changes => Exposure::Api(post(crate::working_tree::__http_commit_changes)),
        IpcCommand::settings => Exposure::Api(post(settings)),
        IpcCommand::set_setting => Exposure::Api(post(set_setting)),
        IpcCommand::project_layout => Exposure::Api(post(project_layout)),
        IpcCommand::save_project_layout => Exposure::Api(post(save_project_layout)),
        IpcCommand::start_sharing
        | IpcCommand::stop_sharing
        | IpcCommand::sharing_state
        | IpcCommand::rotate_sharing_token
        | IpcCommand::create_pairing_code
        | IpcCommand::update_sharing_setting
        | IpcCommand::set_autostart
        | IpcCommand::autostart_enabled => {
            Exposure::DesktopOnly
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct SharingState {
    pub sharing: bool,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub entry_urls: Vec<String>,
    #[serde(default)]
    pub pairing: bool,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairingCodeView {
    code: String,
    expires_in_seconds: u64,
}

pub(crate) struct RunningServer {
    options: Options,
    state: SharingState,
    shared: Arc<ServerState>,
    shutdown: Option<oneshot::Sender<()>>,
    released: Option<std::sync::mpsc::Receiver<()>>,
}

impl RunningServer {
    pub(crate) fn options(&self) -> &Options {
        &self.options
    }

    pub(crate) fn state(&self) -> SharingState {
        self.state.clone()
    }

    pub(crate) fn create_pairing_code(&self) -> Result<PairingCodeView, String> {
        let Some(pairing) = &self.shared.pairing else {
            return Err("Sharing runs without a token, so devices can open it without pairing.".to_string());
        };
        Ok(PairingCodeView {
            code: pairing.create(SystemTime::now())?,
            expires_in_seconds: pairing::LIFETIME.as_secs(),
        })
    }

    /// Waits for the listener socket to close, reporting whether it did. A false return leaves the
    /// port bound; the kernel can still refuse a rebind for a few milliseconds after a true one.
    #[must_use]
    pub(crate) fn stop(mut self) -> bool {
        if let Some(pairing) = &self.shared.pairing {
            pairing.discard();
        }
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        let Some(released) = self.released.take() else {
            return true;
        };
        // A disconnect means the server task ended without ever serving, which drops the listener
        // just the same.
        !matches!(
            released.recv_timeout(std::time::Duration::from_secs(5)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        )
    }
}

/// Signals when the listener has actually closed. Axum drops the listener as soon as the graceful
/// shutdown signal fires, so the port frees before in-flight connections finish draining.
struct WatchedListener {
    listener: Option<tokio::net::TcpListener>,
    released: std::sync::mpsc::Sender<()>,
}

impl Drop for WatchedListener {
    fn drop(&mut self) {
        self.listener.take();
        let _ = self.released.send(());
    }
}

impl axum::serve::Listener for WatchedListener {
    type Io = tokio::net::TcpStream;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        let listener = self.listener.as_mut().expect("listener is only taken on drop");
        axum::serve::Listener::accept(listener).await
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.listener.as_ref().expect("listener is only taken on drop").local_addr()
    }
}

struct BoundServer {
    options: Options,
    state: SharingState,
    shared: Arc<ServerState>,
    listener: std::net::TcpListener,
    router: Router,
}

// Binding synchronously lets the single-instance callback start a server from inside the async
// runtime, where block_on panics.
fn bind(options: Options, pairing: Option<Pairing>) -> Result<BoundServer, String> {
    // The assets are embedded from a frontend build that a bare `cargo test` never runs, and the
    // tests that bind a server are about the listener rather than what it serves.
    if !cfg!(test) && asset("index.html").is_none() {
        return Err("The web assets are missing. Build the frontend before serving.".to_string());
    }

    let shared = Arc::new(ServerState {
        token: options.token.clone(),
        pairing: pairing.filter(|_| options.token.is_some()),
    });

    // Only the browser needs a folder picker; the desktop app uses the native dialog.
    let mut api = Router::new()
        .route("/list_directory", post(__http_list_directory))
        // The desktop app reaches the same images through its own URI scheme.
        .route("/diff_image/{token}", get(diff_image))
        .route("/session", get(session))
        .route("/pair", post(pair));
    for command in IpcCommand::ALL {
        if let Exposure::Api(route) = exposure(command) {
            api = api.route(&format!("/{}", command.name()), route);
        }
    }

    let router = Router::new()
        .nest("/api", api)
        .fallback(get(static_asset))
        .layer(middleware::from_fn_with_state(shared.clone(), authenticate))
        // The default predicate skips SSE, but the commit graph stream is the payload that most
        // needs compressing: it gzips roughly ten to one.
        .layer(CompressionLayer::new().compress_when(
            SizeAbove::new(512)
                .and(NotForContentType::GRPC)
                .and(NotForContentType::IMAGES),
        ))
        .with_state(shared.clone());

    let address = SocketAddr::new(options.host, options.port);
    let listener = std::net::TcpListener::bind(address).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AddrInUse {
            format!("Port {} is already in use.", options.port)
        } else {
            format!("Could not bind port {}: {error}", options.port)
        }
    })?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let state = SharingState {
        sharing: true,
        host: Some(address.ip().to_string()),
        port: Some(address.port()),
        entry_urls: entry_urls(&address, options.token.as_deref(), options.public_url.as_deref()),
        pairing: shared.pairing.is_some(),
    };
    Ok(BoundServer {
        options,
        state,
        shared,
        listener,
        router,
    })
}

pub(crate) fn start(
    options: Options,
    on_pairing_change: impl Fn(Option<&str>) + Send + Sync + 'static,
) -> Result<RunningServer, String> {
    let BoundServer { options, state, shared, listener, router } =
        bind(options, Some(Pairing::new(on_pairing_change)))?;
    let (shutdown, stopped) = oneshot::channel();
    let (released_sender, released) = std::sync::mpsc::channel();
    let stopped = async { let _ = stopped.await; }.shared();
    tauri::async_runtime::spawn(async move {
        let result = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => {
                let listener = WatchedListener { listener: Some(listener), released: released_sender };
                let server = axum::serve(listener, router).with_graceful_shutdown(stopped.clone());
                tokio::select! {
                    result = server => result.map_err(|error| error.to_string()),
                    _ = async move {
                        stopped.await;
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    } => {
                        log::warn!("Git Nav sharing server did not shut down within five seconds.");
                        Ok(())
                    }
                }
            }
            Err(error) => Err(error.to_string()),
        };
        if let Err(error) = result {
            log::error!("Git Nav sharing server stopped unexpectedly: {error}");
        }
    });
    Ok(RunningServer { options, state, shared, shutdown: Some(shutdown), released: Some(released) })
}

pub async fn serve(options: Options) -> Result<(), String> {
    let BoundServer { state, listener, router, .. } = bind(options, None)?;
    for url in &state.entry_urls {
        println!("Git Nav is serving at {url}");
    }
    if state.host.as_deref() == Some("127.0.0.1") {
        println!("Pass --host 0.0.0.0 to reach it from other devices on your network.");
    }
    let listener = tokio::net::TcpListener::from_std(listener).map_err(|error| error.to_string())?;
    axum::serve(listener, router)
        .await
        .map_err(|error| error.to_string())
}

fn entry_urls(
    address: &SocketAddr,
    token: Option<&str>,
    public_url: Option<&str>,
) -> Vec<String> {
    if let Some(public_url) = public_url {
        if let Some(public_url) = public_entry_url(public_url) {
            return vec![append_token(public_url, token)];
        }
        eprintln!("Ignoring invalid serve.publicUrl: {public_url}");
    }

    let addresses = match address.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => local_addresses()
            .into_iter()
            .map(IpAddr::V4)
            .collect(),
        ip => vec![ip],
    };
    let addresses = if addresses.is_empty() {
        vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]
    } else {
        addresses
    };
    addresses
        .into_iter()
        .map(|ip| append_token(format!("http://{}", SocketAddr::new(ip, address.port())), token))
        .collect()
}

pub(crate) fn public_entry_url(value: &str) -> Option<String> {
    let mut url = url::Url::parse(value).ok()?;
    if url.host_str().is_none() || !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Some(url.to_string().trim_end_matches('/').to_string())
}

fn append_token(base: String, token: Option<&str>) -> String {
    if let Some(token) = token {
        match url::Url::parse(&base) {
            Ok(mut url) => {
                url.query_pairs_mut().append_pair("token", token);
                url.to_string()
            }
            Err(error) => {
                eprintln!("Could not add the token to server entry URL {base}: {error}");
                base
            }
        }
    } else {
        base
    }
}

pub(crate) fn local_addresses() -> Vec<Ipv4Addr> {
    let addresses = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|interface| interface.ip());
    non_loopback_ipv4_addresses(addresses, primary_local_address())
}

fn non_loopback_ipv4_addresses(
    addresses: impl IntoIterator<Item = IpAddr>,
    primary: Option<Ipv4Addr>,
) -> Vec<Ipv4Addr> {
    let mut addresses = addresses
        .into_iter()
        .filter_map(|address| match address {
            IpAddr::V4(address) if !address.is_loopback() && !address.is_unspecified() => Some(address),
            _ => None,
        })
        .collect();
    order_local_addresses(&mut addresses, primary);
    addresses
}

fn order_local_addresses(addresses: &mut Vec<Ipv4Addr>, primary: Option<Ipv4Addr>) {
    addresses.sort_unstable();
    addresses.dedup();
    if let Some(primary) = primary {
        if let Some(index) = addresses.iter().position(|address| *address == primary) {
            addresses.swap(0, index);
        }
    }
}

fn primary_local_address() -> Option<Ipv4Addr> {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("192.168.0.1:80")?;
            socket.local_addr()
        })
        .ok()
        .and_then(|address| match address.ip() {
            IpAddr::V4(address) if !address.is_loopback() => Some(address),
            _ => None,
        })
}

fn cookie_token(request: &Request) -> Option<String> {
    request
        .headers()
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == TOKEN_COOKIE)
        .map(|(_, value)| value.to_string())
}

fn query_token(request: &Request) -> Option<String> {
    let query = request.uri().query()?;
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(name, _)| name == "token")
        .map(|(_, value)| value.into_owned())
}

fn is_authenticated(state: &ServerState, request: &Request) -> bool {
    match state.token.as_deref() {
        Some(expected) => cookie_token(request).as_deref() == Some(expected),
        None => true,
    }
}

fn requires_token(path: &str) -> bool {
    path.starts_with("/api/") && !matches!(path, "/api/session" | "/api/pair")
}

/// Accepts `?token=` once and pins it to a cookie so `EventSource`, which cannot set headers, works.
async fn authenticate(
    State(state): State<Arc<ServerState>>,
    request: Request,
    next: Next,
) -> Response {
    let Some(expected) = state.token.clone() else {
        return next.run(request).await;
    };

    if is_authenticated(&state, &request) {
        return next.run(request).await;
    }

    if query_token(&request).as_deref() == Some(expected.as_str()) {
        let secure = request_is_https(request.headers());
        let mut response = next.run(request).await;
        if let Ok(cookie) = HeaderValue::from_str(&auth_cookie(&expected, secure)) {
            response.headers_mut().insert(header::SET_COOKIE, cookie);
        }
        return response;
    }

    if !requires_token(request.uri().path()) {
        return next.run(request).await;
    }

    (StatusCode::UNAUTHORIZED, "Add ?token=… to the URL to open Git Nav.").into_response()
}

async fn session(State(state): State<Arc<ServerState>>, request: Request) -> Json<Value> {
    Json(json!({
        "authenticated": is_authenticated(&state, &request),
        "pairing": state.pairing.is_some(),
    }))
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
}

// Cross-site pages cannot send a JSON body without a preflight this server never approves.
async fn pair(
    State(state): State<Arc<ServerState>>,
    headers: HeaderMap,
    Json(request): Json<PairRequest>,
) -> Response {
    let (Some(token), Some(pairing)) = (state.token.as_deref(), &state.pairing) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if !pairing.redeem(&request.code, SystemTime::now()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    if let Ok(cookie) = HeaderValue::from_str(&auth_cookie(token, request_is_https(&headers))) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

fn request_is_https(headers: &HeaderMap) -> bool {
    // TLS-terminating proxies set this header, so it is trusted to mark the auth cookie Secure.
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(',').any(|value| value.trim().eq_ignore_ascii_case("https")))
}

fn auth_cookie(token: &str, secure: bool) -> String {
    let secure = if secure { "; Secure" } else { "" };
    format!("{TOKEN_COOKIE}={token}; Path=/; SameSite=Lax; HttpOnly; Max-Age=31536000{secure}")
}

async fn static_asset(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let Some(contents) = asset(path) else {
        // Unknown paths fall through to the SPA so `/?repository=…` deep links load.
        return index_html();
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    (
        [
            (header::CONTENT_TYPE, mime.as_ref()),
            (header::CACHE_CONTROL, cache_control(path)),
        ],
        contents,
    )
        .into_response()
}

// Only Vite's build output under `assets/` carries a content hash in its file name.
fn cache_control(path: &str) -> &'static str {
    if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

fn index_html() -> Response {
    match asset("index.html") {
        Some(contents) => (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            contents,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, "Missing index.html").into_response(),
    }
}

async fn sidebar_projects() -> CommandResult {
    ok(blocking(sidebar_project_list).await?)
}

#[derive(Deserialize)]
struct ProjectArg {
    project: String,
}

async fn remove_sidebar_project(Json(args): Json<ProjectArg>) -> CommandResult {
    if args.project.is_empty() {
        return Err(CommandError("Choose a project to remove.".to_string()));
    }
    ok(blocking(move || remove_sidebar_project_at(&args.project, None)).await?)
}

async fn settings() -> CommandResult {
    let mut settings = crate::storage::load_settings()?;
    redact_network_sharing_settings(&mut settings);
    ok(settings)
}

fn redact_network_sharing_settings(settings: &mut BTreeMap<String, Value>) {
    settings.retain(|key, _| !key.starts_with("serve."));
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingArgs {
    key: String,
    value: Value,
}

async fn set_setting(Json(args): Json<SettingArgs>) -> Response {
    if args.key.starts_with("serve.") {
        return (
            StatusCode::FORBIDDEN,
            "Network sharing settings cannot be changed over HTTP. Change them on the machine running the server.",
        )
            .into_response();
    }
    match blocking(move || crate::storage::save_setting(args.key, args.value)).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => error.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectLayoutArgs {
    project: String,
    client_id: String,
}

async fn project_layout(Json(args): Json<ProjectLayoutArgs>) -> CommandResult {
    ok(blocking(move || crate::storage::load_project_layout(args.project, args.client_id)).await?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveProjectLayoutArgs {
    project: String,
    client_id: String,
    layout: Value,
}

async fn save_project_layout(Json(args): Json<SaveProjectLayoutArgs>) -> CommandResult {
    ok(
        blocking(move || {
            crate::storage::save_project_layout(args.project, args.client_id, args.layout)
        })
        .await?,
    )
}

async fn project_snapshot(Json(args): Json<PathArg<Option<String>>>) -> CommandResult {
    let path = args.path.unwrap_or_default();
    ok(project_at(&path)?)
}

async fn project_by_id(Json(args): Json<ProjectArg>) -> CommandResult {
    ok(blocking(move || project_with_id(&args.project)).await?)
}

async fn open_repository(Json(args): Json<PathArg<String>>) -> CommandResult {
    ok(open_repository_at(&args.path, None)?)
}

#[git_nav_macros::http_command]
fn watch_repository(repo_path: String, client_id: String, is_visible: bool) -> Result<crate::sync::SyncStatus, String> {
    crate::sync::watch(&repo_path, &client_id, is_visible, false)
}

#[git_nav_macros::http_command]
fn refresh_repository(repo_path: String, reason: crate::sync::SyncReason) -> Result<crate::sync::SyncStatus, String> {
    crate::sync::refresh(&repo_path, reason, false)
}

#[git_nav_macros::http_command]
fn list_directory(path: Option<String>) -> Result<crate::projects::DirectoryListing, String> {
    directory_listing(path.as_deref())
}

async fn diff_image(Path(token): Path<String>) -> Response {
    match tokio::task::spawn_blocking(move || crate::images::response(&token)).await {
        Ok(response) => response.map(Body::from),
        Err(error) => CommandError(error.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
pub(crate) struct GraphPageArgs {
    repo_path: String,
    offset: Option<usize>,
    limit: Option<usize>,
}

/// Streams commit batches as SSE, standing in for the Tauri `Channel` the desktop app uses.
async fn stream_commit_graph(Query(page): Query<GraphPageArgs>) -> Response {
    if page.limit == Some(0) {
        return (StatusCode::BAD_REQUEST, "limit must be a positive integer.").into_response();
    }

    let (sender, receiver) = mpsc::channel::<String>(4);
    tokio::task::spawn_blocking(move || {
        let result = walk_commit_graph_page(&page.repo_path, page.offset.unwrap_or(0), page.limit.unwrap_or(2_000), |batch| {
            let payload = serde_json::to_string(&batch).map_err(|error| error.to_string())?;
            sender
                .blocking_send(format!("event: batch\ndata: {payload}\n\n"))
                .map_err(|_| "The client disconnected.".to_string())
        });
        let closing = match result {
            Ok(has_more) => format!("event: done\ndata: {}\n\n", json!(GraphWindowComplete { has_more })),
            Err(error) => {
                let error = serde_json::to_string(&error).unwrap_or_else(|_| "\"\"".to_string());
                format!("event: failed\ndata: {error}\n\n")
            }
        };
        let _ = sender.blocking_send(closing);
    });

    let stream = ReceiverStream::new(receiver).map(Ok::<String, std::convert::Infallible>);

    (
        [
            (header::CONTENT_TYPE, "text/event-stream"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::CONNECTION, "keep-alive"),
        ],
        Body::from_stream(stream),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_state_from_an_instance_without_pairing_reads_as_not_pairing() {
        let state: SharingState = serde_json::from_str(
            r#"{"sharing":true,"host":"0.0.0.0","port":4321,"entryUrls":["http://10.0.0.4:4321/"]}"#,
        )
        .unwrap();

        assert!(state.sharing);
        assert!(!state.pairing);
    }

    #[test]
    fn local_addresses_are_deduplicated_and_put_the_primary_first() {
        let primary = Ipv4Addr::new(10, 0, 0, 4);
        let mut addresses = vec![
            Ipv4Addr::new(192, 168, 1, 3),
            primary,
            Ipv4Addr::new(192, 168, 1, 3),
        ];

        order_local_addresses(&mut addresses, Some(primary));

        assert_eq!(
            addresses,
            vec![primary, Ipv4Addr::new(192, 168, 1, 3)]
        );
    }

    #[test]
    fn address_enumeration_excludes_loopback_and_ipv6() {
        let addresses = non_loopback_ipv4_addresses(
            [
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                IpAddr::V6("::1".parse().unwrap()),
                IpAddr::V4(Ipv4Addr::new(192, 168, 1, 3)),
            ],
            None,
        );

        assert_eq!(addresses, vec![Ipv4Addr::new(192, 168, 1, 3)]);
    }

    #[test]
    fn public_url_replaces_the_listener_url() {
        let urls = entry_urls(
            &SocketAddr::from(([0, 0, 0, 0], 4300)),
            Some("secret"),
            Some("https://git-nav.example"),
        );

        assert_eq!(urls, vec!["https://git-nav.example/?token=secret"]);
    }

    #[test]
    fn entry_url_encodes_the_token() {
        let urls = entry_urls(
            &SocketAddr::from(([127, 0, 0, 1], 4300)),
            Some("a&b#c=d"),
            None,
        );
        let url = url::Url::parse(&urls[0]).unwrap();

        assert_eq!(
            url.query_pairs().find(|(key, _)| key == "token").unwrap().1,
            "a&b#c=d"
        );
    }

    #[test]
    fn ipv6_entry_url_is_bracketed() {
        let urls = entry_urls(
            &SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], 4300)),
            Some("secret"),
            None,
        );

        assert_eq!(urls, vec!["http://[::1]:4300/?token=secret"]);
    }

    #[test]
    fn ephemeral_port_keeps_the_requested_option_and_reports_the_bound_port() {
        let bound = bind(
            Options {
                host: IpAddr::V4(Ipv4Addr::LOCALHOST),
                port: 0,
                token: None,
                public_url: None,
            },
            Some(Pairing::new(|_| {})),
        )
        .unwrap();

        assert_eq!(bound.options.port, 0);
        assert!(bound.state.port.is_some_and(|port| port != 0));
    }

    fn local_options(port: u16) -> Options {
        Options {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port,
            token: None,
            public_url: None,
        }
    }

    #[test]
    fn stopping_waits_for_the_listener_to_close() {
        let server = start(local_options(0), |_| {}).unwrap();

        // Jam every runtime worker so the server task cannot close its listener promptly; a stop()
        // that gave up on the release instead of waiting for it would report false here.
        for _ in 0..64 {
            tauri::async_runtime::spawn(async {
                std::thread::sleep(std::time::Duration::from_millis(100));
            });
        }
        std::thread::sleep(std::time::Duration::from_millis(50));

        assert!(server.stop());
    }

    fn http_get(port: u16, path: &str) -> (String, Vec<u8>) {
        http(port, &format!("GET {path}"), "", "")
    }

    #[test]
    fn rejects_invalid_graph_page_arguments() {
        let server = start(local_options(0), |_| {}).unwrap();
        let port = server.state().port.unwrap();
        for query in ["offset=1", "repoPath=/repo&offset=-1", "repoPath=/repo&limit=bad", "repoPath=/repo&limit=0", "repoPath=/repo&offset=1&offset=2"] {
            let (head, _) = http_get(port, &format!("/api/stream_commit_graph?{query}"));
            assert!(head.starts_with("HTTP/1.1 400"), "{query}: {head}");
        }
        assert!(server.stop());
    }

    fn http(port: u16, request_line: &str, headers: &str, body: &str) -> (String, Vec<u8>) {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let request = format!(
            "{request_line} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        // A body arriving after the server already rejected the headers makes it reset the connection.
        stream.write_all(request.as_bytes()).unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).unwrap();
        let split = raw.windows(4).position(|window| window == b"\r\n\r\n").unwrap();
        (String::from_utf8_lossy(&raw[..split]).into_owned(), raw[split + 4..].to_vec())
    }

    #[test]
    fn serves_diff_images_by_token() {
        let (path, run) = crate::test_support::scratch_repository("served-image");
        std::fs::write(std::path::Path::new(&path).join("shot.png"), b"\x89PNG\0served").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "image"]);
        let token = crate::images::mint(crate::images::ImageSource {
            repo_path: path.clone(),
            revision: "HEAD".to_string(),
            path: "shot.png".to_string(),
            mime: "image/png",
        });
        let server = start(local_options(0), |_| {}).unwrap();
        let port = server.state().port.unwrap();

        let (head, body) = http_get(port, &format!("/api/diff_image/{token}"));
        let (missing, _) = http_get(port, "/api/diff_image/unknown");
        assert!(server.stop());
        crate::test_support::remove_scratch_repository(&path);

        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(head.to_ascii_lowercase().contains("content-type: image/png"), "{head}");
        assert_eq!(body, b"\x89PNG\0served");
        assert!(missing.starts_with("HTTP/1.1 404"), "{missing}");
    }

    fn token_options() -> Options {
        Options {
            token: Some("secret".to_string()),
            ..local_options(0)
        }
    }

    const JSON: &str = "Content-Type: application/json\r\n";

    fn pair_with(port: u16, headers: &str, code: &str) -> String {
        http(port, "POST /api/pair", headers, &format!(r#"{{"code":"{code}"}}"#)).0
    }

    fn session_at(port: u16, headers: &str) -> Value {
        let (head, body) = http(port, "GET /api/session", headers, "");
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        serde_json::from_slice(&body).unwrap()
    }

    #[test]
    fn only_the_api_needs_the_token() {
        let server = start(token_options(), |_| {}).unwrap();
        let port = server.state().port.unwrap();

        let (index, _) = http_get(port, "/");
        let (deep_link, _) = http_get(port, "/?repository=%2Fcode%2Fapp");
        let (manifest, _) = http_get(port, "/manifest.webmanifest");
        let (bundle, _) = http_get(port, "/assets/index-a1b2c3.js");
        let (api, _) = http(port, "POST /api/sidebar_projects", "Cookie: git_nav_token=old\r\n", "");
        let (image, _) = http_get(port, "/api/diff_image/unknown");
        assert!(server.stop());

        for head in [index, deep_link, manifest, bundle] {
            assert!(!head.starts_with("HTTP/1.1 401"), "{head}");
        }
        assert!(api.starts_with("HTTP/1.1 401"), "{api}");
        assert!(image.starts_with("HTTP/1.1 401"), "{image}");
    }

    #[test]
    fn the_sharing_link_pins_the_token_to_a_cookie() {
        let server = start(token_options(), |_| {}).unwrap();
        let port = server.state().port.unwrap();

        let (page, _) = http_get(port, "/?token=secret");
        let (wrong, _) = http_get(port, "/?token=other");
        assert!(server.stop());

        assert!(page.contains("git_nav_token=secret;"), "{page}");
        assert!(!wrong.to_ascii_lowercase().contains("set-cookie"), "{wrong}");
    }

    #[test]
    fn the_session_reports_sign_in_and_pairing() {
        let server = start(token_options(), |_| {}).unwrap();
        let port = server.state().port.unwrap();
        let signed_out = session_at(port, "Cookie: git_nav_token=old\r\n");
        let signed_in = session_at(port, "Cookie: git_nav_token=secret\r\n");
        assert!(server.state().pairing);
        assert!(server.stop());

        let open = start(local_options(0), |_| {}).unwrap();
        let open_session = session_at(open.state().port.unwrap(), "");
        assert!(!open.state().pairing);
        assert!(open.stop());

        assert_eq!(signed_out, json!({ "authenticated": false, "pairing": true }));
        assert_eq!(signed_in, json!({ "authenticated": true, "pairing": true }));
        assert_eq!(open_session, json!({ "authenticated": true, "pairing": false }));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn foreground_servers_do_not_offer_pairing() {
        let BoundServer { state, listener, router, .. } = bind(token_options(), None).unwrap();
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await });
        let port = state.port.unwrap();

        let (session, paired) = tokio::task::spawn_blocking(move || {
            (session_at(port, ""), pair_with(port, JSON, "ABC234"))
        })
        .await
        .unwrap();

        assert!(!state.pairing);
        assert_eq!(session, json!({ "authenticated": false, "pairing": false }));
        assert!(paired.starts_with("HTTP/1.1 401"), "{paired}");
    }

    #[test]
    fn a_pairing_code_signs_one_device_in() {
        let server = start(token_options(), |_| {}).unwrap();
        let port = server.state().port.unwrap();
        let code = server.create_pairing_code().unwrap().code;

        let wrong = pair_with(port, JSON, "000000");
        let paired = pair_with(port, &format!("{JSON}X-Forwarded-Proto: https\r\n"), &code);
        let reused = pair_with(port, JSON, &code);
        assert!(server.stop());

        assert!(wrong.starts_with("HTTP/1.1 401"), "{wrong}");
        assert!(!wrong.to_ascii_lowercase().contains("set-cookie"), "{wrong}");
        assert!(paired.starts_with("HTTP/1.1 204"), "{paired}");
        assert!(paired.contains("git_nav_token=secret;"), "{paired}");
        assert!(paired.contains("; Secure"), "{paired}");
        assert!(reused.starts_with("HTTP/1.1 401"), "{reused}");
    }

    #[test]
    fn the_pending_code_is_announced_until_it_is_used_or_the_server_stops() {
        let changes = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = changes.clone();
        let server = start(token_options(), move |code| {
            recorded.lock().unwrap().push(code.map(str::to_string));
        })
        .unwrap();
        let port = server.state().port.unwrap();

        let used = server.create_pairing_code().unwrap().code;
        pair_with(port, JSON, &used);
        let discarded = server.create_pairing_code().unwrap().code;
        assert!(server.stop());

        assert_eq!(*changes.lock().unwrap(), vec![Some(used), None, Some(discarded), None]);
    }

    #[test]
    fn pairing_without_a_json_body_leaves_the_code_untouched() {
        let server = start(token_options(), |_| {}).unwrap();
        let port = server.state().port.unwrap();
        let code = server.create_pairing_code().unwrap().code;

        let form = "Content-Type: application/x-www-form-urlencoded\r\n";
        let plain = "Content-Type: text/plain\r\n";
        let rejected: Vec<String> = (0..5)
            .flat_map(|_| [form, plain, ""])
            .map(|headers| pair_with(port, headers, "000000"))
            .collect();
        let paired = pair_with(port, JSON, &code);
        assert!(server.stop());

        for head in rejected {
            assert!(head.starts_with("HTTP/1.1 415"), "{head}");
        }
        assert!(paired.starts_with("HTTP/1.1 204"), "{paired}");
    }

    #[test]
    fn pairing_needs_a_token() {
        let server = start(local_options(0), |_| {}).unwrap();
        let result = server.create_pairing_code();
        assert!(server.stop());

        assert!(result.is_err());
    }

    #[test]
    fn only_hashed_build_output_is_cached_as_immutable() {
        assert_eq!(cache_control("assets/index-a1b2c3.js"), "public, max-age=31536000, immutable");
        assert_eq!(cache_control("manifest.webmanifest"), "no-cache");
        assert_eq!(cache_control("icon-512.png"), "no-cache");
        assert_eq!(cache_control("index.html"), "no-cache");
    }

    #[test]
    fn authentication_cookie_is_secure_for_forwarded_https() {
        let request = Request::builder()
            .header("x-forwarded-proto", "https")
            .body(Body::empty())
            .unwrap();

        assert!(request_is_https(request.headers()));
        assert!(auth_cookie("secret", request_is_https(request.headers())).ends_with("; Secure"));
        assert!(!auth_cookie("secret", false).ends_with("; Secure"));
        assert!(auth_cookie("secret", false).contains("; HttpOnly"));
    }

    #[tokio::test]
    async fn remote_clients_cannot_change_network_sharing_settings() {
        let response = set_setting(Json(SettingArgs {
            key: "serve.token".to_string(),
            value: json!("replacement"),
        }))
        .await;

        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn remote_clients_cannot_read_network_sharing_settings() {
        let mut settings = BTreeMap::from([
            ("graph.layout".to_string(), json!("vertical")),
            ("serve.host".to_string(), json!("0.0.0.0")),
            ("serve.token".to_string(), json!("secret")),
        ]);

        redact_network_sharing_settings(&mut settings);

        assert_eq!(
            settings,
            BTreeMap::from([("graph.layout".to_string(), json!("vertical"))])
        );
    }
}
