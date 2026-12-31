// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The MaxHQ desktop app: the Tauri shell around [`maxhq_app`], which
//! connects to `maxd` on each device you add and merges what they report
//! into one view. The shell hands that view to the webview, carries the
//! webview's requests in, and does what only macOS can.

pub mod bindings;
mod commands;
mod fleet_signature;
mod key_home;
mod launch;
mod leaving;
mod mac_maxd;
mod native;
mod notify;
mod privacy;
mod sample;
mod screen;
mod speech;
mod suggest;
mod terminal;
mod terminal_stream;
mod updater;

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_app::app_keys;
use maxhq_app::app_update::UpdatePrefs;
use maxhq_app::devices::{self, Devices};
use maxhq_app::editors;
use maxhq_app::hang_watch::{self, HangWatch, Step};
use maxhq_app::leaving::Leaving;
use maxhq_app::media::{self, Served};
use maxhq_app::navigation;
use maxhq_app::notify::NotificationPrefs;
use maxhq_app::registry::Registry;
use maxhq_app::screen::ScreenOn;
use maxhq_app::view::{Emit, View};
use maxhq_app::viewer;
use maxhq_app::{App, Opening, Shell};
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::MacStart;
use maxhq_protocol::state::Delta;
use serde::{Deserialize, Serialize};
use specta::Type;
use specta_typescript::Typescript;
use tauri::http;
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{
    AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Webview, Window, WindowEvent,
};
use tauri_specta::{collect_commands, collect_events, Builder, Event};

use crate::notify::Press;

/// Sent with the view's changes, oldest first, at most once a frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, Event)]
pub struct ViewChanged(pub Vec<Delta>);

/// Sent when you click a notification, so the webview opens that agent's
/// pane.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
pub struct FocusAgent {
    /// The agent the notification was about.
    pub agent: AgentId,
}

/// Sent when the window, or a frame in it, tried to go to a web or mail
/// address and stayed on the app. The webview opens it in the browser: at
/// once after a click on that link, and otherwise once you say so.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
pub struct OpenAsked {
    /// The whole address.
    pub url: String,
}

