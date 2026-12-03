// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Hunspell dictionaries, the ones LibreOffice, Firefox and enchant read on
//! Linux, checked with `spellbook`. Distributions package them one language
//! at a time, so for a language you use that has none, Settings names the
//! package that adds it.

#![cfg_attr(
    not(target_os = "linux"),
    allow(
        dead_code,
        reason = "only Linux reads Hunspell dictionaries; the tests run on any Unix"
    )
)]

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::speller::{self, Language, Speller, Word};

/// Where distributions put dictionaries, after the folders in `DICPATH`.
const FOLDERS: [&str; 4] = [
    "/usr/share/hunspell",
    "/usr/share/myspell",
    "/usr/share/myspell/dicts",
    "/usr/local/share/hunspell",
];

/// The folders to look for dictionaries in, those in `DICPATH` first, as
/// Hunspell itself does.
pub fn folders(dicpath: Option<&OsStr>) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = dicpath
        .map(|list| std::env::split_paths(list).collect())
        .unwrap_or_default();
    folders.extend(FOLDERS.iter().map(PathBuf::from));
    folders
}

/// An installed dictionary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    /// Its name, which is its language, such as `en_US` or `nl`.
    pub name: String,
    /// The affix file, which says how words bend.
    pub aff: PathBuf,
    /// The word list.
    pub dic: PathBuf,
}

/// The dictionaries in `folders`, by name: each word list with an affix
/// file next to it. A name in an earlier folder hides the same name in a
/// later one, and hyphenation lists, which have no affix file, are left out.
pub fn installed(folders: &[PathBuf]) -> Vec<Installed> {
    let mut found = BTreeMap::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let dic = entry.path();
            if dic.extension() != Some(OsStr::new("dic")) {
                continue;
            }
            let Some(name) = dic.file_stem().and_then(OsStr::to_str) else {
                continue;
            };
            let aff = dic.with_extension("aff");
            if !found.contains_key(name) && aff.is_file() {
                let name = name.to_owned();
                found.insert(name.clone(), Installed { name, aff, dic });
            }
        }
    }
    found.into_values().collect()
}

/// The languages you use, best first, as tags such as `nl-NL`, from the
/// locale variables `var` reads: `LANGUAGE`'s list, then the first of
/// `LC_ALL`, `LC_MESSAGES` and `LANG` that's set. The C locale names none.
pub fn preferred(var: impl Fn(&str) -> Option<String>) -> Vec<String> {
    let mut locales: Vec<String> = var("LANGUAGE")
        .map(|list| list.split(':').map(str::to_owned).collect())
        .unwrap_or_default();
    locales.extend(
        ["LC_ALL", "LC_MESSAGES", "LANG"]
            .into_iter()
            .find_map(|name| var(name).filter(|locale| !locale.is_empty())),
    );
    let mut tags = Vec::new();
    for locale in locales {
        // `nl_NL.UTF-8` or `de_DE@euro` names the language before the dot
        // or the at sign.
        let bare = locale.split(['.', '@']).next().unwrap_or_default();
        if bare.is_empty() || bare == "C" || bare == "POSIX" {
            continue;
        }
        let (language, region) = speller::parts(bare);
        let tag = speller::tag(&language, region.as_deref());
        if !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    tags
}

/// The family of distributions a system belongs to, which decides what its
/// dictionary packages are called.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Distro {
    /// Debian, Ubuntu and the systems built on them.
    Debian,
    /// Arch and the systems built on it.
    Arch,
    /// openSUSE and SUSE Linux Enterprise.
    Suse,
    /// Fedora and anything else, where `hunspell-<language>` is the usual
    /// name.
    Other,
}

