// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::ids::{AgentId, DeviceId, WorkspaceId};
use maxhq_protocol::local_models::ServerFlavor;
use maxhq_protocol::model::{Agent, AgentLink, Control, Inbox};
use maxhq_protocol::state::Change;
use serde_json::json;

use super::super::tests::{Fake, Route, Scratch};
use super::*;
use crate::secrets::testing;

/// A model file's body, small enough for a test.
fn body() -> Vec<u8> {
    (0..120_000u32).map(|n| (n % 251) as u8).collect()
}

fn sha(bytes: &[u8]) -> String {
    crate::tools::install::fetch::hex(ring::digest::digest(&ring::digest::SHA256, bytes).as_ref())
}

/// An Apple M4 Max with 36 GB.
fn m4_max() -> DeviceHardware {
    let ram = 36 << 30;
    DeviceHardware {
        chip: Some("Apple M4 Max".to_owned()),
        gpu_cores: Some(32),
        ram,
        gpu: Some(hardware::budget(ram, None)),
    }
}

/// A service in a scratch folder, whose model files come from a fake,
/// which stands in for OpenRouter too.
struct World {
    scratch: Scratch,
    hub: Hub,
    db: Db,
    files: Fake,
    service: Arc<Service>,
}

impl World {
    async fn new(support: RuntimeSupport) -> Self {
        let scratch = Scratch::new();
        let files = Fake::start().await;
        let hub = testing::hub();
        let db = Db::open_in_memory().unwrap();
        let service = Self::open(&scratch, &hub, &db, &files, support);
        Self {
            scratch,
            hub,
            db,
            files,
            service,
        }
    }

    fn open(
        scratch: &Scratch,
        hub: &Hub,
        db: &Db,
        files: &Fake,
        support: RuntimeSupport,
    ) -> Arc<Service> {
        let service = Service::new(
            hub.clone(),
            db.clone(),
            Setup {
                dir: scratch.path().join("data").join(super::super::DIR),
                home: scratch.path().join("home"),
                models_dir: scratch.path().join("models"),
                hardware: m4_max(),
                support,
                files_from: files.base.clone(),
                install_runtime: false,
                openrouter: files.base.clone(),
            },
        )
        .unwrap();
        service.lock().catalog = small_catalog(&body());
        service.publish();
        service
    }

    /// A second service on the same folder and database, as after a
    /// restart.
    fn restart(&self) -> Arc<Service> {
        Self::open(
            &self.scratch,
            &self.hub,
            &self.db,
            &self.files,
            RuntimeSupport::Managed,
        )
    }

    fn model(&self) -> CatalogModel {
        self.service.lock().catalog.models[0].clone()
    }

    fn file(&self) -> CatalogFile {
        self.model().files[0].clone()
    }

    /// Where the model file goes.
    fn path(&self) -> PathBuf {
        download::path(&self.service.models_dir, &self.model(), &self.file())
    }

    /// The managed model's ID.
    fn model_id(&self) -> String {
        managed_model_id(&self.model().id, &self.file().quant)
    }