/// Lists every command and every protocol type the webview sees. The app
/// registers its commands from this, and the bindings test exports from it,
/// so the TypeScript can't drift from what the app actually serves.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        // One TypeScript type per Rust type. With phases on, every struct
        // holding an `Option` also gets a second type for the shape serde
        // accepts, where the field may be missing. The webview reads what
        // Rust writes and always sends whole messages, so it never needs
        // the looser one.
        .disable_serde_phases()
        .commands(collect_commands![
            commands::request,
            commands::open_timeline,
            commands::open_workflow,
            commands::upload,
            commands::upload_pasted,
            commands::heic_to_jpeg,
            commands::set_heic_to_jpeg,
            commands::download,
            commands::attach_from_agent,
            commands::copy_project,
            commands::media,
            commands::update_fleet,
            commands::setup_device,
            commands::open_root_fix,
            commands::mask_output,
            key_home::app_key_home,
            key_home::keep_app_key_in,
            leaving::set_unsaved,
            leaving::leave_heard,
            leaving::leave_answered,
            native::check_spelling,
            native::spelling_menu,
            native::missing_dictionaries,
            native::pick_attachments,
            native::read_clipboard_files,
            native::read_clipboard_text,
            native::write_clipboard_text,
            native::clipboard_edit,
            native::describe_paths,
            native::trash_offered,
            native::reveal_download,
            native::reveal_file,
            native::save_export,
            native::pick_path,
            notify::notification_prefs,
            notify::set_notification_prefs,
            notify::notification_permission,
            notify::send_test_notification,
            notify::open_notification_settings,
            privacy::full_disk_access,
            privacy::open_full_disk_access_settings,
            sample::make_sample_project,
            sample::remove_sample_project,
            screen::screen_on,
            screen::set_screen_on,
            speech::speech_state,
            speech::speech_choices,
            speech::use_found_speech_model,
            speech::pick_speech_model,
            speech::download_speech_model,
            speech::pause_speech_download,
            speech::remove_speech_model,
            speech::set_speech_prefs,
            speech::microphones,
            speech::microphone_access,
            speech::open_microphone_settings,
            speech::start_dictation,
            speech::finish_dictation,
            speech::cancel_dictation,
            suggest::suggestions_supported,
            suggest::suggestion_model,
            suggest::open_apple_intelligence_settings,
            suggest::suggest_reply,
            suggest::stop_suggesting,
            suggest::draft_text,
            suggest::stop_draft,
            updater::app_update,
            updater::check_for_update,
            updater::install_update,
            updater::set_update_prefs,
        ])
        .events(collect_events![
            ViewChanged,
            FocusAgent,
            OpenAsked,
            leaving::LeaveAsked,
            speech::SpeechChanged,
            updater::AppUpdateChanged
        ])
        .typ::<maxhq_protocol::ClientMessage>()
        .typ::<maxhq_protocol::ServerMessage>()
        .typ::<maxhq_protocol::pictures::PictureVendor>()
        .constant("PROTOCOL_VERSION", maxhq_protocol::PROTOCOL_VERSION)
        .constant(
            "OLDEST_PROTOCOL_VERSION",
            maxhq_protocol::OLDEST_PROTOCOL_VERSION,
        )
        .constant(
            "MAX_INLINE_ATTACHMENT",
            maxhq_protocol::message::MAX_INLINE_ATTACHMENT,
        )
        .constant("DEPTH", maxhq_protocol::agents::DEPTH)
        .constant("STRUCTURAL_KEYS", maxhq_protocol::tasks::STRUCTURAL_KEYS)
        .constant(
            "STRUCTURAL_SUFFIXES",
            maxhq_protocol::tasks::STRUCTURAL_SUFFIXES,
        )
        .constant(
            "GITLAB_STRUCTURAL_KEYS",
            maxhq_protocol::tasks::GITLAB_STRUCTURAL_KEYS,
        )
        .constant("MAX_NOTE_TITLE", maxhq_protocol::notes::MAX_NOTE_TITLE)
        .constant("MAX_NOTE_BODY", maxhq_protocol::notes::MAX_NOTE_BODY)
        .constant(
            "NOTE_PILLS_SINCE",
            maxhq_protocol::message::NOTE_PILLS_SINCE,
        )
        .constant(
            "SHOW_ANYWAY_SINCE",
            maxhq_protocol::message::SHOW_ANYWAY_SINCE,
        )
        .constant(
            "ANSWER_PILLS_SINCE",
            maxhq_protocol::message::ANSWER_PILLS_SINCE,
        )
        .constant("OPEN_PULL_SINCE", maxhq_protocol::message::OPEN_PULL_SINCE)
        .constant("PULL_ACTS_SINCE", maxhq_protocol::message::PULL_ACTS_SINCE)
        .constant("CLI_LOGIN_SINCE", maxhq_protocol::message::CLI_LOGIN_SINCE)
        .constant(
            "CLAUDE_RESETS_SINCE",
            maxhq_protocol::message::CLAUDE_RESETS_SINCE,
        )
        .constant(
            "CURSOR_LOGIN_SINCE",
            maxhq_protocol::message::CURSOR_LOGIN_SINCE,
        )
        .constant("VISUALS_SINCE", maxhq_protocol::message::VISUALS_SINCE)
        .constant("EFFORT_SINCE", maxhq_protocol::message::EFFORT_SINCE)
        .constant(
            "QUEUED_SWITCH_SINCE",
            maxhq_protocol::message::QUEUED_SWITCH_SINCE,
        )
        .constant("TAKE_OVER_SINCE", maxhq_protocol::message::TAKE_OVER_SINCE)
        .constant("DISMISS_SINCE", maxhq_protocol::message::DISMISS_SINCE)
        .constant(
            "INBOX_CLEAR_SINCE",
            maxhq_protocol::message::INBOX_CLEAR_SINCE,
        )
        .constant(
            "QUIET_AGENTS_SINCE",
            maxhq_protocol::message::QUIET_AGENTS_SINCE,
        )
        .constant(
            "NOTIFY_DEFAULTS",
            maxhq_protocol::notify::NotifySettings::default(),
        )
        .constant("NOTIFY_REACHES", maxhq_core::notify::audience::reaches())
        .constant("ROUTING_SINCE", maxhq_protocol::message::ROUTING_SINCE)
        .constant(
            "ROUTING_DEFAULTS",
            maxhq_protocol::routing::RoutingSettings::default(),
        )
        .constant(
            "ROUTING_MAX_STEPS",
            maxhq_protocol::routing::MAX_STEPS as u32,
        )
        .constant(
            "SIGNED_UPDATES_SINCE",
            maxhq_protocol::message::SIGNED_UPDATES_SINCE,
        )
        .constant(
            "MOVE_AGENT_SINCE",
            maxhq_protocol::message::MOVE_AGENT_SINCE,
        )
        .constant("MOVE_SELF_SINCE", maxhq_protocol::message::MOVE_SELF_SINCE)
        .constant(
            "WORK_MOVES_SINCE",
            maxhq_protocol::message::WORK_MOVES_SINCE,
        )
        .constant(
            "MOVE_MAKES_SINCE",
            maxhq_protocol::message::MOVE_MAKES_SINCE,
        )
        .constant(
            "DISPATCHER_FILES_SINCE",
            maxhq_protocol::message::DISPATCHER_FILES_SINCE,
        )
        .constant("CLONE_URL_SINCE", maxhq_protocol::message::CLONE_URL_SINCE)
        .constant("PUT_BACK_SINCE", maxhq_protocol::message::PUT_BACK_SINCE)
        .constant(
            "OWN_PROJECTS_SINCE",
            maxhq_protocol::message::OWN_PROJECTS_SINCE,
        )
        .constant(
            "FINISHED_SUB_AGENTS_SINCE",
            maxhq_protocol::message::FINISHED_SUB_AGENTS_SINCE,
        )
        .constant("TERMINALS_SINCE", maxhq_protocol::message::TERMINALS_SINCE)
        .constant("FOLDERS_SINCE", maxhq_protocol::message::FOLDERS_SINCE)
        .constant(
            "CHECK_FILES_MOST",
            maxhq_protocol::message::CHECK_FILES_MOST,
        )
        .constant("SESSIONS_SINCE", maxhq_protocol::message::SESSIONS_SINCE)
        .constant(
            "DISPATCHER_CHATS_SINCE",
            maxhq_protocol::message::DISPATCHER_CHATS_SINCE,
        )
        .constant("ARTIFACTS_SINCE", maxhq_protocol::message::ARTIFACTS_SINCE)
        .constant(
            "RESET_CREDITS_SINCE",
            maxhq_protocol::message::RESET_CREDITS_SINCE,
        )
        .constant(
            "INPUT_MODES_SINCE",
            maxhq_protocol::message::INPUT_MODES_SINCE,
        )
        .constant(
            "FRESH_SESSIONS_SINCE",
            maxhq_protocol::message::FRESH_SESSIONS_SINCE,
        )
        .constant(
            "CLOUD_SERVERS_SINCE",
            maxhq_protocol::message::CLOUD_SERVERS_SINCE,
        )
        .constant("FCM_SINCE", maxhq_protocol::message::FCM_SINCE)
        .constant(
            "WINDOWS_SHELL_SINCE",
            maxhq_protocol::message::WINDOWS_SHELL_SINCE,
        )
        .constant(
            "AGENT_LIMITS_SINCE",
            maxhq_protocol::message::AGENT_LIMITS_SINCE,
        )
        .constant(
            "RESTART_CLI_SINCE",
            maxhq_protocol::message::RESTART_CLI_SINCE,
        )
        .constant(
            "CLI_UPDATES_SINCE",
            maxhq_protocol::message::CLI_UPDATES_SINCE,
        )
        .constant(
            "CLI_UPDATE_DEFAULTS",
            maxhq_protocol::clis::CliUpdates::default(),
        )
        .constant(
            "CLEAR_RUNAWAY_SINCE",
            maxhq_protocol::message::CLEAR_RUNAWAY_SINCE,
        )
        .constant(
            "PICTURE_SETTINGS_SINCE",
            maxhq_protocol::message::PICTURE_SETTINGS_SINCE,
        )
        .constant("PICTURE_DEFAULTS", maxhq_protocol::pictures::defaults())
        .constant(
            "AGENT_ACCESS_SINCE",
            maxhq_protocol::message::AGENT_ACCESS_SINCE,
        )
        .constant(
            "ACCESS_ASK_SINCE",
            maxhq_protocol::message::ACCESS_ASK_SINCE,
        )
        .constant("STATUSES_SINCE", maxhq_protocol::message::STATUSES_SINCE)
        .constant("ACTIONS_SINCE", maxhq_protocol::message::ACTIONS_SINCE)
        .constant(
            "ACTION_DEFAULTS",
            maxhq_protocol::actions::ActionSettings::default(),
        )
        .constant("RUN_GATES_SINCE", maxhq_protocol::message::RUN_GATES_SINCE)
        .constant(
            "RUN_GATE_DEFAULTS",
            maxhq_protocol::run_gates::RunGateSettings::default(),
        )
        .constant(
            "RUN_GATE_EVERY_MIN",
            maxhq_protocol::run_gates::RUN_GATE_EVERY.0,
        )
        .constant(
            "RUN_GATE_EVERY_MAX",
            maxhq_protocol::run_gates::RUN_GATE_EVERY.1,
        )
        .constant("EDITOR_SINCE", maxhq_protocol::message::EDITOR_SINCE)
        .constant("MAX_EDITED_FILE", maxhq_protocol::files::MAX_EDITED_FILE)
        .constant("MAX_FILE_PART", maxhq_protocol::files::MAX_FILE_PART)
        .constant(
            "MAX_LISTED_FOLDERS",
            maxhq_protocol::files::MAX_LISTED_FOLDERS,
        )
        .constant(
            "MAX_FOLDER_ENTRIES",
            maxhq_protocol::files::MAX_FOLDER_ENTRIES,
        )
        .constant("WATCH_WAIT_SECS", maxhq_protocol::files::WATCH_WAIT_SECS)
        .constant("MAX_WATCHED", maxhq_protocol::files::MAX_WATCHED)
        .constant("MAX_SEARCH_LINES", maxhq_protocol::files::MAX_SEARCH_LINES)
        .constant("MAX_TEXT_QUERY", maxhq_protocol::files::MAX_TEXT_QUERY)
        .constant("WORKTREES_SINCE", maxhq_protocol::message::WORKTREES_SINCE)
        .constant("REWIND_SINCE", maxhq_protocol::message::REWIND_SINCE)
        .constant(
            "PROJECT_COMMANDS_SINCE",
            maxhq_protocol::message::PROJECT_COMMANDS_SINCE,
        )
        .constant(
            "MAX_PROJECT_COMMANDS",
            maxhq_protocol::project_commands::MAX_PROJECT_COMMANDS,
        )
        .constant(
            "DEFAULT_WORKTREES_FOLDER",
            maxhq_protocol::worktrees::DEFAULT_WORKTREES_FOLDER,
        )
        .constant("DEFAULT_COPIED", maxhq_protocol::worktrees::DEFAULT_COPIED)
        .constant("CLEAN_UP_SINCE", maxhq_protocol::message::CLEAN_UP_SINCE)
        .constant("CLEAN_UP_A_DAY", maxhq_protocol::clean_up::CLEAN_UP_A_DAY)
        .constant(
            "CLEAN_UP_BY_ITSELF",
            maxhq_protocol::clean_up::CLEAN_UP_BY_ITSELF,
        )
        .constant(
            "CLEAN_UP_DEFAULTS",
            maxhq_protocol::clean_up::CleanUpSettings::default(),
        )
        .constant(
            "SAVED_FILES_SINCE",
            maxhq_protocol::message::SAVED_FILES_SINCE,
        )
        .constant(
            "SAVED_FILES_DEFAULTS",
            maxhq_protocol::saves::SavedFilesSettings::default(),
        )
        .constant(
            "RUN_GATE_ANSWERS_SINCE",
            maxhq_protocol::message::RUN_GATE_ANSWERS_SINCE,
        )
        .constant(
            "RUN_STALLS_SINCE",
            maxhq_protocol::message::RUN_STALLS_SINCE,
        )
        .constant("READ_RUNS_SINCE", maxhq_protocol::message::READ_RUNS_SINCE)
        .constant(
            "DEFAULT_WORKFLOW_QUIET_MINUTES",
            maxhq_protocol::model::DEFAULT_WORKFLOW_QUIET_MINUTES,
        )
        .constant(
            "WORKFLOW_QUIET_MAX_MINUTES",
            maxhq_protocol::model::WORKFLOW_QUIET_MAX_MINUTES,
        )
        .constant("TURN_ENDS_SINCE", maxhq_protocol::message::TURN_ENDS_SINCE)
        .constant(
            "DEFAULT_REPEAT_ALERT_MINUTES",
            maxhq_protocol::model::DEFAULT_REPEAT_ALERT_MINUTES,
        )
        .constant(
            "REPEAT_ALERT_MAX_MINUTES",
            maxhq_protocol::model::REPEAT_ALERT_MAX_MINUTES,
        )
        .constant(
            "ATTACHMENT_DAYS_SINCE",
            maxhq_protocol::message::ATTACHMENT_DAYS_SINCE,
        )
        .constant(
            "DEFAULT_ATTACHMENT_DAYS",
            maxhq_protocol::model::DEFAULT_ATTACHMENT_DAYS,
        )
        .constant(
            "ATTACHMENT_MAX_DAYS",
            maxhq_protocol::model::ATTACHMENT_MAX_DAYS,
        )
        .constant(
            "REMEMBERED_ADDRESSES_SINCE",
            maxhq_protocol::message::REMEMBERED_ADDRESSES_SINCE,
        )
        .constant(
            "DEFAULT_REMEMBER_DAYS",
            maxhq_protocol::netaccess::DEFAULT_REMEMBER_DAYS,
        )
        .constant(
            "REMEMBER_DAYS_MAX",
            maxhq_protocol::netaccess::REMEMBER_DAYS_MAX,
        )
        .constant(
            "DEFAULT_REMEMBERED_ADDRESSES",
            maxhq_protocol::netaccess::DEFAULT_REMEMBERED_ADDRESSES,
        )
        .constant(
            "REMEMBERED_ADDRESSES_MAX",
            maxhq_protocol::netaccess::REMEMBERED_ADDRESSES_MAX,
        )
        .constant(
            "MAX_GATE_COMMENT",
            maxhq_protocol::run_gates::MAX_GATE_COMMENT,
        )
        .constant(
            "FINISHED_MINUTES_DEFAULT",
            maxhq_protocol::run_gates::DEFAULT_FINISHED_MINUTES,
        )
        .constant(
            "FINISHED_MINUTES_MAX",
            maxhq_protocol::run_gates::MAX_FINISHED_MINUTES,
        )
        .constant(
            "FORGE_GATES_SINCE",
            maxhq_protocol::message::FORGE_GATES_SINCE,
        )
        .constant(
            "PIPELINE_DAYS_DEFAULT",
            maxhq_protocol::run_gates::DEFAULT_PIPELINE_DAYS,
        )
        .constant(
            "PIPELINE_DAYS_MAX",
            maxhq_protocol::run_gates::MAX_PIPELINE_DAYS,
        )
        .constant("GITLAB_SINCE", maxhq_protocol::message::GITLAB_SINCE)
        .constant(
            "GITLAB_EVENTS_SINCE",
            maxhq_protocol::message::GITLAB_EVENTS_SINCE,
        )
        .constant("TASK_ONCE_SINCE", maxhq_protocol::message::TASK_ONCE_SINCE)
        .constant("CHECK_MINUTES", maxhq_protocol::tasks::CHECK_MINUTES)
        .constant(
            "MAX_CHECK_MINUTES",
            maxhq_protocol::tasks::MAX_CHECK_MINUTES,
        )
        .constant("MAX_CHECK_CHARS", maxhq_protocol::tasks::MAX_CHECK_CHARS)
        .constant(
            "MAC_START_COMMANDS",
            [MacStart::Login, MacStart::Boot].map(maxhq_core::service::start_at_command),
        )
        .constant(
            "MAC_UNINSTALL_COMMANDS",
            [MacStart::Login, MacStart::Boot].map(maxhq_core::service::mac_uninstall_command),
        )
        .constant(
            "GITLAB_DEFAULTS",
            maxhq_protocol::gitlab::GitlabSettings::default(),
        )
        .constant(
            "CONTAINER_TOKENS_SINCE",
            maxhq_protocol::message::CONTAINER_TOKENS_SINCE,
        )
        .constant(
            "CONTAINER_TOKEN_DEFAULTS",
            maxhq_protocol::gitlab::ContainerTokenSettings::default(),
        )
        .constant(
            "MAX_CONTAINER_TOKEN_DAYS",
            maxhq_protocol::gitlab::MAX_TOKEN_DAYS,
        )
        .constant(
            "MAX_CONTAINER_ROTATE_HOURS",
            maxhq_protocol::gitlab::MAX_ROTATE_HOURS,
        )
        .constant(
            "WRITE_DRAFT_SINCE",
            maxhq_protocol::message::WRITE_DRAFT_SINCE,
        )
}

