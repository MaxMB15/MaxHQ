// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The place a move makes when the agent's project isn't on the device it
//! goes to: which one the device recommends, about how much room it takes,
//! where the code can come from, and what the card and the agent read.

use maxhq_protocol::agents::{MoveCheck, MoveRoom, MoveShort};
use maxhq_protocol::making::{CodeFrom, MakeOffer, MakeWhy, NewPlace, PlaceKind};
use maxhq_protocol::work::MoveWork;

use super::{capital, gb, shorts, work, GB};

/// About how much disk the image a container starts from takes, for one
/// that isn't there yet.
const IMAGE_BYTES: u64 = GB / 2;
/// About how much disk the packages and the agents' CLIs take in a new
/// container.
const INSTALLED_BYTES: u64 = 5 * GB / 2;
/// About how much memory a container takes with no agent in it.
const CONTAINER_MEMORY: u64 = GB / 4;

/// Which places a device can make, and what its agents work in now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Could {
    /// Whether it can make a container for the project.
    pub container: bool,
    /// Whether it can make a checkout of it.
    pub checkout: bool,
    /// Whether it has container workspaces.
    pub has_containers: bool,
    /// Whether it has checkouts in folders of its own.
    pub has_folders: bool,
}

/// Whether the container comes first, and why. A container keeps the agent
/// away from the rest of the device, so it does unless the agents there
/// work in folders and none in a container.
pub fn recommend(could: Could) -> (bool, MakeWhy) {
    match (could.container, could.checkout) {
        (true, true) if could.has_folders && !could.has_containers => (false, MakeWhy::Folders),
        (true, true) => (true, MakeWhy::Contained),
        (container, _) => (container, MakeWhy::Only),
    }
}

/// About how many bytes of disk a new container takes, with a project of
/// `project` bytes.
pub fn container_bytes(image_there: bool, project: Option<u64>) -> u64 {
    let image = if image_there { 0 } else { IMAGE_BYTES };
    INSTALLED_BYTES + image + project.unwrap_or_default()
}

/// What a device is short of for an agent that moves there, once `place` is
/// made: its disk and, in a container, its memory count.
pub fn shorts_with(room: &MoveRoom, place: &NewPlace) -> Vec<MoveShort> {
    let memory = if place.is_container() {
        CONTAINER_MEMORY
    } else {
        0
    };
    shorts(&MoveRoom {
        mem_available: room.mem_available.saturating_sub(memory),
        disk_free: room.disk_free.map(|free| free.saturating_sub(place.bytes)),
        ..room.clone()
    })
}

/// What a device that makes `place` is short of, as a sentence.
pub fn short_words(short: MoveShort, room: &MoveRoom, place: &NewPlace, to: &str) -> String {
    match short {
        MoveShort::Disk => format!(
            "{to} has {} of disk free there, and this takes about {}, which leaves less than the \
             {} GB it wants left.",
            gb(room.disk_free.unwrap_or_default()),
            gb(place.bytes),
            room.limits.disk_gb
        ),
        other => super::short_words(other, room, to),
    }
}

/// What a move makes, in a few words, such as `the container mhq-app`.
pub fn what(place: &NewPlace) -> String {
    match &place.kind {
        PlaceKind::Container { name, .. } => format!("the container {name}"),
        PlaceKind::Checkout { folder } => format!("a checkout in {folder}"),
    }
}

/// What a card says first of a move that makes something on `to`.
pub fn words(offer: &MakeOffer, place: &NewPlace, to: &str) -> String {
    let what = what(place);
    let mut words = format!(
        "{to} doesn't have the agent's project, so MaxHQ first makes {what} there for it. The \
         agent works on where it is until that's done, and what was made goes again if the move \
         doesn't. Once the agent moved it's a workspace like any other, and moving the agent away \
         again leaves it there. "
    );
    words.push_str(match offer.why {
        MakeWhy::Contained => {
            "MaxHQ recommends a container, which keeps the agent away from your other files there. "
        }
        MakeWhy::Folders => "MaxHQ recommends a checkout, since the agents there work in folders. ",
        MakeWhy::Only => "",
    });
    words
}