    /// Puts the whole model file in place, as a finished download.
    fn whole_file(&self) {
        let path = self.path();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, body()).unwrap();
        self.service.publish();
    }

    /// Serves the model file at the URL its download asks, cut once after
    /// `cut` bytes.
    fn serve_file(&self, cut: Option<usize>) {
        let model = self.model();
        let file = self.file();
        let route = format!("/{}/resolve/{}/{}", model.repo, model.commit, file.name);
        self.files.route(&route, Route::File { body: body(), cut });
    }

    fn local_models(&self) -> LocalModels {
        match self.hub.get(&EntityKey::LocalModels(self.hub.device().id)) {
            Some(Entity::LocalModels(models)) => models,
            other => panic!("no local models: {other:?}"),
        }
    }

    fn file_state(&self) -> Option<ModelFile> {
        self.local_models().files.into_iter().next()
    }

    fn server(&self, id: ModelServerId) -> Option<ModelServer> {
        match self.hub.get(&EntityKey::ModelServer(id))? {
            Entity::ModelServer(server) => Some(server),
            _ => None,
        }
    }

    fn account(&self, id: AccountId) -> Option<Account> {
        match self.hub.get(&EntityKey::Account(id))? {
            Entity::Account(account) => Some(account),
            _ => None,
        }
    }

    async fn act(&self, action: ModelAction) -> ActionOutcome {
        self.service.act(action).await
    }

    /// Waits until the model file shows `done`.
    async fn wait_for(&self, done: impl Fn(&ModelFile) -> bool) -> ModelFile {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(file) = self.file_state().filter(|file| done(file)) {
                return file;
            }
            assert!(
                Instant::now() < deadline,
                "the file never got there: {:?}",
                self.file_state()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

/// The first catalog model with one small file of `body`.
fn small_catalog(body: &[u8]) -> ModelCatalog {
    let mut catalog = catalog::builtin();
    let mut model = catalog.models.remove(0);
    let mut file = model.files.remove(0);
    file.bytes = body.len() as u64;
    file.sha256 = sha(body);
    model.files = vec![file];
    catalog.models = vec![model];
    catalog
}

/// A fake llama-server that runs local agents, with one model.
async fn model_server() -> Fake {
    let fake = Fake::start().await;
    fake.json(
        "/v1/models",
        200,
        &json!({"data": [{"id": "qwen3.6-35b-a3b@ud-q4_k_xl"}]}),
    );
    fake.json(
        "POST /v1/messages",
        200,
        &json!({"type": "message", "content": []}),
    );
    fake.json(
        "/props",
        200,
        &json!({"default_generation_settings": {"n_ctx": 32768}}),
    );
    fake
}

fn refusal(outcome: &ActionOutcome) -> &str {
    match outcome {
        ActionOutcome::Refused { reason } => reason,
        other => panic!("not refused: {other:?}"),
    }
}

#[tokio::test]
async fn a_server_you_add_keeps_its_token_out_of_the_database_and_goes_away_whole() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = model_server().await;
    let added = world
        .act(ModelAction::AddServer {
            label: "  ".into(),
            url: format!("{}/v1/", fake.base),
            token: Some(Secret::new("  sk-local \n".to_owned())),
            cloud: false,
        })
        .await;
    let ActionOutcome::ModelServerAdded { server: id } = added else {
        panic!("not added: {added:?}");
    };
    let server = world.server(id).unwrap();
    assert_eq!(server.base_url.as_deref(), Some(fake.base.as_str()));
    assert_eq!(
        server.label,
        fake.base.trim_start_matches("http://"),
        "named by its host"
    );
    assert!(server.token);
    assert_eq!(
        server.kind,
        ModelServerKind::External {
            flavor: ServerFlavor::LlamaCpp
        }
    );
    assert_eq!(server.probe.as_ref().unwrap().context, Some(32_768));
    let asked = fake.seen();
    let messages = asked
        .iter()
        .find(|seen| seen.path == "/v1/messages")
        .unwrap();
    assert_eq!(
        messages.header("authorization"),
        Some("Bearer sk-local"),
        "trimmed"
    );

    let account_id = world.service.account_of(id);
    let account = world.account(account_id).unwrap();
    assert_eq!(account.login, LoginKind::ModelServer);
    assert_eq!(account.vendor, Vendor::Claude);
    assert_eq!(account.model_server, Some(id));
    assert!(account.models.iter().all(|model| model.no_images));
    assert!(account.models[0].default);

    let login = world.service.login(account_id).unwrap();
    assert_eq!(login.base_url, fake.base);
    assert_eq!(login.token.expose(), "sk-local");
    assert_eq!(login.model.as_deref(), Some("qwen3.6-35b-a3b@ud-q4_k_xl"));
    assert_eq!(login.context, Some(32_768));
    assert!(login.lean, "fewer tools by default");
    assert!(!login.cloud && !server.cloud, "a server you run");
    let run = world.service.run_of(account_id, None, Some(1_000)).unwrap();
    assert_eq!(run.context_size, Some(32_768));
    assert_eq!(run.context_used, Some(1_000));
    assert!(!run.loading);

    let records = world.db.model_servers().unwrap();
    assert_eq!(records.len(), 1);
    assert!(!records[0].contains("sk-local"), "{}", records[0]);
    let token_file = world.service.dir.join("keys").join(token_name(id));
    assert!(token_file.is_file());

    let again = world
        .act(ModelAction::AddServer {
            label: "again".into(),
            url: fake.base.clone(),
            token: None,
            cloud: false,
        })
        .await;
    assert_eq!(refusal(&again), SAME_URL);

    assert_eq!(
        world.act(ModelAction::TestServer { server: id }).await,
        ActionOutcome::Done
    );
    assert_eq!(
        world.act(ModelAction::RemoveServer { server: id }).await,
        ActionOutcome::Done
    );
    assert!(world.server(id).is_none());
    assert!(world.account(account_id).is_none());
    assert!(world.db.model_servers().unwrap().is_empty());
    assert!(!token_file.exists());
    assert!(world.service.login(account_id).is_none());
}

/// Runs a Sign in with OpenRouter round whose code OpenRouter's fake
/// trades for `key`.
async fn sign_in_openrouter(world: &World, label: Option<&str>, key: &str) -> ActionOutcome {
    world.files.json(
        "POST /api/v1/auth/keys",
        200,
        &json!({"key": key, "user_id": "user-example"}),
    );
    let begun = world
        .act(ModelAction::BeginOpenRouterSignIn {
            label: label.map(str::to_owned),
            limit_cents: Some(2_500),
        })
        .await;
    let ActionOutcome::SignIn { sign_in, url, .. } = begun else {
        panic!("no round: {begun:?}");
    };
    assert!(
        url.starts_with(&format!("{}/auth?", world.files.base)),
        "{url}"
    );
    assert!(url.contains("limit=25.00"), "{url}");
    world
        .act(ModelAction::FinishOpenRouterSignIn {
            sign_in,
            code: Secret::new("code-example".into()),
        })
        .await
}

#[tokio::test]
async fn sign_in_with_openrouter_keeps_its_key_on_one_server() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    world.files.json(
        "/api/v1/models",
        200,
        &json!({"data": [{"id": "z-ai/glm-5.3-flash", "name": "Z.ai: GLM 5.3 Flash"}]}),
    );
    world.files.json(
        "/api/v1/key",
        200,
        &json!({"data": {"usage": 2.58, "usage_daily": 0.31, "usage_weekly": 1.2, "usage_monthly": 2.58, "limit": 10, "limit_remaining": 7.42, "limit_reset": "monthly"}}),
    );
    openrouter::fakes::add(&world.files.base);
    let credit_reads = || {
        world
            .files
            .seen()
            .iter()
            .filter(|seen| seen.path == "/api/v1/key")
            .count()
    };
    let added = sign_in_openrouter(&world, None, "sk-or-v1-first").await;
    let ActionOutcome::ModelServerAdded { server: id } = added else {
        panic!("not added: {added:?}");
    };
    let server = world.server(id).unwrap();
    assert_eq!(server.label, "OpenRouter");
    let base = format!("{}/api", world.files.base);
    assert_eq!(server.base_url.as_deref(), Some(base.as_str()));
    assert!(server.token);
    assert!(server.probe.is_some(), "tested once it's added");
    let account = world.service.account_of(id);
    assert_eq!(
        world.service.login(account).unwrap().token.expose(),
        "sk-or-v1-first"
    );
    let listed = world.files.seen();
    let models = listed
        .iter()
        .rfind(|seen| seen.path == "/api/v1/models")
        .unwrap();
    assert_eq!(
        models.header("authorization"),
        Some("Bearer sk-or-v1-first")
    );
    // Its credits are read once it's added, as for a server you add.
    let credits = world.server(id).unwrap().credits.unwrap();
    assert_eq!(credits.used_cents, 258);
    assert_eq!(credits.limit_cents, Some(1_000));
    assert_eq!(credit_reads(), 1);

    // Sign in again gives the same server the new key, and its name stays.
    let again = sign_in_openrouter(&world, Some("Renamed"), "sk-or-v1-second").await;
    assert_eq!(again, ActionOutcome::ModelServerAdded { server: id });
    assert_eq!(world.server(id).unwrap().label, "OpenRouter");
    assert_eq!(
        world.service.login(account).unwrap().token.expose(),
        "sk-or-v1-second"
    );
    // The new key's credits are read too.
    assert_eq!(credit_reads(), 2);
    let read = world
        .files
        .seen()
        .into_iter()
        .rfind(|seen| seen.path == "/api/v1/key")
        .unwrap();
    assert_eq!(read.header("authorization"), Some("Bearer sk-or-v1-second"));
    let records = world.db.model_servers().unwrap();
    assert_eq!(records.len(), 1);
    assert!(!records[0].contains("sk-or-v1"), "{}", records[0]);

    // A code OpenRouter refuses changes nothing.
    world.files.json(
        "POST /api/v1/auth/keys",
        403,
        &json!({"error": {"message": "Invalid code or code_verifier"}}),
    );
    let ActionOutcome::SignIn { sign_in, .. } = world
        .act(ModelAction::BeginOpenRouterSignIn {
            label: None,
            limit_cents: None,
        })
        .await
    else {
        panic!("no round");
    };
    let refused = world
        .act(ModelAction::FinishOpenRouterSignIn {
            sign_in,
            code: Secret::new("code-example".into()),
        })
        .await;
    assert!(refusal(&refused).contains("10 minutes"));
    assert_eq!(
        world.service.login(account).unwrap().token.expose(),
        "sk-or-v1-second"
    );
}