/// The exporter settings for the generated file.
pub fn typescript() -> Typescript {
    Typescript::default()
        .header("// Regenerate with `pnpm bindings` after changing the Rust types.")
}

/// Starts the app and blocks until its last window closes.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    // Before a plugin can bring a TLS provider without ML-KEM.
    maxhq_pq::tls::install();
    // Before Tauri starts one of its own, with less stack. It lasts as long
    // as the app, as Tauri's does.
    let runtime = maxhq_os::rt::workers()
        .build()
        .expect("the system starts the app's threads");
    tauri::async_runtime::set(Box::leak(Box::new(runtime)).handle().clone());
    // Before any window opens, so Windows shows it as the Start menu's
    // MaxHQ and hands that app's toast clicks to this process.
    #[cfg(windows)]
    native::windows::claim_app_id();

    let builder = specta_builder();
    let app = tauri::Builder::default();
    // Opening the app again on Linux or Windows starts a second copy, which
    // hands over to this one and ends. macOS starts one copy anyway.
    #[cfg(any(target_os = "linux", windows))]
    let app = app.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        bring_forward(app);
    }));
    app.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(native::invoke_handler(builder.invoke_handler()))
        .on_window_event(|window, event| {
            native::on_window_event(window, event);
            leaving::on_window_event(window, event);
            forget_closed(window, event);
        })
        .on_page_load(|webview, payload| {
            release_reloaded(webview, payload);
            watch_shown(webview, payload);
        })
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, serve_media)
        .register_uri_scheme_protocol(viewer::SCHEME, serve_viewer)
        .setup(move |app| {
            builder.mount_events(app);
            let runtime = tauri::async_runtime::handle().inner().clone();
            let handle = app.handle().clone();
            let emit: Emit = Box::new(move |deltas| {
                if let Err(error) = ViewChanged(deltas).emit(&handle) {
                    tracing::warn!(%error, "couldn't send a view change to the webview");
                }
            });
            let registry = open_registry(app.handle())?;
            let handle = app.handle().clone();
            let (notifications, sender) = notify::Notifications::start(
                move |press| match press {
                    Press::Open(agent) => focus_agent(&handle, agent),
                    Press::Dismiss(id) => dismiss_notification(&handle, id),
                },
                NotificationPrefs::load(&registry),
            );
            app.manage(notifications);
            app.manage(updater::Updates::new(UpdatePrefs::load(&registry)));
            app.manage(ScreenOn::start(&registry));
            app.manage(Leaving::default());
            #[cfg(target_os = "macos")]
            leaving::hold_quits(app.handle());
            app.manage(suggest::Suggesting::default());
            app.manage(suggest::Drafting::default());
            let view = View::new(emit, sender);
            // A restart's report the app showed before you opened it again
            // doesn't show twice.
            if let Ok(dir) = app.path().app_local_data_dir() {
                view.remember_restarts(Box::new(maxhq_app::notify::RestartsFile::at(
                    dir.join("restarts-shown.json"),
                )));
            }
            let downloads = app.path().download_dir().ok();
            let media = media_folder(app.handle());
            let mut client = devices::client(
                &runtime,
                downloads.map(|dir| dir.join(native::DOWNLOADS_FOLDER)),
                Some(media.clone()),
            );
            app.manage(MediaFolder(media));
            // The key goes in before the first link opens, so every link
            // proves it. Off macOS it may wait for the keyring to answer,
            // or come back to be kept in memory until you choose a home.
            let app_key =
                app_keys::from_system(&registry, app.path().app_local_data_dir().ok().as_deref());
            app.manage(key_home::AppKey(app_key.clone()));
            if let Some(keys) = &app_key {
                client = client.proving(Arc::new(keys.clone()));
            }
            let devices = Devices::start(
                runtime,
                client,
                registry,
                view.clone(),
                devices::bundled_maxd(),
            );
            if let Some(keys) = app_key {
                devices.keep_app_key(keys);
            }
            keep_ssh(app.handle(), &devices);
            devices.link_peers(devices::SshFacts);
            let desktop = Desktop {
                app: app.handle().clone(),
            };
            app.manage(App::new(view, devices, desktop));
            speech::start(app.handle());
            keep_local_maxd_current(app.handle());
            updater::start(app.handle());
            let data = app.path().app_local_data_dir().ok();
            let stopped = data.as_deref().is_some_and(hang_watch::noted);
            app.manage(HangWatch::new(stopped));
            open_main_window(app, stopped)?;
            watch_window(app.handle(), data);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the Tauri runtime failed to start");
}

/// Restarts this Mac's maxd once it says hello, when its login service
/// runs the maxd inside this app and that one is a different build: the
/// app was updated or put back in place, and the maxd still running is
/// the one from before.
fn keep_local_maxd_current(handle: &AppHandle) {
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        handle.state::<App>().keep_local_maxd_current().await;
    });
}

