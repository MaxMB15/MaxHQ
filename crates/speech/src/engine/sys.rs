// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The engine's C interface, for the one release this build pins. The
//! structs are laid out as its header has them, and [`Library::open`]
//! compares each one's size with the library's before anything is called.

use std::ffi::{c_char, c_int, c_void};
use std::path::Path;

/// `TRANSCRIBE_OK`.
pub const OK: c_int = 0;
/// A decode that ran out of room, whose text so far still reads.
pub const TRUNCATED: c_int = 18;
/// A decode that fell into repeating itself, whose text so far still reads.
pub const REPETITION: c_int = 19;

/// `TRANSCRIBE_FEATURE_VOCABULARY`.
pub const TAKES_WORDS: c_int = 7;
/// `TRANSCRIBE_ROLE_ASR`.
pub const ROLE_SPEECH: u32 = 1;
/// `TRANSCRIBE_ROLE_VAD`.
pub const ROLE_VOICE: u32 = 1 << 3;
/// `TRANSCRIBE_EXT_SLOT_STREAM`.
pub const SLOT_STREAM: c_int = 1;
/// `TRANSCRIBE_EXT_KIND_PARAKEET_BUFFERED_STREAM`.
pub const BUFFERED_STREAM: u32 = 0x5342_4B50;
/// `TRANSCRIBE_STREAM_COMMIT_ON_FINALIZE`.
pub const COMMIT_AT_END: c_int = 1;

#[repr(C)]
pub struct LoadParams {
    pub struct_size: u64,
    pub backend: c_int,
    pub device: *const c_void,
    pub no_mmap: bool,
    pub metadata_only: bool,
}

#[repr(C)]
pub struct SessionParams {
    pub struct_size: u64,
    pub n_threads: c_int,
    pub kv_type: c_int,
    pub n_ctx: i32,
}

#[repr(C)]
pub struct RunParams {
    pub struct_size: u64,
    pub task: c_int,
    pub timestamps: c_int,
    pub pnc: c_int,
    pub itn: c_int,
    pub diarize: c_int,
    pub language: *const c_char,
    pub target_language: *const c_char,
    pub keep_special_tags: bool,
    pub family: *const Ext,
    pub spec_k_drafts: i32,
    pub vocabulary: *const *const c_char,
    pub n_vocabulary: i32,
    pub prompt: *const c_char,
    pub prefix: *const c_char,
    pub transcript_style: c_int,
}

#[repr(C)]
pub struct Capabilities {
    pub struct_size: u64,
    pub native_sample_rate: i32,
    pub n_languages: c_int,
    pub languages: *const *const c_char,
    pub max_timestamp_kind: c_int,
    pub supports_language_detect: bool,
    pub supports_translate: bool,
    pub supports_streaming: bool,
    pub supports_spec_decode: bool,
    pub max_audio_ms: i64,
    pub n_translate_target_languages: c_int,
    pub translate_target_languages: *const *const c_char,
}

#[repr(C)]
pub struct Ext {
    pub size: u64,
    pub kind: u32,
}

#[repr(C)]
pub struct BufferedStream {
    pub ext: Ext,
    pub left_ms: i32,
    pub chunk_ms: i32,
    pub right_ms: i32,
}

#[repr(C)]
pub struct StreamParams {
    pub struct_size: u64,
    pub family: *const Ext,
    pub commit_policy: c_int,
    pub stable_prefix_agreement_n: u32,
}

#[repr(C)]
pub struct VadSessionParams {
    pub struct_size: u64,
    pub n_threads: i32,
}

#[repr(C)]
pub struct VadInfo {
    pub struct_size: u64,
    pub sample_rate: i32,
    pub frame_samples: i32,
}

#[repr(C)]
pub struct VadResult {
    pub struct_size: u64,
    pub n_probs: i32,
    pub first_frame: i64,
    pub n_segments: i32,
}