#[tokio::test]
async fn a_spending_limit_openrouter_cant_take_starts_no_round() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let refused = world
        .act(ModelAction::BeginOpenRouterSignIn {
            label: None,
            limit_cents: Some(0),
        })
        .await;
    assert!(refusal(&refused).contains("spending limit"));
}

#[tokio::test]
async fn a_probe_says_what_answers_and_keeps_nothing() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = model_server().await;
    let probed = world
        .act(ModelAction::ProbeServer {
            url: fake.base.clone(),
            token: Some(Secret::new(" sk-probe ".to_owned())),
        })
        .await;
    let ActionOutcome::ServerProbed {
        flavor,
        probe,
        models,
        cloud,
    } = probed
    else {
        panic!("not probed: {probed:?}");
    };
    assert_eq!(flavor, ServerFlavor::LlamaCpp);
    assert!(probe.apis.messages);
    assert_eq!(probe.error, None);
    assert_eq!(models[0].id, "qwen3.6-35b-a3b@ud-q4_k_xl");
    // A server on 127.0.0.1 isn't a known cloud host.
    assert!(!cloud);
    let asked = fake.seen();
    let messages = asked
        .iter()
        .find(|seen| seen.path == "/v1/messages")
        .unwrap();
    assert_eq!(messages.method, "POST");
    assert_eq!(messages.header("authorization"), Some("Bearer sk-probe"));

    assert!(world.service.lock().servers.is_empty());
    assert!(world.db.model_servers().unwrap().is_empty());
    let mut kept: Vec<_> = std::fs::read_dir(world.service.dir.join("keys"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    kept.sort();
    assert_eq!(kept, [LINKED_KEY, MANAGED_KEY], "no token kept");

    let bad = world
        .act(ModelAction::ProbeServer {
            url: "ftp://gpu-box.example.com".into(),
            token: None,
        })
        .await;
    assert_eq!(refusal(&bad), BAD_URL);
}

#[tokio::test]
async fn a_url_has_to_be_a_plain_server_and_this_macs_own_server_stays() {
    let world = World::new(RuntimeSupport::Managed).await;
    for url in [
        "ftp://gpu-box.example.com",
        "gpu-box.example.com:8080",
        "http://user:secret@gpu-box.example.com",
        "http://gpu-box.example.com/?key=1",
        "",
    ] {
        let outcome = world
            .act(ModelAction::AddServer {
                label: String::new(),
                url: url.into(),
                token: None,
                cloud: false,
            })
            .await;
        assert_eq!(refusal(&outcome), BAD_URL, "{url}");
    }
    assert_eq!(
        base_url(" https://gpu-box.example.com:8443/v1/ "),
        Some((
            "https://gpu-box.example.com:8443".to_owned(),
            "gpu-box.example.com:8443".to_owned()
        ))
    );
    assert_eq!(
        base_url("http://gpu-box.example.com/"),
        Some((
            "http://gpu-box.example.com".to_owned(),
            "gpu-box.example.com".to_owned()
        ))
    );

    let unknown = ModelServerId::derive("nothing");
    assert_eq!(
        refusal(
            &world
                .act(ModelAction::RemoveServer { server: unknown })
                .await
        ),
        NO_SERVER
    );
    assert_eq!(
        refusal(&world.act(ModelAction::TestServer { server: unknown }).await),
        NO_SERVER
    );
    let own = world.service.managed_id();
    assert_eq!(
        refusal(&world.act(ModelAction::RemoveServer { server: own }).await),
        OWN_SERVER
    );
}

#[tokio::test]
async fn this_macs_own_server_serves_its_whole_files_through_the_proxy() {
    let world = World::new(RuntimeSupport::Managed).await;
    let own = world.service.managed_id();
    let account_id = world.service.account_of(own);
    let server = world.server(own).unwrap();
    assert_eq!(server.kind, ModelServerKind::Managed);
    assert!(server.models.is_empty(), "nothing downloaded yet");
    assert!(
        world.account(account_id).is_none(),
        "no account without a model"
    );

    world.whole_file();
    let id = world.model_id();
    let server = world.server(own).unwrap();
    assert_eq!(server.models.len(), 1);
    assert_eq!(server.models[0].id, id);
    assert_eq!(server.models[0].load, Some(ModelLoad::Unloaded));
    let account = world.account(account_id).unwrap();
    assert_eq!(account.model_server, Some(own));
    assert_eq!(account.models[0].id, id);

    assert!(world.service.login(account_id).is_none(), "no proxy yet");
    *world.service.proxy.lock().unwrap() = Some(40_123);
    let login = world.service.login(account_id).unwrap();
    assert_eq!(login.base_url, "http://127.0.0.1:40123");
    let key = world.service.keys.read(MANAGED_KEY).unwrap().unwrap();
    assert_eq!(login.token.expose(), key.expose());
    assert!(login.token.expose().len() >= 32);
    let native = world.model().native_context;
    assert_eq!(login.context, Some(native.min(65_536)));
    assert_eq!(login.model.as_deref(), Some(id.as_str()));
    assert!(login.lean);
    let run = world.service.run_of(account_id, Some(&id), None).unwrap();
    assert_eq!(run.context_size, Some(native.min(65_536)));
    assert!(!run.loading);

    // Tests never install llama-server, so a load says it isn't there.
    let load = world
        .act(ModelAction::Load {
            server: own,
            model: id.clone(),
        })
        .await;
    assert_eq!(refusal(&load), NO_RUNTIME);
    assert_eq!(
        world.service.runner.load_of(&id),
        ModelLoad::Failed {
            reason: NO_RUNTIME.to_owned()
        }
    );
}

#[tokio::test]
async fn a_cut_download_resumes_and_a_deleted_one_takes_its_model_away() {
    let world = World::new(RuntimeSupport::Managed).await;
    let model = world.model();
    let file = world.file();
    world.serve_file(Some(50_000));
    assert_eq!(
        world
            .act(ModelAction::Download {
                model: model.id.clone(),
                file: file.name.clone(),
            })
            .await,
        ActionOutcome::Done
    );
    let cut = world
        .wait_for(|file| matches!(file.state, ModelFileState::Failed { .. }))
        .await;
    assert_eq!(cut.bytes_done, 50_000);
    assert_eq!(cut.bytes_total, body().len() as u64);
    assert!(world
        .server(world.service.managed_id())
        .unwrap()
        .models
        .is_empty());

    assert_eq!(
        world
            .act(ModelAction::ResumeDownload {
                model: model.id.clone(),
                file: file.name.clone(),
            })
            .await,
        ActionOutcome::Done
    );
    let done = world
        .wait_for(|file| file.state == ModelFileState::Ready)
        .await;
    assert_eq!(done.bytes_done, done.bytes_total);
    assert_eq!(std::fs::read(world.path()).unwrap(), body());
    let asked = world.files.seen();
    assert_eq!(asked.last().unwrap().header("range"), Some("bytes=50000-"));
    let own = world.service.managed_id();
    assert_eq!(world.server(own).unwrap().models[0].id, world.model_id());
    let account_id = world.service.account_of(own);
    assert!(world.account(account_id).is_some());

    assert_eq!(
        world
            .act(ModelAction::DeleteModel {
                model: model.id.clone(),
                file: file.name.clone(),
            })
            .await,
        ActionOutcome::Done
    );
    assert!(!world.path().exists());
    assert!(world.file_state().is_none());
    assert!(world.server(own).unwrap().models.is_empty());
    assert!(world.account(account_id).is_none());
}

#[tokio::test]
async fn a_download_needs_a_mac_room_and_a_catalog_file() {
    let world = World::new(RuntimeSupport::NoGpu).await;
    let model = world.model();
    let file = world.file();
    let no_gpu = world
        .act(ModelAction::Download {
            model: model.id.clone(),
            file: file.name.clone(),
        })
        .await;
    assert_eq!(refusal(&no_gpu), NOT_MANAGED);
    assert!(
        world.server(world.service.managed_id()).is_none(),
        "no own server"
    );

    let world = World::new(RuntimeSupport::Managed).await;
    let unknown = world
        .act(ModelAction::Download {
            model: model.id.clone(),
            file: "nothing.gguf".into(),
        })
        .await;
    assert_eq!(refusal(&unknown), NOT_IN_CATALOG);
    world.service.lock().catalog.models[0].files[0].bytes = 1 << 60;
    let huge = world
        .act(ModelAction::Download {
            model: model.id.clone(),
            file: file.name.clone(),
        })
        .await;
    assert!(refusal(&huge).contains("isn't room"), "{huge:?}");
    assert!(world.files.seen().is_empty(), "nothing fetched");
}

#[tokio::test]
async fn only_this_macs_own_server_loads_a_downloaded_model() {
    let world = World::new(RuntimeSupport::Managed).await;
    let fake = model_server().await;
    let ActionOutcome::ModelServerAdded { server: added } = world
        .act(ModelAction::AddServer {
            label: "GPU box".into(),
            url: fake.base.clone(),
            token: None,
            cloud: false,
        })
        .await
    else {
        panic!("not added");
    };
    let model = "qwen3.6-35b-a3b@ud-q4_k_xl".to_owned();
    for action in [
        ModelAction::Load {
            server: added,
            model: model.clone(),
        },
        ModelAction::Unload {
            server: added,
            model: model.clone(),
        },
    ] {
        assert_eq!(refusal(&world.act(action).await), ONLY_MANAGED);
    }
    let unknown = ModelServerId::derive("nothing");
    assert_eq!(
        refusal(
            &world
                .act(ModelAction::Load {
                    server: unknown,
                    model: model.clone(),
                })
                .await
        ),
        NO_SERVER
    );
    let own = world.service.managed_id();
    let missing = world
        .act(ModelAction::Load {
            server: own,
            model: world.model_id(),
        })
        .await;
    assert!(
        refusal(&missing).contains("isn't downloaded"),
        "{missing:?}"
    );
    // A server you added wants no token, so the agent sends a stand-in.
    let login = world
        .service
        .login(world.service.account_of(added))
        .unwrap();
    assert_eq!(login.token.expose(), NO_TOKEN);
}

#[tokio::test]
async fn a_part_file_shows_paused_and_a_failure_shows_why() {
    let world = World::new(RuntimeSupport::Managed).await;
    let part = download::part(&world.path());
    std::fs::create_dir_all(part.parent().unwrap()).unwrap();
    std::fs::write(&part, &body()[..1_000]).unwrap();
    world.service.publish();
    let paused = world.file_state().unwrap();
    assert_eq!(paused.state, ModelFileState::Paused);
    assert_eq!(paused.bytes_done, 1_000);

    let key = (world.model().id, world.file().name);
    world
        .service
        .lock()
        .failed
        .insert(key, "the checksum didn't match".to_owned());
    world.service.publish();
    assert_eq!(
        world.file_state().unwrap().state,
        ModelFileState::Failed {
            reason: "the checksum didn't match".to_owned()
        }
    );

    assert_eq!(
        world
            .act(ModelAction::PauseDownload {
                model: world.model().id,
                file: world.file().name,
            })
            .await,
        ActionOutcome::Done,
        "pausing what doesn't run changes nothing"
    );
}

#[tokio::test]
async fn a_restart_keeps_the_servers_their_tokens_the_key_and_the_port() {
    let world = World::new(RuntimeSupport::Managed).await;
    let fake = model_server().await;
    let ActionOutcome::ModelServerAdded { server: added } = world
        .act(ModelAction::AddServer {
            label: "GPU box".into(),
            url: fake.base.clone(),
            token: Some(Secret::new("sk-kept".to_owned())),
            cloud: false,
        })
        .await
    else {
        panic!("not added");
    };
    let key = world.service.key.expose().to_owned();
    let listener = world.service.bind().unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);

    let again = world.restart();
    assert_eq!(again.key.expose(), key);
    let server = again.lock().servers.get(&added).cloned().unwrap();
    assert_eq!(server.label, "GPU box");
    assert_eq!(server.device, world.hub.device().id);
    let login = again.login(again.account_of(added)).unwrap();
    assert_eq!(login.token.expose(), "sk-kept");
    let listener = again.bind().unwrap();
    assert_eq!(listener.local_addr().unwrap().port(), port);
    assert_eq!(
        std::fs::read_to_string(again.dir.join(PORT_FILE)).unwrap(),
        port.to_string()
    );
    assert_eq!(*again.proxy.lock().unwrap(), Some(port));
}