/// Makes the main window from its config, once the app's state is there
/// for its first requests. A link or `window.open` that asks for a new
/// window opens in the browser instead, since the webview alone does
/// nothing with it. The window and its frames stay on the app's own pages,
/// and the webview hears about a web or mail address they tried to go to.
/// The page learns first whether the window had `stopped` answering when
/// the app last went away.
fn open_main_window(app: &tauri::App, stopped: bool) -> tauri::Result<()> {
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") else {
        return Ok(());
    };
    let desktop = Desktop {
        app: app.handle().clone(),
    };
    let handle = app.handle().clone();
    tauri::WebviewWindowBuilder::from_config(app.handle(), config)?
        .initialization_script(hang_watch::page_script(stopped))
        .on_navigation(move |url| {
            if navigation::stays_in_app(url.as_str(), cfg!(debug_assertions)) {
                return true;
            }
            if editors::page_link_allowed(url.as_str()) {
                let handle = handle.clone();
                let url = url.to_string();
                // Not from inside WebKit's question, which this answers.
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = (OpenAsked { url }).emit(&handle) {
                        tracing::warn!(%error, "couldn't ask the webview to open a link");
                    }
                });
            } else {
                tracing::warn!(
                    scheme = url.scheme(),
                    "kept the window from a page that isn't the app's"
                );
            }
            false
        })
        .on_permission_request(|_, kind| speech::page_permission(kind))
        .on_new_window(move |url, _| {
            if editors::page_link_allowed(url.as_str()) {
                let opening = desktop.open_url(url.to_string());
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = opening.await {
                        tracing::warn!(%error, "couldn't open a link in the browser");
                    }
                });
            } else {
                tracing::warn!(
                    scheme = url.scheme(),
                    "refused a page's link that isn't to the web"
                );
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// Keeps MaxHQ's SSH files, which editors reach container workspaces
/// through, in the `ssh` folder of the app's data folder. Without them the
/// app runs on, and no editor opens a container.
fn keep_ssh<C: devices::Connector>(app: &AppHandle, devices: &Devices<C>) {
    let path = app.path();
    let kept = match (path.app_local_data_dir(), path.home_dir()) {
        (Ok(data), Ok(home)) => devices
            .keep_ssh(data.join("ssh"), home)
            .map_err(|error| error.to_string()),
        (Err(error), _) | (_, Err(error)) => Err(error.to_string()),
    };
    if let Err(error) = kept {
        tracing::error!(%error, "couldn't set up MaxHQ's SSH files, so editors can't open containers");
    }
}

/// Opens the device list in the app's data folder. If that fails, the app
/// still runs on a list kept in memory, so this machine shows and anything
/// you add lasts until you quit.
///
/// The app's data folder is its local one throughout. That's the same
/// folder on macOS and Linux, and on Windows it keeps the database, keys
/// and sockets out of the roaming profile, which copies to other PCs.
fn open_registry(app: &AppHandle) -> Result<Registry, maxhq_core::db::OpenError> {
    let opened = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())
        .and_then(|dir| {
            std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
            Registry::open(&dir.join("maxhq.db")).map_err(|error| error.to_string())
        });
    match opened {
        Ok(registry) => Ok(registry),
        Err(error) => {
            tracing::error!(%error, "couldn't open the device list, so it won't be saved");
            Registry::in_memory()
        }
    }
}

