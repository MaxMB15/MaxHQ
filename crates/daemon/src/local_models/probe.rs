// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Probing a model server: which models it lists, which APIs answer, its
//! context size and each model's output limit. A local agent is Claude
//! Code, so a server without the Anthropic Messages API (`/v1/messages`)
//! can't run one, and the probe says so. A server that wants a token gets
//! it both ways servers read one: `Authorization: Bearer` and `x-api-key`.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use maxhq_protocol::drafts::DraftAsk;
use maxhq_protocol::local_models::{
    ModelCatalog, ServerApis, ServerFlavor, ServerModel, ServerProbe,
};
use maxhq_protocol::secret::Secret;
use maxhq_protocol::time::Timestamp;
use serde_json::{json, Value};

use super::catalog;

/// How long a list or settings call may take.
const LOOK: Duration = Duration::from_secs(10);
/// How long a 1-token call may take: a server may load the model first.
const TRY: Duration = Duration::from_secs(120);
/// How many models the probe asks for on each page after the first of a
/// list that comes in pages: the most the Anthropic Models API gives.
const PAGE: &str = "1000";
/// How many pages the probe reads after the first, so a server that always
/// says it has more can't keep it asking.
const MORE_PAGES: usize = 20;

/// What a probe found.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    /// The probe as the server's entity shows it.
    pub probe: ServerProbe,
    /// What answers there.
    pub flavor: ServerFlavor,
    /// The models it lists, matched to the catalog where they can be.
    pub models: Vec<ServerModel>,
}

/// Probes the server at `base`. A managed server is only asked for the
/// Messages API; it's llama-server, so chat and responses answer too. A
/// cloud server is also asked for its OpenAI-style model list, which gives
/// each model's output limit where the Anthropic-style one may not.
pub async fn probe(
    base: &str,
    token: Option<&Secret>,
    catalog: &ModelCatalog,
    managed: bool,
    cloud: bool,
) -> Found {
    let base = base.trim_end_matches('/');
    let at = Timestamp::now();
    let listed = model_list(base, token).await;
    let tags = get(base, "/api/tags", token).await;
    let ollama = tags
        .as_ref()
        .ok()
        .and_then(|v| v.get("models"))
        .and_then(Value::as_array)
        .cloned();
    let mut models = match (&listed, &ollama) {
        (Ok(list), _) => listed_models(list),
        (Err(_), Some(tags)) => tags
            .iter()
            .filter_map(|m| m.get("name").and_then(Value::as_str))
            .map(|id| Listed {
                id: id.to_owned(),
                label: None,
                context: None,
                max_output: None,
            })
            .collect(),
        (Err(_), None) => Vec::new(),
    };
    // vLLM's list names each model's context as `max_model_len`.
    let vllm = listed
        .as_ref()
        .is_ok_and(|list| list.iter().any(|m| m.get("max_model_len").is_some()));
    if let (Err(Fail::Refused(status)), None) = (&listed, &ollama) {
        let error = if *status == 401 || *status == 403 {
            "The server wants a token, or a different one.".to_owned()
        } else if (300..400).contains(status) {
            "The server redirects to another address. Enter that address as its URL, because the token never follows a redirect.".to_owned()
        } else {
            format!("The server answered {status} for its model list.")
        };
        return failed(at, error);
    }
    if let (Err(Fail::Unreachable(why)), None) = (&listed, &ollama) {
        return failed(at, format!("Couldn't reach the server: {why}"));
    }
    let first = models.first().map(|m| m.id.clone());
    let mut apis = ServerApis::default();
    if let Some(model) = first.as_deref() {
        apis.messages = post(
            base,
            "/v1/messages",
            token,
            &json!({"model": model, "max_tokens": 1, "messages": [{"role": "user", "content": "Hi"}]}),
        )
        .await
        .is_some_and(|v| v.get("content").is_some() || v.get("type").and_then(Value::as_str) == Some("message"));
        if managed {
            apis.chat = true;
            apis.responses = true;
        } else {
            apis.chat = post(
                base,
                "/v1/chat/completions",
                token,
                &json!({"model": model, "max_tokens": 1, "messages": [{"role": "user", "content": "Hi"}]}),
            )
            .await
            .is_some_and(|v| v.get("choices").is_some());
            apis.responses = post(
                base,
                "/v1/responses",
                token,
                &json!({"model": model, "max_output_tokens": 16, "input": "Hi"}),
            )
            .await
            .is_some_and(|v| v.get("output").is_some());
        }
    }
    let props = get(base, "/props", token).await.ok();
    let llama_ctx = props.as_ref().and_then(|p| {
        p.pointer("/default_generation_settings/n_ctx")
            .or_else(|| p.get("n_ctx"))
            .and_then(Value::as_u64)
    });
    let lm_studio = match (&ollama, llama_ctx) {
        (None, None) => get(base, "/api/v0/models", token).await.ok(),
        _ => None,
    };
    let running = match &ollama {
        Some(_) => get(base, "/api/ps", token).await.ok(),
        None => None,
    };
    let flavor = if ollama.is_some() {
        ServerFlavor::Ollama
    } else if llama_ctx.is_some() {
        ServerFlavor::LlamaCpp
    } else if lm_studio.is_some() {
        ServerFlavor::LmStudio
    } else if vllm {
        ServerFlavor::Vllm
    } else {
        ServerFlavor::Other
    };
    // Each model's context: what the server says it runs at.
    for model in &mut models {
        if model.context.is_none() {
            model.context = lm_studio
                .as_ref()
                .and_then(|v| {
                    per_model(
                        v,
                        "data",
                        "id",
                        &model.id,
                        &["loaded_context_length", "max_context_length"],
                    )
                })
                .or_else(|| {
                    running.as_ref().and_then(|v| {
                        per_model(v, "models", "name", &model.id, &["context_length"])
                    })
                });
        }
    }
    let context = llama_ctx
        .and_then(|n| u32::try_from(n).ok())
        .or_else(|| models.first().and_then(|m| m.context));
    if cloud && !models.is_empty() {
        output_limits(base, token, &mut models).await;
    }
    let models = models
        .into_iter()
        .map(|m| ServerModel {
            label: m.label.unwrap_or_else(|| m.id.clone()),
            catalog: catalog::recognize(catalog, &m.id),
            context: m.context.or(context),
            load: None,
            speed: None,
            max_output: m.max_output,
            id: m.id,
        })
        .collect();
    let error = (!apis.messages).then(|| {
        if first.is_none() {
            "The server lists no models.".to_owned()
        } else {
            "The server doesn't answer the Anthropic Messages API (/v1/messages), which a local agent needs.".to_owned()
        }
    });
    Found {
        probe: ServerProbe {
            at,
            apis,
            context,
            error,
        },
        flavor,
        models,
    }
}