#[tokio::test]
async fn a_cloud_server_s_agents_get_every_tool_and_its_models_limits() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = model_server().await;
    fake.json(
        "PLAIN /v1/models",
        200,
        &json!({"data": [{"id": "qwen3.6-35b-a3b@ud-q4_k_xl", "top_provider": {"max_completion_tokens": 16384}}]}),
    );
    let ActionOutcome::ModelServerAdded { server: id } = world
        .act(ModelAction::AddServer {
            label: "Hosted".into(),
            url: fake.base.clone(),
            token: None,
            cloud: true,
        })
        .await
    else {
        panic!("not added");
    };
    let server = world.server(id).unwrap();
    assert!(server.cloud);
    assert_eq!(server.models[0].max_output, Some(16_384));
    let account = world.service.account_of(id);
    let login = world.service.login(account).unwrap();
    assert!(login.cloud);
    assert!(!login.lean, "Fewer tools covers local servers only");
    assert_eq!(
        login.max_outputs.get("qwen3.6-35b-a3b@ud-q4_k_xl"),
        Some(&16_384)
    );
    // The switch is kept.
    assert!(world.restart().lock().servers[&id].cloud);

    // A record from before the switch, on a known cloud host, is cloud
    // with no migration.
    {
        let mut state = world.service.lock();
        let kept = state.servers.get_mut(&id).unwrap();
        kept.cloud = false;
        kept.base_url = Some("https://openrouter.ai/api".into());
    }
    world.service.publish();
    assert!(world.server(id).unwrap().cloud);
    assert!(!world.service.login(account).unwrap().lean);
    // And one elsewhere with the switch off is a server you run.
    world.service.lock().servers.get_mut(&id).unwrap().base_url = Some(fake.base.clone());
    world.service.publish();
    assert!(!world.server(id).unwrap().cloud);
    assert!(world.service.login(account).unwrap().lean);
}