/// Where the app keeps pictures and videos the timeline shows.
struct MediaFolder(PathBuf);

/// The media cache, in the app's cache folder.
fn media_folder(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("maxhq"))
        .join("media")
}

/// Answers the webview's requests for cached pictures and videos. Reading
/// a file takes a blocking thread, so the webview's own thread never waits
/// on the disk.
fn serve_media(
    ctx: UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let Some(folder) = ctx
        .app_handle()
        .try_state::<MediaFolder>()
        .map(|folder| folder.0.clone())
    else {
        // The app hasn't finished starting, so there's no cache yet.
        responder.respond(media_response(Served {
            status: 503,
            headers: Vec::new(),
            body: Vec::new(),
        }));
        return;
    };
    let method = request.method().as_str().to_owned();
    let path = request.uri().path().to_owned();
    let range = request
        .headers()
        .get(http::header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let origin = request
        .headers()
        .get(http::header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        let served = media::serve_to(&folder, &method, &path, range.as_deref(), origin.as_deref());
        responder.respond(media_response(served));
    });
}

/// Answers the viewer frame's requests from the app's bundled files.
fn serve_viewer(
    ctx: UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let resolver = ctx.app_handle().asset_resolver();
    let uri = request.uri();
    let served = viewer::serve(request.method().as_str(), uri.path(), uri.query(), |path| {
        resolver.get(path.to_owned()).map(|asset| viewer::Bundled {
            bytes: asset.bytes,
            mime: asset.mime_type,
        })
    });
    media_response(served)
}