fn failed(at: Timestamp, error: String) -> Found {
    Found {
        probe: ServerProbe {
            at,
            apis: ServerApis::default(),
            context: None,
            error: Some(error),
        },
        flavor: ServerFlavor::Other,
        models: Vec::new(),
    }
}

/// One model a server's list names.
struct Listed {
    id: String,
    /// The name it gives the model, where it gives one besides the id.
    label: Option<String>,
    /// The context the list gives it.
    context: Option<u32>,
    /// The most it writes in one answer, where a list says and it's below
    /// the context.
    max_output: Option<u32>,
}

/// Fills in each model's output limit from a cloud server's OpenAI-style
/// model list, which OpenRouter answers at the same path when the request
/// has no `anthropic-version`. Its entries name a model without the
/// Anthropic-style list's `anthropic/` and `[1m]`, and give the limit as
/// `top_provider.max_completion_tokens`. Where both lists give one, the
/// smaller wins. A list that fails leaves the limits as they are.
async fn output_limits(base: &str, token: Option<&Secret>, models: &mut [Listed]) {
    let url = format!("{base}/v1/models");
    let Ok(page) = fetch(request(reqwest::Method::GET, &url, token, false)).await else {
        return;
    };
    let entries = entries_of(&page);
    let limits: HashMap<&str, u32> = entries
        .iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(Value::as_str)?;
            let limit = m
                .pointer("/top_provider/max_completion_tokens")
                .and_then(Value::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0)?;
            Some((id, limit))
        })
        .collect();
    for model in models {
        let id = untagged(&model.id);
        let found = limits.get(id).or_else(|| {
            id.strip_prefix("anthropic/")
                .and_then(|bare| limits.get(bare))
        });
        if let Some(&limit) = found {
            model.max_output = Some(model.max_output.map_or(limit, |had| had.min(limit)));
        }
    }
}