/// Turns "Linked devices can use this Mac's models" on or off.
fn let_linked(hub: &Hub, on: bool) {
    let Some(Entity::DeviceSettings(mut settings)) =
        hub.get(&EntityKey::DeviceSettings(hub.device().id))
    else {
        panic!("a hub has settings");
    };
    settings.local_models.linked_devices = on;
    hub.apply([Change::Upsert {
        value: Entity::DeviceSettings(settings),
    }]);
}

#[tokio::test]
async fn linked_devices_use_this_macs_models_only_while_the_switch_is_on() {
    let world = World::new(RuntimeSupport::Managed).await;
    let own = world.service.managed_id();
    let (socket, _far) = tokio::io::duplex(1024);
    assert_eq!(world.service.serve_linked(own, socket), Ok(()));
    assert_eq!(world.service.hold(own, &[world.model_id()]), Ok(()));

    let other = ModelServerId::derive("some other server");
    let (socket, _far) = tokio::io::duplex(1024);
    assert_eq!(
        world.service.serve_linked(other, socket),
        Err(SHARES_NONE.to_owned())
    );

    let_linked(&world.hub, false);
    let (socket, _far) = tokio::io::duplex(1024);
    let off = world.service.serve_linked(own, socket).unwrap_err();
    assert_eq!(
        off,
        "host doesn't let linked devices use its models. Turn on \"Linked devices can use this Mac's models\" in its Local models settings."
    );
    assert_eq!(world.service.hold(own, &[world.model_id()]), Err(off));

    // A device that runs no models of its own shares none.
    let devbox = World::new(RuntimeSupport::NoGpu).await;
    let (socket, _far) = tokio::io::duplex(1024);
    assert_eq!(
        devbox
            .service
            .serve_linked(devbox.service.managed_id(), socket),
        Err(SHARES_NONE.to_owned())
    );
}