/// The HTTP answer for what the cache or the viewer served.
fn media_response(served: Served) -> http::Response<Vec<u8>> {
    let mut response = http::Response::builder().status(served.status);
    for (name, value) in served.headers {
        response = response.header(name, value);
    }
    response.body(served.body).unwrap_or_else(|error| {
        tracing::warn!(%error, "couldn't build an answer from the media cache");
        let mut failed = http::Response::new(Vec::new());
        *failed.status_mut() = http::StatusCode::INTERNAL_SERVER_ERROR;
        failed
    })
}

/// Forgets what a window's panes showed once the window closes, so the
/// agents it showed alert again, and lets go of the timelines it watched.
/// Each window holds one webview under the window's label.
fn forget_closed(window: &Window, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    if let Some(app) = window.try_state::<App>() {
        app.close_window(window.label());
    }
    speech::left(window.label(), window.app_handle());
}

/// Lets go of the timelines a page watched, and of what it was recording,
/// once its webview starts loading a new one, such as on a reload. The new page's scripts haven't run yet,
/// so what it opens comes after.
fn release_reloaded(webview: &Webview, payload: &PageLoadPayload<'_>) {
    if !matches!(payload.event(), PageLoadEvent::Started) {
        return;
    }
    if let Some(app) = webview.try_state::<App>() {
        app.release_window(webview.label());
    }
    if let Some(leaving) = webview.try_state::<Leaving>() {
        leaving.page_gone();
    }
    speech::left(webview.label(), webview.app_handle());
}