/// The distribution family `/etc/os-release` describes, by its `ID` and
/// `ID_LIKE`.
pub fn distro(os_release: &str) -> Distro {
    let ids: Vec<String> = os_release
        .lines()
        .filter_map(|line| {
            line.strip_prefix("ID=")
                .or_else(|| line.strip_prefix("ID_LIKE="))
        })
        .flat_map(|value| {
            value
                .trim_matches(['"', '\''])
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect();
    let any = |wanted: fn(&str) -> bool| ids.iter().any(|id| wanted(id));
    if any(|id| matches!(id, "debian" | "ubuntu")) {
        Distro::Debian
    } else if any(|id| id == "arch") {
        Distro::Arch
    } else if any(|id| id.starts_with("suse") || id.starts_with("opensuse") || id == "sles") {
        Distro::Suse
    } else {
        Distro::Other
    }
}

/// The package that adds a dictionary for the language `tag` names.
pub fn package(tag: &str, distro: Distro) -> String {
    let (language, region) = speller::parts(tag);
    let region = region.map(|region| region.to_ascii_lowercase());
    // Only some languages come in a package per region. Elsewhere the
    // region is left out, or the main one stands in.
    let region_of = |regions: &[&str], main: &str| {
        region
            .as_deref()
            .filter(|region| regions.contains(region))
            .unwrap_or(main)
            .to_owned()
    };
    match (distro, language.as_str()) {
        (Distro::Debian, "en") => {
            format!(
                "hunspell-en-{}",
                region_of(&["au", "ca", "gb", "us", "za"], "us")
            )
        }
        (Distro::Debian, "de") => format!("hunspell-de-{}", region_of(&["at", "ch", "de"], "de")),
        (Distro::Debian, "pt") => format!("hunspell-pt-{}", region_of(&["br", "pt"], "pt")),
        (Distro::Arch, "en") => {
            format!("hunspell-en_{}", region_of(&["au", "ca", "gb", "us"], "us"))
        }
        (Distro::Arch, "es") => {
            let region = region.as_deref().filter(|region| region.len() == 2);
            format!("hunspell-es_{}", region.unwrap_or("es"))
        }
        (Distro::Suse, _) => {
            let region = region.map_or_else(
                || speller::main_region(&language),
                |region| region.to_ascii_uppercase(),
            );
            format!("myspell-{language}_{region}")
        }
        _ => format!("hunspell-{language}"),
    }
}

/// The character set an affix file names on its `SET` line, if any.
fn charset(aff: &[u8]) -> Option<String> {
    let aff = aff.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(aff);
    aff.split(|byte| *byte == b'\n').find_map(|line| {
        let value = line.strip_prefix(b"SET")?;
        if !value.first()?.is_ascii_whitespace() {
            return None;
        }
        Some(String::from_utf8_lossy(value).trim().to_owned())
    })
}

/// A dictionary file as text, from the character set its affix file names.
/// `spellbook` takes text and leaves this to its caller. Without a `SET`
/// line the file is Latin-1, as in Hunspell. A character set other than
/// UTF-8, Latin-1 or Latin-9 gives none.
pub fn decode(bytes: &[u8], charset: Option<&str>) -> Option<String> {
    let name = charset.map(|name| name.to_ascii_uppercase().replace(['-', '_'], ""));
    match name.as_deref() {
        Some("UTF8") => {
            let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
            Some(String::from_utf8_lossy(bytes).into_owned())
        }
        None | Some("ISO88591") => Some(bytes.iter().map(|&byte| char::from(byte)).collect()),
        Some("ISO885915") => Some(bytes.iter().map(|&byte| latin9(byte)).collect()),
        Some(_) => None,
    }
}

/// A Latin-9 byte as a character. It's Latin-1 but for the euro sign and
/// seven letters.
fn latin9(byte: u8) -> char {
    match byte {
        0xA4 => '€',
        0xA6 => 'Š',
        0xA8 => 'š',
        0xB4 => 'Ž',
        0xB8 => 'ž',
        0xBC => 'Œ',
        0xBD => 'œ',
        0xBE => 'Ÿ',
        _ => char::from(byte),
    }
}

/// A Hunspell dictionary for one language.
pub struct Hunspell {
    /// The dictionary's name as a tag, such as `en-US`.
    tag: String,
    dictionary: spellbook::Dictionary,
}

impl Language for Hunspell {
    fn tag(&self) -> &str {
        &self.tag
    }

    fn rejects(&self, _sentence: &str, words: &[&Word]) -> Vec<bool> {
        words
            .iter()
            .map(|word| !self.dictionary.check(&plain(&word.text)))
            .collect()
    }

    fn guesses(&self, word: &str) -> Vec<String> {
        let mut guesses = Vec::new();
        self.dictionary.suggest(&plain(word), &mut guesses);
        guesses
    }

    fn learn(&mut self, word: &str) {
        // A slash would start the word's affix flags.
        if word.contains('/') {
            return;
        }
        if let Err(error) = self.dictionary.add(&plain(word)) {
            tracing::debug!(%error, "couldn't add a word to a dictionary");
        }
    }
}

/// A word with curly apostrophes made straight, as dictionaries list them.
fn plain(word: &str) -> String {
    word.replace('’', "'")
}

/// Loads an installed dictionary, or none when it can't be read.
pub fn load(installed: &Installed) -> Option<Hunspell> {
    let read = |path: &Path| match std::fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(error) => {
            tracing::info!(%error, path = %path.display(), "couldn't read a dictionary");
            None
        }
    };
    let aff = read(&installed.aff)?;
    let dic = read(&installed.dic)?;
    let charset = charset(&aff);
    let (Some(aff), Some(dic)) = (
        decode(&aff, charset.as_deref()),
        decode(&dic, charset.as_deref()),
    ) else {
        tracing::info!(name = %installed.name, ?charset, "skipping a dictionary in a character set spell check can't read");
        return None;
    };
    match spellbook::Dictionary::new(&aff, &dic) {
        Ok(dictionary) => Some(Hunspell {
            tag: installed.name.replace('_', "-"),
            dictionary,
        }),
        Err(error) => {
            tracing::info!(%error, name = %installed.name, "couldn't load a dictionary");
            None
        }
    }
}

/// Loads the dictionaries for the languages you use from `installed` and
/// teaches each the words you taught it before. Returns the speller and
/// the languages with no dictionary, as tags.
pub fn speller(
    preferred: &[String],
    installed: &[Installed],
    learned: &[String],
) -> (Speller<Hunspell>, Vec<String>) {
    let names: Vec<String> = installed.iter().map(|found| found.name.clone()).collect();
    let (chosen, missing) = speller::choose(preferred, &names);
    let mut speller = Speller::new(
        chosen
            .into_iter()
            .filter_map(|index| load(&installed[index]))
            .collect(),
    );
    for word in learned {
        speller.learn(word);
    }
    (speller, missing)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    /// A folder of its own under the temporary folder, removed on drop.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("maxhq-hunspell-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn write(&self, name: &str, bytes: &[u8]) {
            std::fs::write(self.0.join(name), bytes).unwrap();
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn dictionaries_are_found_by_name_and_earlier_folders_win() {
        let first = Folder::new("first");
        let second = Folder::new("second");
        first.write("en_US.aff", b"");
        first.write("en_US.dic", b"0\n");
        first.write("nl.aff", b"");
        first.write("nl.dic", b"0\n");
        // A hyphenation list has no affix file.
        first.write("hyph_nl.dic", b"");
        second.write("en_US.aff", b"");
        second.write("en_US.dic", b"0\n");
        second.write("de_DE.aff", b"");
        second.write("de_DE.dic", b"0\n");
        second.write("README.txt", b"");

        let found = installed(&[first.0.clone(), second.0.clone(), first.0.join("gone")]);
        let names: Vec<&str> = found.iter().map(|found| found.name.as_str()).collect();
        assert_eq!(names, ["de_DE", "en_US", "nl"]);
        assert_eq!(found[1].dic, first.0.join("en_US.dic"));
        assert_eq!(found[1].aff, first.0.join("en_US.aff"));
    }

    #[test]
    fn dicpath_comes_before_the_system_folders() {
        let found = folders(Some(OsStr::new("/opt/dicts:/home/someone/dicts")));
        assert_eq!(found[0], PathBuf::from("/opt/dicts"));
        assert_eq!(found[1], PathBuf::from("/home/someone/dicts"));
        assert_eq!(found[2], PathBuf::from("/usr/share/hunspell"));
        assert_eq!(folders(None)[0], PathBuf::from("/usr/share/hunspell"));
    }

    fn locale(vars: &[(&str, &str)]) -> Vec<String> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        preferred(|name| vars.get(name).cloned())
    }

    #[test]
    fn languages_come_from_the_locale() {
        assert_eq!(
            locale(&[("LANGUAGE", "nl_NL:en"), ("LANG", "de_DE.UTF-8")]),
            ["nl-NL", "en", "de-DE"]
        );
        assert_eq!(
            locale(&[("LC_ALL", "fr_FR@euro"), ("LANG", "en_US.UTF-8")]),
            ["fr-FR"]
        );
        assert_eq!(
            locale(&[("LC_ALL", ""), ("LANG", "en_GB.UTF-8")]),
            ["en-GB"]
        );
        assert_eq!(locale(&[("LANG", "C.UTF-8")]), Vec::<String>::new());
        assert_eq!(locale(&[("LANG", "POSIX")]), Vec::<String>::new());
        assert_eq!(locale(&[]), Vec::<String>::new());
    }

    #[test]
    fn os_release_names_the_family() {
        assert_eq!(
            distro("NAME=\"Ubuntu\"\nID=ubuntu\nID_LIKE=debian\n"),
            Distro::Debian
        );
        assert_eq!(
            distro("ID=pop\nID_LIKE=\"ubuntu debian\"\n"),
            Distro::Debian
        );
        assert_eq!(distro("ID=manjaro\nID_LIKE=arch\n"), Distro::Arch);
        assert_eq!(
            distro("ID=\"opensuse-tumbleweed\"\nID_LIKE=\"opensuse suse\"\n"),
            Distro::Suse
        );
        assert_eq!(distro("ID=fedora\n"), Distro::Other);
        assert_eq!(distro(""), Distro::Other);
    }

    #[test]
    fn each_family_names_its_own_package() {
        assert_eq!(package("nl-NL", Distro::Debian), "hunspell-nl");
        assert_eq!(package("en-GB", Distro::Debian), "hunspell-en-gb");
        assert_eq!(package("en", Distro::Debian), "hunspell-en-us");
        assert_eq!(package("en-IN", Distro::Debian), "hunspell-en-us");
        assert_eq!(package("de-CH", Distro::Debian), "hunspell-de-ch");
        assert_eq!(package("pt-BR", Distro::Debian), "hunspell-pt-br");
        assert_eq!(package("en-GB", Distro::Arch), "hunspell-en_gb");
        assert_eq!(package("es-MX", Distro::Arch), "hunspell-es_mx");
        assert_eq!(package("es", Distro::Arch), "hunspell-es_es");
        assert_eq!(package("nl", Distro::Arch), "hunspell-nl");
        assert_eq!(package("nl", Distro::Suse), "myspell-nl_NL");
        assert_eq!(package("en", Distro::Suse), "myspell-en_US");
        assert_eq!(package("de-AT", Distro::Suse), "myspell-de_AT");
        assert_eq!(package("fr-CA", Distro::Other), "hunspell-fr");
    }

    #[test]
    fn files_decode_from_their_character_set() {
        assert_eq!(
            charset(b"\xEF\xBB\xBFSET UTF-8\r\nTRY abc\n").as_deref(),
            Some("UTF-8")
        );
        assert_eq!(
            charset(b"# no set\nSETX\nSET\tISO8859-15\n").as_deref(),
            Some("ISO8859-15")
        );
        assert_eq!(charset(b"TRY abc\n"), None);

        assert_eq!(
            decode(b"\xEF\xBB\xBFcaf\xC3\xA9", Some("UTF-8")).as_deref(),
            Some("café")
        );
        assert_eq!(
            decode(b"caf\xE9", Some("ISO8859-1")).as_deref(),
            Some("café")
        );
        assert_eq!(decode(b"caf\xE9", None).as_deref(), Some("café"));
        assert_eq!(
            decode(b"\xA4 \xBD", Some("ISO-8859-15")).as_deref(),
            Some("€ œ")
        );
        assert_eq!(decode(b"\xA4", Some("ISO8859-1")).as_deref(), Some("¤"));
        assert_eq!(decode(b"abc", Some("KOI8-R")), None);
    }

    fn word(text: &str) -> Word {
        Word {
            range: 0..text.encode_utf16().count(),
            text: text.to_owned(),
        }
    }

    #[test]
    fn a_dictionary_checks_guesses_and_learns() {
        let folder = Folder::new("load");
        folder.write("en_US.aff", b"SET UTF-8\nTRY lowerdhc\n");
        folder.write("en_US.dic", b"3\nhello\nworld\ndon't\n");
        // Latin-1 bytes, read the way the affix file says.
        folder.write("fr.aff", b"SET ISO8859-1\n");
        folder.write("fr.dic", b"1\ncaf\xE9\n");
        let found = installed(std::slice::from_ref(&folder.0));

        let mut english = load(&found[0]).expect("en_US loads");
        assert_eq!(english.tag(), "en-US");
        let words = [word("hello"), word("helo"), word("don’t")];
        let words: Vec<&Word> = words.iter().collect();
        assert_eq!(english.rejects("", &words), [false, true, false]);
        assert!(english.guesses("helo").contains(&"hello".to_owned()));
        english.learn("maxhq");
        assert_eq!(english.rejects("", &[&word("maxhq")]), [false]);

        let french = load(&found[1]).expect("fr loads");
        assert_eq!(french.rejects("", &[&word("café")]), [false]);
    }

    #[test]
    fn the_speller_loads_what_you_use_and_names_what_is_missing() {
        let folder = Folder::new("speller");
        folder.write("en_US.aff", b"SET UTF-8\n");
        folder.write("en_US.dic", b"2\nthe\nfix\n");
        folder.write("nl.aff", b"SET UTF-8\n");
        folder.write("nl.dic", b"2\nde\nfout\n");
        let found = installed(std::slice::from_ref(&folder.0));

        let (speller, missing) = speller(
            &["nl-NL".to_owned(), "fr-FR".to_owned()],
            &found,
            &["maxhq".to_owned()],
        );
        assert_eq!(missing, ["fr-FR"]);
        let words: Vec<String> = speller
            .check("De fout. The fix. Maxhq wrold.")
            .into_iter()
            .map(|found| found.word)
            .collect();
        assert_eq!(words, ["wrold"]);
    }
}