/// The Mac's managed server, with one model, as the book shares it.
fn shared_mac(model: &str) -> SharedModels {
    SharedModels {
        device: DeviceId::derive("home mac"),
        name: "Home Mac".to_owned(),
        models: LinkedModels {
            server: ModelServerId::derive("model-server:home mac:managed"),
            label: "Home Mac".to_owned(),
            models: vec![ServerModel {
                id: model.to_owned(),
                label: "Qwen".to_owned(),
                catalog: None,
                context: Some(32_768),
                load: None,
                speed: None,
                max_output: None,
            }],
        },
    }
}

fn agent_on(account: AccountId, name: &str, activity: Activity, model: Option<&str>) -> Agent {
    Agent {
        id: AgentId::derive(name),
        workspace: WorkspaceId::derive("workspace"),
        branch: None,
        parent: None,
        vendor: Vendor::Claude,
        account: Some(account),
        model: model.map(str::to_owned),
        permission: None,
        session: None,
        vendor_session_id: None,
        control: Control::Held,
        pid: None,
        link: AgentLink::Live,
        title: name.to_owned(),
        activity,
        context: None,
        started_at: Timestamp(1),
        last_activity_at: Timestamp(1),
        inbox: Inbox::default(),
        origin: None,
        pulls: Vec::new(),
        taking_over: false,
        asleep: false,
        effort: None,
        running: None,
        moved: None,
        local: None,
        usage: None,
        update: None,
        worktree: None,
        ended_with: None,
        cli: None,
        queued_switch: None,
        mcp: None,
        notify: None,
        takes_messages: false,
        route: None,
    }
}

#[tokio::test]
async fn a_linked_macs_server_is_an_account_here_reached_with_this_devices_own_key() {
    let world = World::new(RuntimeSupport::NoGpu).await;
    let model = "qwen3.6-35b-a3b@ud-q4_k_xl";
    let mac = shared_mac(model);
    let server = mac.models.server;
    world.service.lock().linked = vec![mac];
    world.service.publish();

    let account_id = world.service.account_of(server);
    let account = world
        .account(account_id)
        .expect("an account for the Mac's models");
    assert_eq!(account.device, world.hub.device().id, "the agents run here");
    assert_eq!(account.model_server, Some(server));
    assert_eq!(account.label, "Home Mac");
    assert_eq!(account.models[0].id, model);
    assert!(world.service.accounts().contains(&account_id));

    assert!(world.service.login(account_id).is_none(), "no listener yet");
    *world.service.linked.lock().unwrap() = Some(40_200);
    let login = world.service.login(account_id).unwrap();
    assert_eq!(
        login.base_url,
        format!("http://127.0.0.1:40200/linked/{server}")
    );
    let own = world.service.keys.read(LINKED_KEY).unwrap().unwrap();
    assert_eq!(login.token.expose(), own.expose());
    assert!(login.token.expose().len() >= 32);
    let managed = world.service.keys.read(MANAGED_KEY).unwrap().unwrap();
    assert_ne!(login.token.expose(), managed.expose());
    assert_eq!(login.context, Some(32_768));
    assert_eq!(login.model.as_deref(), Some(model));
    assert!(login.lean);
    let run = world.service.run_of(account_id, None, Some(500)).unwrap();
    assert_eq!(run.context_size, Some(32_768));
    assert_eq!(run.context_used, Some(500));
    assert!(!run.loading);

    // Once the book stops sharing it, the account goes.
    world.service.lock().linked.clear();
    world.service.publish();
    assert!(world.account(account_id).is_none());
    assert!(world.service.login(account_id).is_none());
}

#[tokio::test]
async fn only_working_agents_ask_the_mac_to_keep_their_models() {
    let world = World::new(RuntimeSupport::NoGpu).await;
    let mac = shared_mac("qwen@q4");
    let account = world.service.account_of(mac.models.server);
    let other = AccountId::derive("another account");
    world.hub.apply(
        [
            agent_on(account, "busy", Activity::Busy, None),
            agent_on(account, "starting", Activity::Starting, Some("other@q8")),
            agent_on(account, "idle", Activity::Idle, Some("idle@q4")),
            agent_on(other, "elsewhere", Activity::Busy, Some("elsewhere@q4")),
        ]
        .map(|agent| Change::Upsert {
            value: Entity::Agent(agent),
        }),
    );
    assert_eq!(
        world.service.working(account, Some("qwen@q4")),
        ["other@q8", "qwen@q4"]
    );
}