/// Tells the watch that a page started showing in the main window, so its
/// next question goes to that page.
fn watch_shown(webview: &Webview, payload: &PageLoadPayload<'_>) {
    if matches!(payload.event(), PageLoadEvent::Started)
        && webview.label() == "main"
        && let Some(watch) = webview.try_state::<HangWatch>()
    {
        watch.showing();
    }
}

/// Asks the main window every second whether it answers, and keeps the
/// note that says it stopped in the app's data folder, `data`.
fn watch_window(app: &AppHandle, data: Option<PathBuf>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(hang_watch::ASK_EVERY).await;
            let Some(window) = app.get_webview_window("main") else {
                continue;
            };
            let watch = app.state::<HangWatch>();
            match watch.step(Instant::now()) {
                Step::Wait => {}
                Step::Ask(id) => {
                    let handle = app.clone();
                    let asked = window.eval_with_callback("0", move |_| {
                        handle.state::<HangWatch>().answered(id);
                    });
                    if asked.is_err() {
                        // The window is going away, so nothing will answer.
                        watch.answered(id);
                    }
                }
                Step::Note(stopped) => {
                    if stopped {
                        tracing::warn!("the window stopped answering");
                    }
                    if let Some(dir) = &data
                        && let Err(error) = hang_watch::note(dir, stopped)
                    {
                        tracing::warn!(%error, "couldn't note whether the window answers");
                    }
                }
            }
        }
    });
}

/// Brings the window forward and opens an agent's pane, for a click on a
/// notification about it.
fn focus_agent(app: &AppHandle, agent: AgentId) {
    bring_forward(app);
    if let Err(error) = (FocusAgent { agent }).emit(app) {
        tracing::warn!(%error, "couldn't ask the webview to focus an agent");
    }
}

/// Dismisses what the notification `id` waits on you with, on every device.
fn dismiss_notification(app: &AppHandle, id: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match app.state::<App>().dismiss_notification(&id).await {
            Ok(ActionOutcome::Done) => {}
            Ok(outcome) => tracing::warn!(id, ?outcome, "couldn't dismiss a notification"),
            Err(error) => tracing::warn!(id, %error, "couldn't dismiss a notification"),
        }
    });
}