/// A model's ID without a trailing tag in brackets, such as the `[1m]` an
/// Anthropic-style list puts on a model with a 1M context.
fn untagged(id: &str) -> &str {
    match id.strip_suffix(']').and_then(|rest| rest.rfind('[')) {
        Some(open) => &id[..open],
        None => id,
    }
}

/// Every entry of the server's model list. An OpenAI-style list comes
/// whole. An Anthropic-style one, which OpenRouter answers when it sees
/// `anthropic-version`, comes 20 to a page with `has_more` and `last_id`,
/// so the probe asks for the rest after that id until the server says
/// there are no more. A later page that fails, or that starts over, ends
/// the list where it got to.
async fn model_list(base: &str, token: Option<&Secret>) -> Result<Vec<Value>, Fail> {
    let mut page = get(base, "/v1/models", token).await?;
    let mut entries = entries_of(&page);
    for _ in 0..MORE_PAGES {
        if page.get("has_more").and_then(Value::as_bool) != Some(true) {
            break;
        }
        let Some(last) = page.get("last_id").and_then(Value::as_str) else {
            break;
        };
        let query = [("limit", PAGE), ("after_id", last)];
        let Ok(next) = get_with(base, "/v1/models", &query, token).await else {
            break;
        };
        if next.get("last_id").and_then(Value::as_str) == Some(last) {
            break;
        }
        let more = entries_of(&next);
        if more.is_empty() {
            break;
        }
        entries.extend(more);
        page = next;
    }
    Ok(entries)
}

/// The entries of one page of a model list.
fn entries_of(page: &Value) -> Vec<Value> {
    page.get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// The models a list names, each once, with its name where the list gives
/// one (the Anthropic Models API's `display_name`), a context size where it
/// gives one (vLLM's `max_model_len`, the Anthropic Models API's
/// `max_input_tokens`, or `context_length`), and the most a model writes in
/// one answer where it gives that below the context (the Anthropic Models
/// API's `max_tokens`). llama-server's `meta.n_ctx_train` is the training
/// size, so it's left out.
fn listed_models(list: &[Value]) -> Vec<Listed> {
    let mut seen = HashSet::new();
    list.iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(Value::as_str)?;
            if !seen.insert(id) {
                return None;
            }
            let label = m
                .get("display_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty() && *name != id)
                .map(str::to_owned);
            let context = ["max_model_len", "max_input_tokens", "context_length"]
                .iter()
                .find_map(|k| m.get(*k).and_then(Value::as_u64))
                .and_then(|n| u32::try_from(n).ok());
            // A list that gives the whole context as `max_tokens` says
            // nothing about one answer, so that's left out.
            let max_output = m
                .get("max_tokens")
                .and_then(Value::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0 && context.is_some_and(|c| *n < c));
            Some(Listed {
                id: id.to_owned(),
                label,
                context,
                max_output,
            })
        })
        .collect()
}

/// A number one model's entry in a list gives, under the first of `keys`
/// it has.
fn per_model(list: &Value, field: &str, name: &str, id: &str, keys: &[&str]) -> Option<u32> {
    let entry = list
        .get(field)?
        .as_array()?
        .iter()
        .find(|m| m.get(name).and_then(Value::as_str) == Some(id))?;
    keys.iter()
        .find_map(|k| entry.get(*k).and_then(Value::as_u64))
        .and_then(|n| u32::try_from(n).ok())
}

/// Why a call got no JSON.
#[derive(Debug)]
enum Fail {
    Unreachable(String),
    Refused(u16),
}

/// A request to a server, with the token both ways and, when `anthropic`,
/// the `anthropic-version` header that asks for the Anthropic API's shapes.
fn request(
    method: reqwest::Method,
    url: &str,
    token: Option<&Secret>,
    anthropic: bool,
) -> reqwest::RequestBuilder {
    let mut request = super::http()
        .request(method, url)
        .header("accept", "application/json");
    if anthropic {
        request = request.header("anthropic-version", "2023-06-01");
    }
    if let Some(token) = token {
        request = request
            .bearer_auth(token.expose())
            .header("x-api-key", token.expose());
    }
    request
}

async fn get(base: &str, path: &str, token: Option<&Secret>) -> Result<Value, Fail> {
    get_with(base, path, &[], token).await
}