#[tokio::test]
async fn the_linked_listener_keeps_its_port_and_its_own_key() {
    let world = World::new(RuntimeSupport::NoGpu).await;
    let listener = world.service.bind_linked().unwrap();
    let address = listener.local_addr().unwrap();
    assert!(address.ip().is_loopback());
    drop(listener);
    let key = world.service.linked_key.expose().to_owned();
    assert_ne!(key, world.service.key.expose());

    let again = World::open(
        &world.scratch,
        &world.hub,
        &world.db,
        &world.files,
        RuntimeSupport::NoGpu,
    );
    assert_eq!(again.linked_key.expose(), key);
    let listener = again.bind_linked().unwrap();
    assert_eq!(listener.local_addr().unwrap().port(), address.port());
    assert_eq!(*again.linked.lock().unwrap(), Some(address.port()));
    assert_eq!(*again.proxy.lock().unwrap(), None);
}

/// A fake OpenRouter: a server that runs local agents and answers for its
/// key's credits, with a $10 monthly limit.
async fn open_router() -> Fake {
    let fake = model_server().await;
    fake.json(
        "/v1/key",
        200,
        &json!({"data": {"usage": 2.58, "usage_daily": 0.31, "usage_weekly": 1.2, "usage_monthly": 2.58, "limit": 10, "limit_remaining": 7.42, "limit_reset": "monthly"}}),
    );
    openrouter::fakes::add(&fake.base);
    fake
}

/// How many times the fake was asked for its key's credits.
fn credit_reads(fake: &Fake) -> usize {
    fake.seen()
        .iter()
        .filter(|seen| seen.path == "/v1/key")
        .count()
}

#[tokio::test]
async fn an_openrouter_key_s_credits_show_on_its_server_and_a_failed_read_keeps_them() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = open_router().await;
    let added = world
        .act(ModelAction::AddServer {
            label: "OpenRouter".into(),
            url: fake.base.clone(),
            token: Some(Secret::new("sk-or-v1-example".to_owned())),
            cloud: false,
        })
        .await;
    let ActionOutcome::ModelServerAdded { server: id } = added else {
        panic!("not added: {added:?}");
    };
    let shown = world.server(id).unwrap().credits.unwrap();
    assert_eq!(shown.used_cents, 258);
    assert_eq!(shown.today_cents, Some(31));
    assert_eq!(shown.limit_cents, Some(1_000));
    assert_eq!(shown.remaining_cents, Some(742));
    assert_eq!(shown.resets.as_deref(), Some("monthly"));
    assert_eq!(shown.error, None);
    let asked = fake.seen();
    let read = asked.iter().find(|seen| seen.path == "/v1/key").unwrap();
    assert_eq!(
        read.header("authorization"),
        Some("Bearer sk-or-v1-example")
    );
    assert_eq!(credit_reads(&fake), 1, "read once, right after it's added");
    let records = world.db.model_servers().unwrap();
    assert!(!records[0].contains("used_cents"), "kept in memory only");

    // A turn's end within the minute reads nothing yet.
    world.service.turn_ended(world.service.account_of(id));
    world.service.read_due_credits();
    assert_eq!(credit_reads(&fake), 1);

    // A Test reads again, and a failure keeps the figures with why.
    fake.json("/v1/key", 500, &json!({}));
    let tested = world.act(ModelAction::TestServer { server: id }).await;
    assert_eq!(tested, ActionOutcome::Done);
    assert_eq!(credit_reads(&fake), 2);
    let shown = world.server(id).unwrap().credits.unwrap();
    assert_eq!(shown.used_cents, 258);
    assert!(shown.error.unwrap().contains("500"));

    // After a 429 even a Test waits.
    fake.json("/v1/key", 429, &json!({}));
    world.act(ModelAction::TestServer { server: id }).await;
    world.act(ModelAction::TestServer { server: id }).await;
    assert_eq!(credit_reads(&fake), 3);
    let shown = world.server(id).unwrap().credits.unwrap();
    assert!(shown.error.unwrap().contains("wait"));

    // A restarted maxd reads them once it has the server.
    fake.json(
        "/v1/key",
        200,
        &json!({"data": {"usage": 3.1, "limit": null, "limit_remaining": null}}),
    );
    let again = world.restart();
    assert_eq!(
        world.server(id).unwrap().credits,
        None,
        "none before a read"
    );
    again.read_due_credits();
    let deadline = Instant::now() + Duration::from_secs(10);
    let shown = loop {
        if let Some(shown) = world.server(id).and_then(|server| server.credits) {
            break shown;
        }
        assert!(Instant::now() < deadline, "the credits never showed");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(shown.used_cents, 310);
    assert_eq!(shown.limit_cents, None);
    assert_eq!(credit_reads(&fake), 4);
}

#[tokio::test]
async fn only_an_openrouter_server_with_a_token_has_its_credits_read() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let other = model_server().await;
    other.json("/v1/key", 200, &json!({"data": {"usage": 1}}));
    let tokenless = open_router().await;
    for (fake, token) in [
        (&other, Some(Secret::new("sk-local".to_owned()))),
        (&tokenless, None),
    ] {
        let added = world
            .act(ModelAction::AddServer {
                label: String::new(),
                url: fake.base.clone(),
                token,
                cloud: false,
            })
            .await;
        let ActionOutcome::ModelServerAdded { server: id } = added else {
            panic!("not added: {added:?}");
        };
        world.act(ModelAction::TestServer { server: id }).await;
        world.service.read_due_credits();
        assert_eq!(world.server(id).unwrap().credits, None);
        assert_eq!(credit_reads(fake), 0);
    }
}

/// How many times the fake was asked for the account's balance.
fn balance_reads(fake: &Fake) -> usize {
    fake.seen()
        .iter()
        .filter(|seen| seen.path == "/v1/credits")
        .count()
}