/// What gets made, as a card's facts. `from` is the device the agent
/// leaves.
pub fn facts(place: &NewPlace, from: &str) -> Vec<(&'static str, String)> {
    let mut facts = vec![("Makes", capital(&what(place)))];
    if let PlaceKind::Container {
        image,
        image_there,
        pool,
        memory,
        starts_with_device,
        ..
    } = &place.kind
    {
        let image = if *image_there {
            format!("{image}, there already")
        } else {
            format!("{image}, downloaded first")
        };
        let yes = if *starts_with_device { "Yes" } else { "No" };
        facts.extend([
            ("Image", image),
            ("Storage pool", pool.clone()),
            ("Memory limit", memory.map_or_else(|| "None".to_owned(), gb)),
            ("Starts with the device", yes.to_owned()),
        ]);
    }
    let code = match &place.code {
        CodeFrom::Remote { url } => format!("Cloned from {url}"),
        CodeFrom::Device => format!("Sent from {from} over MaxHQ's own link"),
    };
    let disk = if place.sized {
        format!("About {}", gb(place.bytes))
    } else if place.bytes == 0 {
        "Not checked".to_owned()
    } else {
        format!(
            "About {}, and the project, whose size isn't known",
            gb(place.bytes)
        )
    };
    facts.extend([("Code", code), ("Disk it takes", disk)]);
    facts
}

/// What a card says becomes of the work in the agent's folder when `place`
/// is made for it, a sentence each. Commits that come with the project's own
/// code aren't pushed, so it doesn't say they are.
pub fn says(place: &NewPlace, work: Option<&MoveWork>, from: &str, to: &str) -> Vec<String> {
    let nothing = work.is_none_or(|work| work.stays.is_none() && work.lands.is_none());
    if nothing && place.code == CodeFrom::Device {
        return vec!["Everything in its folder is committed, and comes with the project.".into()];
    }
    work::says(work, from, to)
}

/// What a move that makes a place is held to once it's there: what the card
/// showed, less that the project is missing, which making it fixes.
pub fn seen(check: &MoveCheck) -> MoveCheck {
    let mut seen = check.clone();
    if let Some(room) = &mut seen.room {
        room.project = room.project.map(|_| true);
    }
    seen
}

/// What a device makes of a remote when git asks it there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    /// It's there, and the device's sign-in reads it.
    Reads,
    /// It's there, but no sign-in on the device reads it.
    NoSignIn,
    /// The device doesn't get to it.
    Out,
}

/// What git's own words about a remote it couldn't read mean. One that says
/// nothing known counts as a sign-in that's missing, so MaxHQ asks you
/// rather than sends code another way.
pub fn reach_of(stderr: &str) -> Reach {
    const OUT: &[&str] = &[
        "could not resolve host",
        "couldn't resolve host",
        "name or service not known",
        "nodename nor servname provided",
        "temporary failure in name resolution",
        "connection refused",
        "connection timed out",
        "operation timed out",
        "no route to host",
        "network is unreachable",
        "failed to connect",
        "couldn't connect to server",
        "could not connect to server",
    ];
    let said = stderr.to_lowercase();
    if OUT.iter().any(|words| said.contains(words)) {
        Reach::Out
    } else {
        Reach::NoSignIn
    }
}

