// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's events, for the tasks that watch a project: the kinds a task
//! can watch and what each one is in a project webhook, the events the
//! poller makes from GitLab's listings in the shape a webhook sends, so a
//! task's filters and template read both alike, the key that pairs one
//! event heard both ways, and the check on who wrote it.
//!
//! GitLab names each event by its body's `object_kind`, such as
//! `merge_request`, and its `X-Gitlab-Event` header, such as `Merge Request
//! Hook`. A task lists the first. GitHub's events with no match here:
//! reviews and review threads (GitLab sends approvals as a merge request's
//! `approved` action, and review comments as notes), branches and tags
//! made or deleted (a push whose `before` or `after` is all zeros),
//! forks, stars, collaborators, and wiki edits.

use maxhq_protocol::time::Timestamp;
use serde_json::{json, Map, Value};

/// One kind of event a task can watch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kind {
    /// Its `object_kind`, which a task lists.
    pub kind: &'static str,
    /// Its `X-Gitlab-Event` header.
    pub header: &'static str,
    /// The project webhook's switch that sends it.
    pub flag: &'static str,
}

/// The kinds a task can watch, in the order the editor shows them.
pub const KINDS: [Kind; 7] = [
    Kind {
        kind: "push",
        header: "Push Hook",
        flag: "push_events",
    },
    Kind {
        kind: "merge_request",
        header: "Merge Request Hook",
        flag: "merge_requests_events",
    },
    Kind {
        kind: "note",
        header: "Note Hook",
        flag: "note_events",
    },
    Kind {
        kind: "issue",
        header: "Issue Hook",
        flag: "issues_events",
    },
    Kind {
        kind: "pipeline",
        header: "Pipeline Hook",
        flag: "pipeline_events",
    },
    Kind {
        kind: "tag_push",
        header: "Tag Push Hook",
        flag: "tag_push_events",
    },
    Kind {
        kind: "release",
        header: "Release Hook",
        flag: "releases_events",
    },
];

/// The switches of a project webhook that this device never turns on,
/// since no task watches what they send. Confidential issues and notes
/// stay out of every task.
const OTHER_FLAGS: [&str; 7] = [
    "confidential_issues_events",
    "confidential_note_events",
    "job_events",
    "wiki_page_events",
    "deployment_events",
    "feature_flag_events",
    "milestone_events",
];

/// The kind `name` is, by its `object_kind`.
pub fn kind(name: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|kind| kind.kind == name)
}

/// The kind an `X-Gitlab-Event` header names.
pub fn kind_of_header(header: &str) -> Option<&'static Kind> {
    let header = header.trim();
    KINDS
        .iter()
        .find(|kind| kind.header.eq_ignore_ascii_case(header))
}

/// The kinds `listed` names that a task can watch, in [`KINDS`]' order,
/// once each.
pub fn watched<'a>(listed: impl IntoIterator<Item = &'a str>) -> Vec<&'static str> {
    let listed: Vec<&str> = listed.into_iter().collect();
    KINDS
        .iter()
        .filter(|kind| listed.contains(&kind.kind))
        .map(|kind| kind.kind)
        .collect()
}

/// A project webhook's switches that send `kinds` and nothing else.
pub fn hook_flags(kinds: &[&str]) -> Map<String, Value> {
    let mut flags: Map<String, Value> = KINDS
        .iter()
        .map(|kind| (kind.flag.to_owned(), json!(kinds.contains(&kind.kind))))
        .collect();
    for flag in OTHER_FLAGS {
        flags.insert(flag.to_owned(), json!(false));
    }
    flags
}

/// Whether a webhook's switches, as GitLab lists the hook, send `kinds`
/// and nothing else.
pub fn flags_match(hook: &Value, kinds: &[&str]) -> bool {
    hook_flags(kinds)
        .iter()
        .all(|(flag, on)| hook[flag].as_bool().unwrap_or(false) == on.as_bool().unwrap_or(false))
}

/// The roles a new GitLab events task keeps to: the project's people who
/// may push to it.
pub const PROJECT_PEOPLE: [&str; 3] = ["OWNER", "MAINTAINER", "DEVELOPER"];

/// What `maxd` calls someone who isn't a member of the project.
pub const NO_ROLE: &str = "NONE";