/// [`get`] with `query` after the path, each value encoded.
async fn get_with(
    base: &str,
    path: &str,
    query: &[(&str, &str)],
    token: Option<&Secret>,
) -> Result<Value, Fail> {
    let mut url = format!("{base}{path}");
    if !query.is_empty() {
        url.push('?');
        url.push_str(
            &url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(query)
                .finish(),
        );
    }
    fetch(request(reqwest::Method::GET, &url, token, true)).await
}

/// The JSON a GET answers.
async fn fetch(request: reqwest::RequestBuilder) -> Result<Value, Fail> {
    let answer = request
        .timeout(LOOK)
        .send()
        .await
        .map_err(|err| Fail::Unreachable(crate::tools::install::fetch::plain(&err)))?;
    if !answer.status().is_success() {
        return Err(Fail::Refused(answer.status().as_u16()));
    }
    let text = answer.text().await.map_err(|_| Fail::Refused(200))?;
    serde_json::from_str(&text).map_err(|_| Fail::Refused(200))
}

async fn post(base: &str, path: &str, token: Option<&Secret>, body: &Value) -> Option<Value> {
    let answer = request(reqwest::Method::POST, &format!("{base}{path}"), token, true)
        .timeout(TRY)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .ok()?;
    if !answer.status().is_success() {
        return None;
    }
    serde_json::from_str(&answer.text().await.ok()?).ok()
}

/// The most tokens a draft takes, with room for a model that thinks first
/// whatever it's told.
const DRAFT_TOKENS: u32 = 2_000;

/// What `model` on the server at `base` writes for `ask`, or why it wrote
/// nothing.
pub async fn write(
    base: &str,
    token: &Secret,
    model: &str,
    ask: &DraftAsk,
) -> Result<String, String> {
    let url = format!("{}/v1/messages", base.trim_end_matches('/'));
    let body = json!({
        "model": model,
        "max_tokens": DRAFT_TOKENS,
        "thinking": {"type": "disabled"},
        "system": ask.system,
        "messages": [{"role": "user", "content": ask.text}],
    });
    let answer = request(reqwest::Method::POST, &url, Some(token), true)
        .timeout(TRY)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|err| {
            let why = crate::tools::install::fetch::plain(&err);
            format!("Couldn't reach the model server: {why}")
        })?;
    let status = answer.status();
    let said: Value = answer
        .text()
        .await
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if !status.is_success() {
        let why = said.pointer("/error/message").and_then(Value::as_str);
        return Err(match why {
            Some(why) => format!("The model server says: {}", start_of(why)),
            None => format!("The model server answered {}.", status.as_u16()),
        });
    }
    // Only the text: a model that thinks sends its thoughts beside it.
    let text: String = said["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| part["text"].as_str())
        .collect();
    if text.trim().is_empty() {
        return Err("The model wrote nothing.".to_owned());
    }
    Ok(text.trim().to_owned())
}