/// The folder a checkout of a project called `name` gets, or none for a name
/// no system takes.
pub fn folder_name(name: &str) -> Option<String> {
    let name: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() || c.is_whitespace() => '-',
            c => c,
        })
        .take(100)
        .collect();
    let name = name.trim_matches(['.', '-', ' ']);
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxhq_protocol::agents::MoveLimits;
    use maxhq_protocol::ids::WorkspaceId;

    fn place(kind: PlaceKind, bytes: u64) -> NewPlace {
        NewPlace {
            workspace: WorkspaceId::derive("new"),
            kind,
            code: CodeFrom::Device,
            bytes,
            sized: true,
        }
    }

    fn container() -> PlaceKind {
        PlaceKind::Container {
            name: "mhq-app".into(),
            image: "images:debian/13".into(),
            image_there: false,
            pool: "agents".into(),
            memory: Some(8 * GB),
            starts_with_device: true,
        }
    }

    fn checkout() -> PlaceKind {
        PlaceKind::Checkout {
            folder: "/home/me/code/app".into(),
        }
    }

    fn room(memory: u64, disk: u64) -> MoveRoom {
        MoveRoom {
            mem_available: memory,
            mem_total: 32 * GB,
            cpu_percent: Some(5),
            cpu_count: 8,
            disk_free: Some(disk),
            os: "linux".into(),
            arch: "x86_64".into(),
            cli: Some(true),
            signed_in: Some(true),
            project: Some(true),
            short: Vec::new(),
            limits: MoveLimits::default(),
        }
    }

    #[test]
    fn the_room_a_device_needs_counts_what_gets_made() {
        // 5 GB has to stay free, so 8 GB holds a checkout of 3 GB but not of
        // a byte more.
        let fits = place(checkout(), 3 * GB);
        assert_eq!(shorts_with(&room(8 * GB, 8 * GB), &fits), []);
        let over = place(checkout(), 3 * GB + 1);
        let tight = room(8 * GB, 8 * GB);
        assert_eq!(shorts_with(&tight, &over), [MoveShort::Disk]);
        assert_eq!(shorts(&tight), [], "without it there's room");
        let words = short_words(MoveShort::Disk, &tight, &over, "devbox");
        assert!(words.contains("about 3.0 GB"), "{words}");
        // A container takes memory of its own too.
        let boxed = place(container(), 0);
        assert_eq!(
            shorts_with(&room(2 * GB, 99 * GB), &boxed),
            [MoveShort::Memory]
        );
        assert_eq!(shorts_with(&room(2 * GB, 99 * GB), &fits), []);
        // The image counts only when it isn't there, and so does the code.
        let there = container_bytes(true, Some(GB));
        assert_eq!(container_bytes(false, Some(GB)) - there, IMAGE_BYTES);
        assert_eq!(there - container_bytes(true, None), GB);
    }

    #[test]
    fn a_container_comes_first_unless_the_agents_there_work_in_folders() {
        let both = Could {
            container: true,
            checkout: true,
            ..Could::default()
        };
        assert_eq!(recommend(both), (true, MakeWhy::Contained));
        let folders = Could {
            has_folders: true,
            ..both
        };
        assert_eq!(recommend(folders), (false, MakeWhy::Folders));
        let mixed = Could {
            has_containers: true,
            ..folders
        };
        assert_eq!(recommend(mixed), (true, MakeWhy::Contained));
        let only = Could {
            container: false,
            ..mixed
        };
        assert_eq!(recommend(only), (false, MakeWhy::Only));
    }

    #[test]
    fn the_facts_say_exactly_what_gets_made() {
        let facts = facts(&place(container(), 4 * GB), "mac");
        let shown = |label: &str| {
            let found = facts.iter().find(|(name, _)| *name == label);
            found.map(|(_, value)| value.as_str())
        };
        assert_eq!(shown("Makes"), Some("The container mhq-app"));
        assert_eq!(shown("Image"), Some("images:debian/13, downloaded first"));
        assert_eq!(shown("Memory limit"), Some("8.0 GB"));
        assert_eq!(shown("Starts with the device"), Some("Yes"));
        assert_eq!(shown("Code"), Some("Sent from mac over MaxHQ's own link"));
        assert_eq!(shown("Disk it takes"), Some("About 4.0 GB"));
        let unsized_place = NewPlace {
            code: CodeFrom::Remote {
                url: "https://example.com/team/app.git".into(),
            },
            sized: false,
            ..place(checkout(), 0)
        };
        let facts = super::facts(&unsized_place, "mac");
        assert_eq!(facts.len(), 3, "{facts:?}");
        assert_eq!(facts[0].1, "A checkout in /home/me/code/app");
        assert_eq!(facts[1].1, "Cloned from https://example.com/team/app.git");
        assert_eq!(facts[2].1, "Not checked");
        let boxed = NewPlace {
            sized: false,
            ..place(container(), 3 * GB)
        };
        let facts = super::facts(&boxed, "mac");
        let disk = &facts.last().expect("it has facts").1;
        assert!(disk.contains("3.0 GB, and the project"), "{disk}");
    }

    #[test]
    fn a_remote_nobody_can_sign_in_to_isnt_one_thats_out_of_reach() {
        for said in [
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
            "git@github.com: Permission denied (publickey).",
            "remote: Repository not found.",
            "something new",
        ] {
            assert_eq!(reach_of(said), Reach::NoSignIn, "{said}");
        }
        for said in [
            "fatal: unable to access 'https://git.home/': Could not resolve host: git.home",
            "ssh: connect to host 10.0.0.9 port 22: Connection refused",
            "ssh: connect to host git.home port 22: Operation timed out",
        ] {
            assert_eq!(reach_of(said), Reach::Out, "{said}");
        }
    }

    #[test]
    fn a_projects_name_makes_one_folder() {
        assert_eq!(folder_name("app").as_deref(), Some("app"));
        assert_eq!(folder_name("../My app").as_deref(), Some("My-app"));
        assert_eq!(folder_name("a/b\\c:d").as_deref(), Some("a-b-c-d"));
        assert_eq!(folder_name(".."), None);
        assert_eq!(folder_name("  "), None);
    }
}