/// A GitLab access level in words, as a task's `authors` names it.
pub fn role(access_level: u64) -> &'static str {
    match access_level {
        50.. => "OWNER",
        40..=49 => "MAINTAINER",
        30..=39 => "DEVELOPER",
        20..=29 => "REPORTER",
        15..=19 => "PLANNER",
        10..=14 => "GUEST",
        1..=9 => "MINIMAL_ACCESS",
        0 => NO_ROLE,
    }
}

/// Whether events of `kind` have an author whose role decides whether
/// they run: an issue, a merge request or a note, which anyone who can
/// see a public project can write. A push, a tag, a pipeline or a release
/// takes someone who may already push.
pub fn authored(kind: &str) -> bool {
    matches!(kind, "issue" | "merge_request" | "note")
}

/// Who wrote what `body`, a webhook body, is about: the note's author, or
/// the issue's or merge request's, so a note on a member's issue is the
/// note's. None for an event without one.
pub fn author_id(body: &Value) -> Option<u64> {
    let kind = body["object_kind"].as_str()?;
    authored(kind)
        .then(|| body["object_attributes"]["author_id"].as_u64())
        .flatten()
}

/// Notes the author's role in the project on `body`, where the check
/// reads it.
pub fn set_role(body: &mut Value, role: &str) {
    if let Some(Value::Object(attributes)) = body.get_mut("object_attributes") {
        attributes.insert("author_association".to_owned(), json!(role));
    }
}

/// Whether `body`, a GitLab webhook body with the author's role noted,
/// comes from an author whose role is in `allowed`. An empty list allows
/// anyone, and an event with no author, such as a push, has nobody to ask
/// about. An authored event whose role couldn't be read doesn't pass.
pub fn author_allowed(body: &str, allowed: &[String]) -> bool {
    if allowed.is_empty() {
        return true;
    }
    let Ok(body) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    let kind = body["object_kind"].as_str().unwrap_or_default();
    if !authored(kind) {
        return true;
    }
    body["object_attributes"]["author_association"]
        .as_str()
        .is_some_and(|role| allowed.iter().any(|one| one == role))
}

/// What a webhook and a poll of one event share, so it runs once: its
/// kind, what it's about and what happened to it. None for a body that
/// isn't an event a task can watch.
pub fn pair_key(body: &Value) -> Option<String> {
    let kind = body["object_kind"].as_str()?;
    let attributes = &body["object_attributes"];
    let action = || attributes["action"].as_str().unwrap_or_default();
    match kind {
        "push" | "tag_push" => Some(format!(
            "{kind}|{}|{}",
            body["ref"].as_str()?,
            body["after"].as_str()?
        )),
        "merge_request" => {
            let iid = attributes["iid"].as_u64()?;
            match action() {
                "update" => Some(format!(
                    "merge_request|update|{iid}|{}",
                    attributes["last_commit"]["id"].as_str()?
                )),
                action => Some(format!("merge_request|{action}|{iid}")),
            }
        }
        "issue" => Some(format!(
            "issue|{}|{}",
            action(),
            attributes["iid"].as_u64()?
        )),
        "note" => Some(format!("note|{}", attributes["id"].as_u64()?)),
        "pipeline" => Some(format!(
            "pipeline|{}|{}",
            attributes["id"].as_u64()?,
            attributes["status"].as_str()?
        )),
        "release" => Some(format!(
            "release|{}|{}",
            body["action"].as_str().unwrap_or("create"),
            body["tag"].as_str()?
        )),
        _ => None,
    }
}

/// When the event in a webhook `body` happened, as GitLab dates it: a
/// merge request's or issue's last change, a note's or release's making.
/// A push or a pipeline has no such time, so it dates from when it came.
pub fn happened(body: &Value) -> Option<Timestamp> {
    let attributes = &body["object_attributes"];
    match body["object_kind"].as_str()? {
        "merge_request" | "issue" => time(&attributes["updated_at"]),
        "note" => time(&attributes["created_at"]),
        "release" => time(&body["created_at"]),
        _ => None,
    }
}