/// Shows the main window and brings it to the front.
fn bring_forward(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        // Each step can fail only once the window is closing, when there's
        // nothing to bring forward.
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// How long the app waits to quit after it deletes its data, so the
/// answer reaches the window and the webview clears what it kept.
const QUIT_AFTER: Duration = Duration::from_secs(1);

/// What only the desktop can do for the app.
struct Desktop {
    app: AppHandle,
}

impl Shell for Desktop {
    fn open_browser(&self, url: String) -> Opening {
        Box::pin(open(url, "The browser"))
    }

    fn open_url(&self, url: String) -> Opening {
        if !editors::url_allowed(&url) {
            return Box::pin(async { Err("MaxHQ only opens web and editor links".to_owned()) });
        }
        Box::pin(open(url, "The link"))
    }

    fn spawn_editor(&self, program: PathBuf, args: Vec<String>) -> Opening {
        Box::pin(spawn_editor(program, args))
    }

    /// The app's data and cache folders, and the data folder it shares
    /// with maxd, where the app's links keep their known hosts. By the time
    /// this runs maxd's service has stopped and maxd has deleted the rest
    /// of that one. Each one goes only when it's named for the app, so an
    /// odd path from the system can't take anything else with it.
    fn app_data(&self) -> Vec<PathBuf> {
        let path = self.app.path();
        let identifier = self.app.config().identifier.as_str();
        let mut folders: Vec<PathBuf> = Vec::new();
        for folder in [path.app_local_data_dir(), path.app_cache_dir()]
            .into_iter()
            .flatten()
        {
            if folder.file_name().is_some_and(|name| name == identifier)
                && !folders.contains(&folder)
            {
                folders.push(folder);
            }
        }
        if let Some(shared) = maxhq_core::paths::data_dir()
            && shared_erasable(&shared, maxhq_core::paths::windows_app_dir().as_deref())
            && !folders.contains(&shared)
        {
            folders.push(shared);
        }
        folders
    }

    /// Clears what each webview keeps, such as an unsent draft, then
    /// quits a moment later.
    fn quit(&self) {
        for webview in self.app.webview_windows().into_values() {
            if let Err(error) = webview.clear_all_browsing_data() {
                tracing::warn!(%error, "couldn't clear what the webview keeps");
            }
        }
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(QUIT_AFTER).await;
            app.exit(0);
        });
    }
}

/// Opens `url` in the app its scheme belongs to, which is the default
/// browser for a web page. `what` names it if it fails.
#[cfg(target_os = "macos")]
async fn open(url: String, what: &str) -> Result<(), String> {
    let opener = "/usr/bin/open";
    let status = tokio::process::Command::new(opener)
        .arg(&url)
        .status()
        .await
        .map_err(|error| format!("{what} didn't open: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{what} didn't open: {opener} ended with {status}"))
    }
}

/// Opens `url` in the app its scheme belongs to, through `xdg-open` or the
/// desktop's own opener on Linux and the shell on Windows, without waiting
/// for that app. `what` names it if it fails.
#[cfg(any(target_os = "linux", windows))]
async fn open(url: String, what: &str) -> Result<(), String> {
    launch::open(&url)
        .await
        .map_err(|error| format!("{what} didn't open: {error}"))
}

/// Starts an editor's command line. It hands the open to the editor and
/// ends, and the runtime reaps it, so nothing waits on it here.
async fn spawn_editor(program: PathBuf, args: Vec<String>) -> Result<(), String> {
    launch::command(&program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|error| format!("The editor didn't start: {error}"))
}

/// Whether the app may erase `shared`, the data folder it shares with
/// maxd. On Windows, where `windows_app` is MaxHQ's folder, that's only its
/// `data` folder: the setup installs the app in MaxHQ's folder, and maxd's
/// builds are there too. Elsewhere it's a folder named for MaxHQ.
fn shared_erasable(shared: &Path, windows_app: Option<&Path>) -> bool {
    match windows_app {
        Some(app) => shared == app.join("data"),
        None => shared
            .file_name()
            .is_some_and(|name| name == "MaxHQ" || name == "maxhq"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_data_folder_goes_from_maxhqs_windows_folder() {
        let app = Path::new("C:/Users/<user>/AppData/Local/MaxHQ");
        assert!(shared_erasable(&app.join("data"), Some(app)));
        assert!(!shared_erasable(app, Some(app)));
        assert!(!shared_erasable(Path::new("C:/elsewhere/data"), Some(app)));
    }

    #[test]
    fn elsewhere_the_shared_folder_goes_when_its_named_for_maxhq() {
        let linux = Path::new("/home/<user>/.local/share/maxhq");
        let mac = Path::new("/Users/<user>/Library/Application Support/MaxHQ");
        assert!(shared_erasable(linux, None));
        assert!(shared_erasable(mac, None));
        assert!(!shared_erasable(
            Path::new("/home/<user>/.local/share"),
            None
        ));
    }
}
