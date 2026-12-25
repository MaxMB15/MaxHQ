// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Shuts the helper in before it reads a model. A model file is read by the
//! engine's native code, and it can be one somebody gave you. So by then
//! the helper can reach no network, start no program, ask no other app or
//! service for anything, use no microphone and write nothing but macOS's
//! own cache of compiled graphics programs. Of your files it reads only the
//! three it was told to load.

use crate::wire::Load;

/// Shuts this process in for good, except for what `load` names.
#[cfg(target_os = "macos")]
pub fn shut_in(load: &Load) -> Result<(), String> {
    macos::apply(&macos::profile(load)?)
}

/// Other systems run no helper yet.
#[cfg(not(target_os = "macos"))]
pub fn shut_in(_: &Load) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos {
    use std::ffi::{c_char, c_int, CStr, CString};
    use std::path::{Path, PathBuf};
    use std::ptr;

    use crate::wire::Load;

    /// The services Metal needs: its compiler and the folder it caches in,
    /// and what other versions of macOS look up on the way there. Any other
    /// could open a page or an app for whoever asks.
    const SERVICES: [&str; 9] = [
        "com.apple.MTLCompilerService",
        "com.apple.bsd.dirhelper",
        "com.apple.cfprefsd.agent",
        "com.apple.cfprefsd.daemon",
        "com.apple.cvmsServ",
        "com.apple.gpumemd.source",
        "com.apple.logd",
        "com.apple.system.notification_center",
        "com.apple.system.opendirectoryd.libinfo",
    ];

    /// The rules, in the sandbox's own language. A later rule wins.
    pub fn profile(load: &Load) -> Result<String, String> {
        let home = std::env::home_dir().ok_or("there's no home folder")?;
        // The sandbox compares real paths, and the Hugging Face cache is
        // links.
        let home = quoted(&real(&home)?)?;
        let engine = quoted(&real(&load.engine)?)?;
        let model = quoted(&real(&load.model)?)?;
        let voice = quoted(&real(&load.voice)?)?;
        let cache = quoted(&real(&user_cache()?)?)?;
        let services = SERVICES.map(|name| format!("(global-name \"{name}\")"));
        let services = services.join(" ");
        Ok(format!(
            "(version 1)
(allow default)
(deny network*)
(deny process-exec* process-fork)
(deny mach-lookup)
(allow mach-lookup {services})
(deny device-microphone device-camera)
(deny file-write*)
(allow file-write* (literal \"/dev/null\"))
(allow file-write* (require-all (subpath {cache})
    (regex #\"/(com\\.apple\\.(metal|metalfe|gpuarchiver)|com\\.maxagenthq\\.maxhq-speech|maxhq-speech)\")))
(deny file-read-data (subpath {home}))
(allow file-read-data (subpath {engine}) (literal {model}) (literal {voice}))
"
        ))
    }

    fn real(path: &Path) -> Result<PathBuf, String> {
        std::fs::canonicalize(path).map_err(|err| format!("{}: {err}", path.display()))
    }

    /// A path as the rules write one. A quote or a line break in it could
    /// end it early, so a path with one is refused.
    fn quoted(path: &Path) -> Result<String, String> {
        path.to_str()
            .filter(|text| !text.contains(['"', '\\', '\n', '\r']))
            .map(|text| format!("\"{text}\""))
            .ok_or_else(|| format!("{} has a name the sandbox can't take", path.display()))
    }

    /// The folder macOS keeps each program's compiled graphics programs in.
    fn user_cache() -> Result<PathBuf, String> {
        let mut path = [0u8; 1024];
        // SAFETY: it writes at most the length it's given, with a NUL.
        let length = unsafe {
            libc::confstr(
                libc::_CS_DARWIN_USER_CACHE_DIR,
                path.as_mut_ptr().cast(),
                path.len(),
            )
        };
        CStr::from_bytes_until_nul(&path)
            .ok()
            .filter(|_| length > 1)
            .and_then(|path| path.to_str().ok())
            .map(PathBuf::from)
            .ok_or_else(|| "macOS gave no cache folder".to_owned())
    }

    unsafe extern "C" {
        /// Deprecated since 10.8 with no replacement for a program outside
        /// the App Store, and what browsers shut their own helpers in with.
        fn sandbox_init(profile: *const c_char, flags: u64, error: *mut *mut c_char) -> c_int;
        fn sandbox_free_error(error: *mut c_char);
    }

    pub fn apply(profile: &str) -> Result<(), String> {
        let profile = CString::new(profile).map_err(|_| "a path has a NUL in it".to_owned())?;
        let mut error = ptr::null_mut();
        // SAFETY: the profile is a C string and `error` a place for one,
        // which is read and then freed as the call says.
        unsafe {
            if sandbox_init(profile.as_ptr(), 0, &mut error) == 0 {
                return Ok(());
            }
            let reason = if error.is_null() {
                "no reason given".to_owned()
            } else {
                let text = CStr::from_ptr(error).to_string_lossy().into_owned();
                sandbox_free_error(error);
                text
            };
            Err(format!("the helper couldn't be shut in: {reason}"))
        }
    }
}