/// A time as GitLab writes it: `2026-01-02T03:04:05.678Z` in its API, or
/// `2026-01-02 03:04:05 UTC` in some of its webhooks.
pub fn time(at: &Value) -> Option<Timestamp> {
    let text = at.as_str()?.trim();
    let parsed = text.parse::<jiff::Timestamp>().ok().or_else(|| {
        let plain = text
            .strip_suffix(" UTC")
            .or_else(|| text.strip_suffix(" +0000"))?;
        format!("{}Z", plain.replacen(' ', "T", 1))
            .parse::<jiff::Timestamp>()
            .ok()
    })?;
    u64::try_from(parsed.as_millisecond()).ok().map(Timestamp)
}

/// The project as a webhook body carries it, from the project as GitLab's
/// API gives it.
pub fn project_part(project: &Value) -> Value {
    let mut part = Map::new();
    for key in [
        "id",
        "name",
        "web_url",
        "path_with_namespace",
        "default_branch",
        "http_url_to_repo",
        "ssh_url_to_repo",
    ] {
        if let Some(value) = project.get(key).filter(|value| !value.is_null()) {
            let key = match key {
                "http_url_to_repo" => "git_http_url",
                "ssh_url_to_repo" => "git_ssh_url",
                key => key,
            };
            part.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(namespace) = project["namespace"]["full_path"].as_str() {
        part.insert("namespace".to_owned(), json!(namespace));
    }
    Value::Object(part)
}

/// A user as a webhook body carries one, from a user as the API gives one.
fn user_part(user: &Value) -> Value {
    if !user.is_object() {
        return Value::Null;
    }
    let mut part = Map::new();
    for key in ["id", "name", "username", "avatar_url"] {
        if let Some(value) = user.get(key).filter(|value| !value.is_null()) {
            part.insert(key.to_owned(), value.clone());
        }
    }
    Value::Object(part)
}

/// What a project's events list says was pushed, as GitLab's push or tag
/// push webhook would send it, or none for any other event. `project` is
/// the project as the API gives it.
pub fn pushed(event: &Value, project: &Value) -> Option<Value> {
    let data = event.get("push_data")?;
    let tag = data["ref_type"].as_str() == Some("tag");
    let name = data["ref"].as_str()?;
    let zeros = "0".repeat(40);
    let before = data["commit_from"].as_str().unwrap_or(&zeros);
    let after = data["commit_to"].as_str().unwrap_or(&zeros);
    let author = &event["author"];
    Some(json!({
        "object_kind": if tag { "tag_push" } else { "push" },
        "event_name": if tag { "tag_push" } else { "push" },
        "before": before,
        "after": after,
        "ref": format!("refs/{}/{name}", if tag { "tags" } else { "heads" }),
        "checkout_sha": data["commit_to"],
        "user_id": event["author_id"],
        "user_name": author["name"],
        "user_username": author["username"],
        "project_id": project["id"],
        "project": project_part(project),
        "commits": [],
        "total_commits_count": data["commit_count"],
        "commit_title": data["commit_title"],
    }))
}

/// A merge request as GitLab's webhook would send it after `action`, such
/// as `open` or `merge`, by `by`, from the merge request as the API lists
/// it. `oldrev` is where an `update`'s head was.
pub fn merge_request(
    mr: &Value,
    action: &str,
    oldrev: Option<&str>,
    by: &Value,
    project: &Value,
) -> Value {
    let mut attributes = Map::new();
    for key in [
        "id",
        "iid",
        "title",
        "description",
        "state",
        "draft",
        "work_in_progress",
        "source_branch",
        "target_branch",
        "source_project_id",
        "target_project_id",
        "merge_status",
        "detailed_merge_status",
        "created_at",
        "updated_at",
        "merged_at",
        "closed_at",
        "merge_commit_sha",
        "squash_commit_sha",
    ] {
        if let Some(value) = mr.get(key).filter(|value| !value.is_null()) {
            attributes.insert(key.to_owned(), value.clone());
        }
    }
    attributes.insert("url".to_owned(), mr["web_url"].clone());
    attributes.insert("author_id".to_owned(), mr["author"]["id"].clone());
    attributes.insert("action".to_owned(), json!(action));
    attributes.insert("last_commit".to_owned(), json!({ "id": mr["sha"] }));
    if let Some(oldrev) = oldrev {
        attributes.insert("oldrev".to_owned(), json!(oldrev));
    }
    json!({
        "object_kind": "merge_request",
        "event_type": "merge_request",
        "user": user_part(by),
        "project": project_part(project),
        "object_attributes": attributes,
        "labels": labels(&mr["labels"]),
    })
}

/// An issue as GitLab's webhook would send it after `action`, such as
/// `open` or `close`, by `by`, from the issue as the API lists it.
pub fn issue(item: &Value, action: &str, by: &Value, project: &Value) -> Value {
    let mut attributes = Map::new();
    for key in [
        "id",
        "iid",
        "title",
        "description",
        "state",
        "confidential",
        "created_at",
        "updated_at",
        "closed_at",
    ] {
        if let Some(value) = item.get(key).filter(|value| !value.is_null()) {
            attributes.insert(key.to_owned(), value.clone());
        }
    }
    attributes.insert("url".to_owned(), item["web_url"].clone());
    attributes.insert("author_id".to_owned(), item["author"]["id"].clone());
    attributes.insert("action".to_owned(), json!(action));
    json!({
        "object_kind": "issue",
        "event_type": "issue",
        "user": user_part(by),
        "project": project_part(project),
        "object_attributes": attributes,
        "labels": labels(&item["labels"]),
    })
}

/// A list's labels as a webhook carries them: each its title.
fn labels(listed: &Value) -> Value {
    let titles = listed
        .as_array()
        .into_iter()
        .flatten()
        .map(|label| match label {
            Value::String(title) => json!({ "title": title }),
            label => json!({ "title": label["name"].as_str().or(label["title"].as_str()) }),
        });
    Value::Array(titles.collect())
}

/// What a project's events list says was noted, as GitLab's note webhook
/// would send it, or none for any other event. A system note, such as
/// "changed the title", isn't one a person wrote, so it isn't one.
pub fn noted(event: &Value, project: &Value) -> Option<Value> {
    let note = event.get("note").filter(|note| note.is_object())?;
    if note["system"].as_bool() == Some(true) {
        return None;
    }
    let id = note["id"].as_u64()?;
    let noteable = note["noteable_type"].as_str().unwrap_or_default();
    let web = project["web_url"].as_str().unwrap_or_default();
    let iid = note["noteable_iid"].as_u64();
    let on = match (noteable, iid) {
        ("MergeRequest", Some(iid)) => Some(("merge_request", "merge_requests", iid)),
        ("Issue", Some(iid)) => Some(("issue", "issues", iid)),
        _ => None,
    };
    let url = match on {
        Some((_, page, iid)) => format!("{web}/-/{page}/{iid}#note_{id}"),
        None => format!("{web}#note_{id}"),
    };
    let attributes = json!({
        "id": id,
        "note": note["body"],
        "noteable_type": noteable,
        "noteable_id": note["noteable_id"],
        "author_id": note["author"]["id"],
        "created_at": note["created_at"],
        "updated_at": note["updated_at"],
        "system": false,
        "url": url,
        "action": "create",
    });
    let mut body = json!({
        "object_kind": "note",
        "event_type": "note",
        "user": user_part(&note["author"]),
        "project_id": project["id"],
        "project": project_part(project),
        "object_attributes": attributes,
    });
    if let Some((key, page, iid)) = on {
        body[key] = json!({
            "iid": iid,
            "title": event["target_title"],
            "url": format!("{web}/-/{page}/{iid}"),
        });
    }
    Some(body)
}

/// A pipeline as GitLab's webhook would send it, from the pipeline as the
/// API lists it.
pub fn pipeline(item: &Value, project: &Value) -> Value {
    let mut attributes = Map::new();
    for key in [
        "id",
        "iid",
        "name",
        "ref",
        "tag",
        "sha",
        "before_sha",
        "source",
        "status",
        "created_at",
        "updated_at",
        "started_at",
        "finished_at",
        "duration",
    ] {
        if let Some(value) = item.get(key).filter(|value| !value.is_null()) {
            attributes.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(status) = item["detailed_status"]["group"].as_str() {
        attributes.insert("detailed_status".to_owned(), json!(status));
    }
    attributes.insert("url".to_owned(), item["web_url"].clone());
    json!({
        "object_kind": "pipeline",
        "object_attributes": attributes,
        "user": user_part(&item["user"]),
        "project": project_part(project),
        "commit": { "id": item["sha"] },
        "builds": [],
    })
}

/// A release as GitLab's webhook would send it when made, from the release
/// as the API lists it.
pub fn release(item: &Value, project: &Value) -> Value {
    let tag = item["tag_name"].as_str().unwrap_or_default();
    let url = match project["web_url"].as_str() {
        Some(web) => json!(format!("{web}/-/releases/{tag}")),
        None => item["_links"]["self"].clone(),
    };
    json!({
        "object_kind": "release",
        "action": "create",
        "id": item["id"],
        "name": item["name"],
        "description": item["description"],
        "tag": tag,
        "created_at": item["created_at"],
        "released_at": item["released_at"],
        "url": url,
        "project": project_part(project),
        "commit": { "id": item["commit"]["id"] },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Value {
        json!({
            "id": 42,
            "name": "App",
            "path_with_namespace": "group/app",
            "web_url": "https://gitlab.example.test/group/app",
            "default_branch": "main",
            "namespace": { "full_path": "group" },
        })
    }

    #[test]
    fn each_kind_has_its_header_and_switch() {
        assert_eq!(
            kind_of_header("Merge Request Hook").map(|kind| kind.kind),
            Some("merge_request")
        );
        assert_eq!(kind_of_header("Job Hook"), None);
        assert_eq!(watched(["note", "nope", "push", "note"]), ["push", "note"]);
        let flags = hook_flags(&["push", "pipeline"]);
        assert_eq!(flags["push_events"], true);
        assert_eq!(flags["pipeline_events"], true);
        assert_eq!(flags["merge_requests_events"], false);
        assert_eq!(flags["confidential_note_events"], false);
        let mut hook = Value::Object(flags);
        assert!(flags_match(&hook, &["push", "pipeline"]));
        hook["issues_events"] = json!(true);
        assert!(!flags_match(&hook, &["push", "pipeline"]));
    }

    #[test]
    fn a_push_from_the_events_list_reads_as_its_webhook() {
        let event = json!({
            "id": 900,
            "action_name": "pushed to",
            "author_id": 7,
            "author": { "id": 7, "username": "octo", "name": "Octo" },
            "created_at": "2026-12-14T10:00:00.000Z",
            "push_data": {
                "commit_count": 2,
                "action": "pushed",
                "ref_type": "branch",
                "commit_from": "a".repeat(40),
                "commit_to": "b".repeat(40),
                "ref": "main",
                "commit_title": "Fix it",
            },
        });
        let body = pushed(&event, &project()).unwrap();
        assert_eq!(body["object_kind"], "push");
        assert_eq!(body["ref"], "refs/heads/main");
        assert_eq!(body["after"], "b".repeat(40));
        assert_eq!(body["user_username"], "octo");
        assert_eq!(body["project"]["path_with_namespace"], "group/app");
        assert_eq!(
            pair_key(&body).unwrap(),
            format!("push|refs/heads/main|{}", "b".repeat(40))
        );

        let mut tag = event.clone();
        tag["push_data"]["ref_type"] = json!("tag");
        tag["push_data"]["ref"] = json!("v1.0");
        let body = pushed(&tag, &project()).unwrap();
        assert_eq!(body["object_kind"], "tag_push");
        assert_eq!(body["ref"], "refs/tags/v1.0");
        assert_eq!(pushed(&json!({ "id": 1 }), &project()), None);
    }

    #[test]
    fn a_merge_request_reads_as_its_webhook_and_pairs_with_one() {
        let mr = json!({
            "id": 1001,
            "iid": 12,
            "title": "Fix the build",
            "description": "Fixes it.",
            "state": "merged",
            "sha": "c".repeat(40),
            "source_branch": "fix",
            "target_branch": "main",
            "web_url": "https://gitlab.example.test/group/app/-/merge_requests/12",
            "author": { "id": 9, "username": "someone" },
            "updated_at": "2026-12-14T10:00:00.000Z",
            "labels": ["bug"],
        });
        let by = json!({ "id": 7, "username": "octo" });
        let body = merge_request(&mr, "merge", None, &by, &project());
        assert_eq!(body["object_attributes"]["action"], "merge");
        assert_eq!(body["object_attributes"]["author_id"], 9);
        assert_eq!(body["object_attributes"]["url"], mr["web_url"]);
        assert_eq!(body["user"]["username"], "octo");
        assert_eq!(body["labels"][0]["title"], "bug");
        assert_eq!(author_id(&body), Some(9));
        // GitLab's own webhook for the same merge pairs with it.
        let hooked = json!({
            "object_kind": "merge_request",
            "object_attributes": {
                "iid": 12,
                "action": "merge",
                "updated_at": "2026-12-14 10:00:03 UTC",
            },
        });
        assert_eq!(pair_key(&body), pair_key(&hooked));
        assert_eq!(
            happened(&hooked),
            Some(Timestamp(happened(&body).unwrap().0 + 3_000))
        );
        let update = merge_request(&mr, "update", Some(&"a".repeat(40)), &by, &project());
        assert_eq!(update["object_attributes"]["oldrev"], "a".repeat(40));
        assert_eq!(
            pair_key(&update).unwrap(),
            format!("merge_request|update|12|{}", "c".repeat(40))
        );
    }

    #[test]
    fn a_note_issue_pipeline_and_release_read_as_their_webhooks() {
        let event = json!({
            "id": 901,
            "target_title": "Fix the build",
            "note": {
                "id": 55,
                "body": "Looks good",
                "noteable_type": "MergeRequest",
                "noteable_id": 1001,
                "noteable_iid": 12,
                "author": { "id": 9, "username": "someone" },
                "created_at": "2026-12-14T10:00:00.000Z",
                "system": false,
            },
        });
        let note = noted(&event, &project()).unwrap();
        assert_eq!(note["object_kind"], "note");
        assert_eq!(note["object_attributes"]["note"], "Looks good");
        assert_eq!(note["merge_request"]["iid"], 12);
        assert_eq!(
            note["object_attributes"]["url"],
            "https://gitlab.example.test/group/app/-/merge_requests/12#note_55"
        );
        assert_eq!(pair_key(&note).unwrap(), "note|55");
        let mut system = event.clone();
        system["note"]["system"] = json!(true);
        assert_eq!(noted(&system, &project()), None);

        let item = json!({
            "id": 300,
            "iid": 4,
            "title": "It breaks",
            "state": "opened",
            "web_url": "https://gitlab.example.test/group/app/-/issues/4",
            "author": { "id": 9 },
        });
        let issue = issue(&item, "open", &item["author"], &project());
        assert_eq!(issue["object_attributes"]["action"], "open");
        assert_eq!(pair_key(&issue).unwrap(), "issue|open|4");

        let run = json!({
            "id": 501,
            "status": "failed",
            "ref": "main",
            "sha": "d".repeat(40),
            "web_url": "https://gitlab.example.test/group/app/-/pipelines/501",
        });
        let pipeline = pipeline(&run, &project());
        assert_eq!(pipeline["object_attributes"]["status"], "failed");
        assert_eq!(pair_key(&pipeline).unwrap(), "pipeline|501|failed");

        let made = json!({ "tag_name": "v1.0", "name": "One", "created_at": "2026-12-14T10:00:00Z", "commit": { "id": "e" } });
        let release = release(&made, &project());
        assert_eq!(release["tag"], "v1.0");
        assert_eq!(
            release["url"],
            "https://gitlab.example.test/group/app/-/releases/v1.0"
        );
        assert_eq!(pair_key(&release).unwrap(), "release|create|v1.0");
    }

    #[test]
    fn only_an_authored_event_asks_for_its_authors_role() {
        let people: Vec<String> = PROJECT_PEOPLE.map(str::to_owned).to_vec();
        let mut body = json!({ "object_kind": "issue", "object_attributes": { "author_id": 9 } });
        assert!(!author_allowed(&body.to_string(), &people));
        set_role(&mut body, role(30));
        assert!(author_allowed(&body.to_string(), &people));
        set_role(&mut body, role(10));
        assert!(!author_allowed(&body.to_string(), &people));
        assert!(author_allowed(&body.to_string(), &[]));
        let push = json!({ "object_kind": "push" });
        assert!(author_allowed(&push.to_string(), &people));
        assert_eq!(role(0), NO_ROLE);
        assert_eq!(role(50), "OWNER");
    }

    #[test]
    fn times_read_as_gitlab_writes_them() {
        let api = time(&json!("2026-12-14T10:00:00.500Z")).unwrap();
        let hook = time(&json!("2026-12-14 10:00:00 UTC")).unwrap();
        assert_eq!(api.0 - hook.0, 500);
        assert_eq!(time(&json!("2026-12-14 10:00:00 +0000")), Some(hook));
        assert_eq!(time(&json!("yesterday")), None);
    }
}