/// Adds the fake OpenRouter with its token, and answers its ID.
async fn add_open_router(world: &World, fake: &Fake) -> ModelServerId {
    let added = world
        .act(ModelAction::AddServer {
            label: "OpenRouter".into(),
            url: fake.base.clone(),
            token: Some(Secret::new("sk-or-v1-example".to_owned())),
            cloud: false,
        })
        .await;
    let ActionOutcome::ModelServerAdded { server } = added else {
        panic!("not added: {added:?}");
    };
    server
}

fn set_admin_key(server: ModelServerId, key: Option<&str>) -> ModelAction {
    ModelAction::SetServerAdminKey {
        server,
        key: key.map(|key| Secret::new(key.to_owned())),
    }
}

#[tokio::test]
async fn an_admin_key_shows_the_account_s_balance_until_it_s_removed() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = open_router().await;
    fake.json(
        "/v1/credits",
        200,
        &json!({"data": {"total_credits": 10, "total_usage": 2.58}}),
    );
    let id = add_open_router(&world, &fake).await;
    assert_eq!(balance_reads(&fake), 0, "no admin key, no balance read");

    let set = world
        .act(set_admin_key(id, Some("  sk-or-v1-admin \n")))
        .await;
    assert_eq!(set, ActionOutcome::Done);
    assert_eq!(balance_reads(&fake), 1, "checked once");
    let server = world.server(id).unwrap();
    assert!(server.admin_key);
    let shown = server.credits.unwrap();
    assert_eq!(shown.balance_cents, Some(742));
    assert_eq!(shown.bought_cents, Some(1_000));
    assert_eq!(shown.used_cents, 258);
    let kept = world.service.keys.read(&admin_name(id)).unwrap().unwrap();
    assert_eq!(kept.expose(), "sk-or-v1-admin");
    let record = &world.db.model_servers().unwrap()[0];
    assert!(!record.contains("sk-or-v1-admin"));

    // Later reads take the balance too, with the admin key.
    fake.json(
        "/v1/credits",
        200,
        &json!({"data": {"total_credits": 10, "total_usage": 3}}),
    );
    world.act(ModelAction::TestServer { server: id }).await;
    assert_eq!(balance_reads(&fake), 2);
    let asked = fake.seen();
    let read = asked
        .iter()
        .rfind(|seen| seen.path == "/v1/credits")
        .unwrap();
    assert_eq!(read.header("authorization"), Some("Bearer sk-or-v1-admin"));
    let shown = world.server(id).unwrap().credits.unwrap();
    assert_eq!(shown.balance_cents, Some(700));

    // A restart keeps the admin key.
    let again = world.restart();
    assert!(world.server(id).unwrap().admin_key);
    drop(again);

    // Remove takes it away, and the balance with it.
    let removed = world.act(set_admin_key(id, None)).await;
    assert_eq!(removed, ActionOutcome::Done);
    let server = world.server(id).unwrap();
    assert!(!server.admin_key);
    assert_eq!(server.credits.unwrap().balance_cents, None);
    assert_eq!(world.service.keys.read(&admin_name(id)).unwrap(), None);
}

#[tokio::test]
async fn an_admin_key_openrouter_turns_down_is_refused_and_not_kept() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = open_router().await;
    fake.json(
        "/v1/credits",
        403,
        &json!({"error": {"code": 403, "message": "Only management keys can perform this operation."}}),
    );
    let id = add_open_router(&world, &fake).await;
    let set = world.act(set_admin_key(id, Some("sk-or-v1-normal"))).await;
    let ActionOutcome::Refused { reason } = set else {
        panic!("kept a key OpenRouter turned down: {set:?}");
    };
    assert!(reason.contains("admin key"), "{reason}");
    assert!(!reason.contains("sk-or"));
    assert!(!world.server(id).unwrap().admin_key);
    assert_eq!(world.service.keys.read(&admin_name(id)).unwrap(), None);

    // A 429 refuses it too, and asks to try again.
    fake.json("/v1/credits", 429, &json!({}));
    let set = world.act(set_admin_key(id, Some("sk-or-v1-admin"))).await;
    let ActionOutcome::Refused { reason } = set else {
        panic!("kept an unchecked key: {set:?}");
    };
    assert!(reason.contains("Try again"), "{reason}");
    assert_eq!(world.service.keys.read(&admin_name(id)).unwrap(), None);

    // A server that isn't OpenRouter takes none, and asks nothing.
    let other = model_server().await;
    let added = world
        .act(ModelAction::AddServer {
            label: String::new(),
            url: other.base.clone(),
            token: Some(Secret::new("sk-local".to_owned())),
            cloud: false,
        })
        .await;
    let ActionOutcome::ModelServerAdded { server: local } = added else {
        panic!("not added: {added:?}");
    };
    let set = world
        .act(set_admin_key(local, Some("sk-or-v1-admin")))
        .await;
    assert!(matches!(set, ActionOutcome::Refused { .. }), "{set:?}");
    assert_eq!(balance_reads(&other), 0);
}

#[tokio::test]
async fn removing_a_server_removes_its_admin_key() {
    let world = World::new(RuntimeSupport::UrlOnly).await;
    let fake = open_router().await;
    fake.json(
        "/v1/credits",
        200,
        &json!({"data": {"total_credits": 10, "total_usage": 2.58}}),
    );
    let id = add_open_router(&world, &fake).await;
    let set = world.act(set_admin_key(id, Some("sk-or-v1-admin"))).await;
    assert_eq!(set, ActionOutcome::Done);
    assert!(world.service.keys.read(&admin_name(id)).unwrap().is_some());
    let removed = world.act(ModelAction::RemoveServer { server: id }).await;
    assert_eq!(removed, ActionOutcome::Done);
    assert_eq!(world.service.keys.read(&admin_name(id)).unwrap(), None);
    assert_eq!(world.service.keys.read(&token_name(id)).unwrap(), None);
}