macro_rules! library {
    ($($name:ident: fn($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        /// The library and the calls this crate makes to it. The library
        /// stays loaded for as long as the calls can be made.
        pub struct Library {
            $(pub $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)*
            _library: libloading::Library,
        }

        impl Library {
            /// Finds every call in `library`.
            fn bind(library: libloading::Library) -> Result<Self, String> {
                Ok(Self {
                    $($name: {
                        let name = concat!("transcribe_", stringify!($name));
                        // SAFETY: the type is the one the pinned release's
                        // header gives the function of this name.
                        *unsafe { library.get(name.as_bytes()) }
                            .map_err(|_| format!("the engine has no {name}"))?
                    },)*
                    _library: library,
                })
            }
        }
    };
}

library! {
    version: fn() -> *const c_char;
    status_string: fn(c_int) -> *const c_char;
    abi_struct_size: fn(c_int) -> usize;
    log_set: fn(Option<unsafe extern "C" fn(c_int, *const c_char, *mut c_void)>, *mut c_void);
    init_backends: fn(*const c_char) -> c_int;
    model_load_file: fn(*const c_char, *const LoadParams, *mut *mut c_void) -> c_int;
    model_free: fn(*mut c_void);
    model_roles: fn(*const c_void) -> u32;
    model_supports: fn(*const c_void, c_int) -> bool;
    model_accepts_ext_kind: fn(*const c_void, c_int, u32) -> bool;
    model_backend: fn(*const c_void) -> *const c_char;
    capabilities_init: fn(*mut Capabilities);
    model_get_capabilities: fn(*const c_void, *mut Capabilities) -> c_int;
    session_params_init: fn(*mut SessionParams);
    session_init: fn(*mut c_void, *const SessionParams, *mut *mut c_void) -> c_int;
    session_free: fn(*mut c_void);
    run_params_init: fn(*mut RunParams);
    run: fn(*mut c_void, *const f32, c_int, *const RunParams) -> c_int;
    full_text: fn(*const c_void) -> *const c_char;
    stream_params_init: fn(*mut StreamParams);
    stream_begin: fn(*mut c_void, *const RunParams, *const StreamParams) -> c_int;
    stream_feed: fn(*mut c_void, *const f32, c_int, *mut c_void) -> c_int;
    stream_reset: fn(*mut c_void);
    vad_session_params_init: fn(*mut VadSessionParams);
    vad_session_init: fn(*mut c_void, *const VadSessionParams, *mut *mut c_void) -> c_int;
    vad_session_free: fn(*mut c_void);
    vad_info_init: fn(*mut VadInfo);
    vad_get_info: fn(*const c_void, *mut VadInfo) -> c_int;
    vad_stream_feed: fn(*mut c_void, *const f32, c_int) -> c_int;
    vad_stream_reset: fn(*mut c_void);
    vad_result_init: fn(*mut VadResult);
    vad_get_result: fn(*const c_void, *mut VadResult) -> c_int;
    vad_probs: fn(*const c_void) -> *const f32;
}

/// Each struct's number in the library's own list, with its size here.
const SIZES: [(c_int, usize, &str); 8] = [
    (0, size_of::<LoadParams>(), "load params"),
    (1, size_of::<SessionParams>(), "session params"),
    (2, size_of::<RunParams>(), "run params"),
    (3, size_of::<StreamParams>(), "stream params"),
    (4, size_of::<Capabilities>(), "capabilities"),
    (12, size_of::<Ext>(), "extension"),
    (24, size_of::<VadInfo>(), "voice info"),
    (27, size_of::<VadResult>(), "voice result"),
];

impl Library {
    /// Opens the library at `path`, with the ones it needs beside it, and
    /// checks that it's `version` and that its structs are the ones here.
    pub fn open(path: &Path, version: &str) -> Result<Self, String> {
        // SAFETY: the caller checked the file against its pinned SHA-256,
        // and that release does nothing but set itself up when it loads.
        let library =
            unsafe { load(path) }.map_err(|err| format!("the engine didn't load: {err}"))?;
        let library = Self::bind(library)?;
        // SAFETY: both calls take no pointers, and the text is static.
        let found = unsafe { text((library.version)()) };
        if found != version {
            return Err(format!("the engine is {found}, not {version}"));
        }
        for (which, size, name) in SIZES {
            // SAFETY: it only looks the number up.
            let theirs = unsafe { (library.abi_struct_size)(which) };
            if theirs != size {
                return Err(format!(
                    "the engine's {name} are {theirs} bytes, not {size}"
                ));
            }
        }
        Ok(library)
    }
}

#[cfg(not(windows))]
unsafe fn load(path: &Path) -> Result<libloading::Library, libloading::Error> {
    // SAFETY: as the caller promises.
    unsafe { libloading::Library::new(path) }
}

/// Windows looks for the libraries beside this one only when asked to.
#[cfg(windows)]
unsafe fn load(path: &Path) -> Result<libloading::Library, libloading::Error> {
    use libloading::os::windows::{Library, LOAD_WITH_ALTERED_SEARCH_PATH};
    // SAFETY: as the caller promises.
    unsafe { Library::load_with_flags(path, LOAD_WITH_ALTERED_SEARCH_PATH) }.map(Into::into)
}

/// The library's text at `at`, or empty for none.
///
/// # Safety
///
/// `at` is null or points at a C string that lives through this call.
pub unsafe fn text(at: *const c_char) -> String {
    if at.is_null() {
        return String::new();
    }
    // SAFETY: as the caller promises.
    unsafe { std::ffi::CStr::from_ptr(at) }
        .to_string_lossy()
        .into_owned()
}
