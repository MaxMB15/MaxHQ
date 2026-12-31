// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files you save yourself in the editor: who may read them on the way,
//! and what's left when `maxd` stops during one.

use std::panic::{catch_unwind, AssertUnwindSafe};

use maxhq_transfer::beneath::Dir;

use super::*;
use crate::checkout::{read_at, Contents};
use crate::saves::hook::{Hook, Step};
use crate::saves::write::{mend_all, put_noted, Writer};

fn contents(root: &Path, name: &str) -> Contents {
    let dir = Dir::open(root).unwrap();
    read_at(&dir, name.as_ref(), 1_000).unwrap().unwrap()
}

#[cfg(unix)]
#[test]
fn a_private_file_is_never_open_to_others_while_its_saved() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let temp = TempDir::new();
    let root = temp.path().to_owned();
    fs::write(root.join(".env"), "KEY=old").unwrap();
    fs::set_permissions(root.join(".env"), fs::Permissions::from_mode(0o600)).unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (looks, folder) = (Arc::clone(&seen), root.clone());
    let hook = Hook::new(move |step| {
        if step == Step::Filled {
            for entry in fs::read_dir(&folder)?.flatten() {
                looks.lock().unwrap().push(entry.metadata()?.mode() & 0o777);
            }
        }
        Ok(())
    });
    let writer = Writer::yours(&root, "id").unwrap().disturbed_by(hook);
    let was = contents(&root, ".env");
    put_noted(&writer, &root, &at(".env"), Some(&was), b"KEY=new", None).unwrap();
    assert_eq!(fs::read(root.join(".env")).unwrap(), b"KEY=new");
    assert_eq!(*seen.lock().unwrap(), [0o600, 0o600]);
}

#[test]
fn a_save_that_stops_at_any_step_is_cleared_up_at_the_next_start() {
    let steps = [
        Step::Checked,
        Step::Write,
        Step::Filled,
        Step::Wrote,
        Step::PutIn,
        Step::Between,
        Step::Moved,
    ];
    for no_exchange in [false, true] {
        for step in steps {
            let temp = TempDir::new();
            let (root, notes) = (temp.path().join("work"), temp.path().join("saving"));
            fs::create_dir(&root).unwrap();
            fs::write(root.join(".env"), "KEY=old").unwrap();
            let mut hook = Hook::new(move |now| {
                assert!(now != step, "it stops here");
                Ok(())
            });
            hook.no_exchange = no_exchange;
            let writer = Writer::yours(&root, "id").unwrap().disturbed_by(hook);
            let was = contents(&root, ".env");
            let save = AssertUnwindSafe(|| {
                put_noted(
                    &writer,
                    &root,
                    &at(".env"),
                    Some(&was),
                    b"KEY=new",
                    Some(&notes),
                )
            });
            let stopped = catch_unwind(save).is_err();
            let what = format!("{step:?}, {no_exchange}");
            // One that ended has nothing to clear up.
            assert_eq!(fs::read_dir(&notes).unwrap().count(), usize::from(stopped));
            // Another one's notes aren't this one's to end.
            mend_all(&notes, "");
            let names: Vec<_> = fs::read_dir(&root).unwrap().flatten().collect();
            assert_eq!(names.len(), 1, "{what}: {names:?}");
            let text = fs::read_to_string(root.join(".env")).unwrap();
            assert!(["KEY=old", "KEY=new"].contains(&text.as_str()), "{what}");
            assert_eq!(fs::read_dir(&notes).unwrap().count(), 0, "{what}");
        }
    }
}

#[test]
fn a_note_waits_for_a_checkout_on_a_disk_thats_out_and_not_for_ever() {
    let temp = TempDir::new();
    let (root, notes) = (temp.path().join("work"), temp.path().join("saving"));
    fs::create_dir(&root).unwrap();
    fs::write(root.join("a"), "old").unwrap();
    let hook = Hook::new(|now| {
        assert!(now != Step::PutIn, "it stops here");
        Ok(())
    });
    let writer = Writer::yours(&root, "id").unwrap().disturbed_by(hook);
    let was = contents(&root, "a");
    let save =
        AssertUnwindSafe(|| put_noted(&writer, &root, &at("a"), Some(&was), b"new", Some(&notes)));
    assert!(catch_unwind(save).is_err());
    let left = || fs::read_dir(&notes).unwrap().count();
    let mine = fs::read_dir(&notes).unwrap().next().unwrap().unwrap();
    let mine = mine.file_name().into_string().unwrap();
    mend_all(&notes, mine.split('-').next().unwrap());
    assert_eq!(left(), 1, "this process's own may still be underway");

    let out = temp.path().join("out");
    fs::rename(&root, &out).unwrap();
    mend_all(&notes, "");
    assert_eq!(left(), 1, "it's back later");
    fs::rename(&out, &root).unwrap();
    mend_all(&notes, "");
    assert_eq!((left(), fs::read_dir(&root).unwrap().count()), (0, 1));
}
