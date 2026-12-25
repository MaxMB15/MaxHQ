// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The models an account's CLI listed, with the version of the CLI that
//! did. A CLI lists only the models it was built with, and several versions
//! can run on one account at once: an agent keeps the CLI it started with,
//! and a container has one of its own. So the newest version's list is the
//! account's, whichever answers last.

use std::cmp::Ordering;

use maxhq_core::cli_versions;
use maxhq_protocol::model::ModelChoice;
use serde::{Deserialize, Serialize};

/// The models one CLI listed for an account.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelList {
    /// The CLI's version, or none when it didn't say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The models, in the order it listed them.
    pub models: Vec<ModelChoice>,
}

impl ModelList {
    /// Whether this list goes in the place of `kept`. One from an older CLI
    /// never does, nor one that doesn't say its version when `kept` does.
    pub fn replaces(&self, kept: &Self) -> bool {
        match (&self.version, &kept.version) {
            (_, None) => true,
            (None, Some(_)) => false,
            (Some(new), Some(old)) => cli_versions::compare(new, old) != Some(Ordering::Less),
        }
    }

    /// Reads a stored list. One from before versions were kept is the bare
    /// models.
    pub fn read(record: &str) -> serde_json::Result<Self> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored {
            Versioned(ModelList),
            Bare(Vec<ModelChoice>),
        }
        Ok(match serde_json::from_str(record)? {
            Stored::Versioned(list) => list,
            Stored::Bare(models) => Self {
                version: None,
                models,
            },
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A list of models with these labels, from a CLI at `version`.
    pub(crate) fn listed(version: Option<&str>, labels: &[&str]) -> ModelList {
        let choice = |label: &&str| ModelChoice {
            id: label.to_lowercase(),
            label: (*label).to_owned(),
            default: false,
            efforts: Vec::new(),
            default_effort: None,
            no_images: false,
        };
        ModelList {
            version: version.map(str::to_owned),
            models: labels.iter().map(choice).collect(),
        }
    }

    #[test]
    fn the_newest_clis_list_stands() {
        let old = listed(Some("2.1.99"), &["Opus 5.5"]);
        let new = listed(Some("2.1.358"), &["Opus 5.6"]);
        let unsaid = listed(None, &["Opus 5.5"]);
        assert!(new.replaces(&old));
        assert!(!old.replaces(&new), "an older CLI answered last");
        assert!(new.replaces(&new), "the same CLI lists something else");
        assert!(new.replaces(&unsaid));
        assert!(!unsaid.replaces(&new));
        assert!(unsaid.replaces(&unsaid));
    }

    #[test]
    fn a_list_from_before_the_versions_still_reads() {
        let new = listed(Some("2.1.358"), &["Opus 5.6"]);
        let stored = serde_json::to_string(&new).unwrap();
        assert_eq!(ModelList::read(&stored).unwrap(), new);
        let bare = serde_json::to_string(&new.models).unwrap();
        let read = ModelList::read(&bare).unwrap();
        assert_eq!((read.version, read.models), (None, new.models));
        assert!(ModelList::read("{}").is_err());
    }
}