/// The start of a server's own words, enough to know what it's about.
fn start_of(words: &str) -> String {
    words.chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Fake, Route};
    use super::*;

    fn catalog() -> ModelCatalog {
        catalog::builtin()
    }

    fn draft() -> DraftAsk {
        DraftAsk {
            system: "Write a commit message.".into(),
            text: "The change, 1 files:\nmenu.ts +2 -1".into(),
            model: None,
        }
    }

    #[tokio::test]
    async fn a_server_writes_a_draft_in_one_answer() {
        let fake = Fake::start().await;
        fake.json(
            "POST /v1/messages",
            200,
            &json!({"type": "message", "content": [
                {"type": "thinking", "thinking": "Hm."},
                {"type": "text", "text": "Keep the menu open\n"},
            ]}),
        );
        let token = Secret::new("sk-local".to_owned());
        let text = write(&fake.base, &token, "qwen3.6", &draft()).await;
        assert_eq!(text, Ok("Keep the menu open".to_owned()));
        let asked = fake.seen();
        assert_eq!(asked[0].header("x-api-key"), Some("sk-local"));
        let body: Value = serde_json::from_str(&asked[0].body).unwrap();
        assert_eq!(body["model"], "qwen3.6");
        assert_eq!(body["system"], draft().system);
        assert_eq!(body["messages"][0]["content"], draft().text);
    }

    #[tokio::test]
    async fn a_server_that_writes_no_draft_says_why() {
        let fake = Fake::start().await;
        let token = Secret::new("sk-local".to_owned());
        fake.json(
            "POST /v1/messages",
            429,
            &json!({"type": "error", "error": {"message": "Out of credits"}}),
        );
        let failed = write(&fake.base, &token, "qwen3.6", &draft()).await;
        assert_eq!(
            failed,
            Err("The model server says: Out of credits".to_owned())
        );
        fake.json("POST /v1/messages", 200, &json!({"content": []}));
        let failed = write(&fake.base, &token, "qwen3.6", &draft()).await;
        assert_eq!(failed, Err("The model wrote nothing.".to_owned()));
    }

    #[tokio::test]
    async fn a_llama_server_runs_a_local_agent() {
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
        fake.json("POST /v1/chat/completions", 200, &json!({"choices": []}));
        fake.json("POST /v1/responses", 200, &json!({"output": []}));
        fake.json(
            "/props",
            200,
            &json!({"default_generation_settings": {"n_ctx": 65536}}),
        );
        let token = Secret::new("sk-local".to_owned());
        let found = probe(&fake.base, Some(&token), &catalog(), false, false).await;
        assert_eq!(found.flavor, ServerFlavor::LlamaCpp);
        assert!(found.probe.apis.messages && found.probe.apis.chat && found.probe.apis.responses);
        assert_eq!(found.probe.context, Some(65_536));
        assert_eq!(found.probe.error, None);
        let model = &found.models[0];
        assert_eq!(
            model.catalog.as_ref().unwrap().file,
            "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"
        );
        assert_eq!(model.context, Some(65_536));
        let asked = fake.seen();
        let messages = asked.iter().find(|s| s.path == "/v1/messages").unwrap();
        assert_eq!(messages.header("authorization"), Some("Bearer sk-local"));
        assert_eq!(messages.header("x-api-key"), Some("sk-local"));
        assert!(messages.body.contains("\"max_tokens\":1"));
    }

    #[tokio::test]
    async fn an_openai_only_server_cant_run_a_local_agent_and_says_why() {
        let fake = Fake::start().await;
        fake.json(
            "/v1/models",
            200,
            &json!({"data": [{"id": "gpt-oss-20b", "max_model_len": 131072, "owned_by": "vllm"}]}),
        );
        fake.json("POST /v1/chat/completions", 200, &json!({"choices": []}));
        let found = probe(&fake.base, None, &catalog(), false, false).await;
        assert_eq!(found.flavor, ServerFlavor::Vllm);
        assert!(!found.probe.apis.messages);
        assert!(found.probe.apis.chat);
        assert!(!found.probe.apis.responses);
        assert_eq!(found.probe.context, Some(131_072));
        assert!(found.probe.error.unwrap().contains("/v1/messages"));
        assert_eq!(
            found.models[0].catalog.as_ref().unwrap().model,
            "gpt-oss-20b"
        );
        // No token, no auth headers.
        assert!(fake
            .seen()
            .iter()
            .all(|s| s.header("authorization").is_none()));
    }

    #[tokio::test]
    async fn ollama_is_known_by_its_tags() {
        let fake = Fake::start().await;
        fake.json(
            "/api/tags",
            200,
            &json!({"models": [{"name": "qwen3.6:35b-a3b"}, {"name": "llama3.2:3b"}]}),
        );
        fake.json(
            "/v1/models",
            200,
            &json!({"data": [{"id": "qwen3.6:35b-a3b"}, {"id": "llama3.2:3b"}]}),
        );
        fake.json(
            "/api/ps",
            200,
            &json!({"models": [{"name": "qwen3.6:35b-a3b", "context_length": 32768}]}),
        );
        fake.json(
            "POST /v1/messages",
            200,
            &json!({"type": "message", "content": [{"type": "text", "text": "H"}]}),
        );
        fake.json("POST /v1/chat/completions", 200, &json!({"choices": []}));
        let found = probe(&fake.base, None, &catalog(), false, false).await;
        assert_eq!(found.flavor, ServerFlavor::Ollama);
        assert!(found.probe.apis.messages);
        assert_eq!(found.probe.context, Some(32_768));
        assert_eq!(found.models.len(), 2);
        assert_eq!(
            found.models[0].catalog.as_ref().unwrap().model,
            "qwen3.6-35b-a3b"
        );
        assert_eq!(found.models[1].catalog, None);
    }

    #[tokio::test]
    async fn an_anthropic_style_list_is_read_to_its_last_page() {
        let fake = Fake::start().await;
        fake.json(
            "/v1/models",
            200,
            &json!({
                "data": [{"type": "model", "id": "anthropic/up/solar-mini", "display_name": "Up: Solar Mini", "max_input_tokens": 200000}],
                "has_more": true,
                "first_id": "anthropic/up/solar-mini",
                "last_id": "anthropic/up/solar-mini",
            }),
        );
        fake.json(
            "/v1/models?limit=1000&after_id=anthropic%2Fup%2Fsolar-mini",
            200,
            &json!({
                "data": [
                    {"type": "model", "id": "anthropic/z-ai/glm-5.3-flash[1m]", "display_name": "Z.ai: GLM 5.3 Flash", "max_input_tokens": 1048576},
                    {"type": "model", "id": "anthropic/up/solar-mini", "display_name": "Up: Solar Mini"},
                    {"type": "model", "id": "plain-id"},
                ],
                "has_more": false,
                "first_id": "anthropic/z-ai/glm-5.3-flash[1m]",
                "last_id": "plain-id",
            }),
        );
        fake.json(
            "POST /v1/messages",
            200,
            &json!({"type": "message", "content": []}),
        );
        let token = Secret::new("sk-or-0123".to_owned());
        let found = probe(&fake.base, Some(&token), &catalog(), false, false).await;
        assert_eq!(found.probe.error, None);
        assert_eq!(found.flavor, ServerFlavor::Other);
        let models: Vec<(&str, &str, Option<u32>)> = found
            .models
            .iter()
            .map(|m| (m.id.as_str(), m.label.as_str(), m.context))
            .collect();
        assert_eq!(
            models,
            [
                ("anthropic/up/solar-mini", "Up: Solar Mini", Some(200_000)),
                (
                    "anthropic/z-ai/glm-5.3-flash[1m]",
                    "Z.ai: GLM 5.3 Flash",
                    Some(1_048_576)
                ),
                // No context of its own, so the server's, from its first model.
                ("plain-id", "plain-id", Some(200_000)),
            ]
        );
        let asked = fake.seen();
        let paged = asked
            .iter()
            .find(|s| s.path.starts_with("/v1/models?"))
            .unwrap();
        assert_eq!(paged.header("x-api-key"), Some("sk-or-0123"));
    }

    /// A cloud server's two lists, as OpenRouter answers them: the
    /// Anthropic-style one with `anthropic-version`, the OpenAI-style one
    /// without.
    fn cloud_lists(fake: &Fake) {
        fake.json(
            "/v1/models",
            200,
            &json!({
                "data": [
                    {"id": "anthropic/z-ai/glm-5.3-flash[1m]", "display_name": "Z.ai: GLM 5.3 Flash", "max_input_tokens": 1048576, "max_tokens": null},
                    // A limit that's the whole context says nothing.
                    {"id": "anthropic/whole", "max_input_tokens": 131072, "max_tokens": 131072},
                    {"id": "anthropic/smaller", "max_input_tokens": 131072, "max_tokens": 8192},
                    {"id": "anthropic/unlisted", "max_input_tokens": 65536},
                ],
                "has_more": false,
            }),
        );
        fake.json(
            "POST /v1/messages",
            200,
            &json!({"type": "message", "content": []}),
        );
    }

    #[tokio::test]
    async fn a_cloud_server_s_models_get_their_output_limits_from_both_lists() {
        let fake = Fake::start().await;
        cloud_lists(&fake);
        fake.json(
            "PLAIN /v1/models",
            200,
            &json!({
                "data": [
                    {"id": "z-ai/glm-5.3-flash", "context_length": 1048576, "top_provider": {"max_completion_tokens": 131072}},
                    {"id": "whole", "top_provider": {"max_completion_tokens": 16384}},
                    {"id": "smaller", "top_provider": {"max_completion_tokens": 32768}},
                    {"id": "unlisted", "top_provider": {"max_completion_tokens": null}},
                ],
                "links": {"next": null},
            }),
        );
        let token = Secret::new("sk-or-0123".to_owned());
        let found = probe(&fake.base, Some(&token), &catalog(), false, true).await;
        assert_eq!(found.probe.error, None);
        let limits: Vec<(&str, Option<u32>)> = found
            .models
            .iter()
            .map(|m| (m.id.as_str(), m.max_output))
            .collect();
        assert_eq!(
            limits,
            [
                ("anthropic/z-ai/glm-5.3-flash[1m]", Some(131_072)),
                ("anthropic/whole", Some(16_384)),
                // Both lists give one, so the smaller.
                ("anthropic/smaller", Some(8_192)),
                ("anthropic/unlisted", None),
            ]
        );
        let asked = fake.seen();
        let plain: Vec<_> = asked
            .iter()
            .filter(|s| s.path == "/v1/models" && s.header("anthropic-version").is_none())
            .collect();
        assert_eq!(plain.len(), 1, "the OpenAI-style list is asked for once");
        assert_eq!(plain[0].header("authorization"), Some("Bearer sk-or-0123"));
    }

    #[tokio::test]
    async fn a_cloud_server_whose_openai_list_fails_still_probes() {
        let fake = Fake::start().await;
        cloud_lists(&fake);
        fake.json("PLAIN /v1/models", 500, &json!({"error": "down"}));
        let found = probe(&fake.base, None, &catalog(), false, true).await;
        assert_eq!(found.probe.error, None);
        assert!(found.probe.apis.messages);
        let limits: Vec<Option<u32>> = found.models.iter().map(|m| m.max_output).collect();
        // Only the Anthropic-style list's limit below the context is left.
        assert_eq!(limits, [None, None, Some(8_192), None]);
    }

    #[tokio::test]
    async fn a_server_you_run_isn_t_asked_for_the_openai_list() {
        let fake = Fake::start().await;
        cloud_lists(&fake);
        let found = probe(&fake.base, None, &catalog(), false, false).await;
        assert_eq!(found.models[2].max_output, Some(8_192));
        assert!(fake
            .seen()
            .iter()
            .filter(|s| s.path.starts_with("/v1/"))
            .all(|s| s.header("anthropic-version").is_some()));
    }

    #[test]
    fn a_model_s_tag_in_brackets_is_left_off_its_id() {
        assert_eq!(
            untagged("anthropic/z-ai/glm-5.3-flash[1m]"),
            "anthropic/z-ai/glm-5.3-flash"
        );
        assert_eq!(untagged("qwen3.6:35b"), "qwen3.6:35b");
        assert_eq!(untagged("odd]"), "odd]");
    }

    #[tokio::test]
    async fn a_list_that_never_ends_stops_when_it_starts_over() {
        let fake = Fake::start().await;
        let page = json!({
            "data": [{"id": "only"}],
            "has_more": true,
            "last_id": "only",
        });
        fake.json("/v1/models", 200, &page);
        fake.json("/v1/models?limit=1000&after_id=only", 200, &page);
        fake.json(
            "POST /v1/messages",
            200,
            &json!({"type": "message", "content": []}),
        );
        let found = probe(&fake.base, None, &catalog(), false, false).await;
        assert_eq!(found.models.len(), 1);
        let pages = fake
            .seen()
            .iter()
            .filter(|s| s.path.starts_with("/v1/models"))
            .count();
        assert_eq!(pages, 2);
    }

    #[tokio::test]
    async fn a_server_that_wants_a_token_says_so() {
        let fake = Fake::start().await;
        fake.json("/v1/models", 401, &json!({"error": "unauthorized"}));
        let found = probe(&fake.base, None, &catalog(), false, false).await;
        assert!(found.probe.error.unwrap().contains("token"));
        assert!(found.models.is_empty());
    }

    #[tokio::test]
    async fn the_token_never_follows_a_redirect() {
        let fake = Fake::start().await;
        let elsewhere = Fake::start().await;
        for path in ["/v1/models", "/api/tags"] {
            fake.route(path, Route::Redirect(format!("{}{path}", elsewhere.base)));
        }
        let token = Secret::new("server-token-0123".to_owned());
        let found = probe(&fake.base, Some(&token), &catalog(), false, false).await;
        assert!(found.probe.error.unwrap().contains("another address"));
        assert!(
            elsewhere.seen().is_empty(),
            "nothing reached the other host"
        );
    }

    #[tokio::test]
    async fn a_server_that_isnt_there_says_so() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let found = probe(&base, None, &catalog(), false, false).await;
        assert!(found.probe.error.unwrap().starts_with("Couldn't reach"));
    }
}
