// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A file's bytes as the editor's text, and an edit's lines back into the
//! bytes. The editor sees every line ending as `\n`. The bytes of a line it
//! doesn't change never pass through here changed: they're copied from the
//! old file as they are, with their own ending and whatever they hold.

use maxhq_protocol::files::{FileEncoding, FilesWhy, LineEdit, LineEndings, MAX_EDITED_FILE};

use super::No;

/// How far into a file a zero byte marks it as something other than text, as
/// the apps look at one.
const SNIFF: usize = 8 * 1024;

/// What Windows-1252 has at 0x80 to 0x9f. The five bytes it leaves out stand
/// for the control characters of the same number, so every byte has one
/// character and comes back as itself.
const HIGH: [char; 32] = [
    '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}',
    '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{2dc}', '\u{2122}', '\u{161}', '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
];

/// How one line ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ending {
    Lf,
    Crlf,
    Cr,
}

impl Ending {
    fn text(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::Crlf => "\r\n",
            Self::Cr => "\r",
        }
    }
}

/// How many lines end in each way.
#[derive(Clone, Copy, Debug, Default)]
struct Counts {
    lf: u32,
    crlf: u32,
    cr: u32,
}

impl Counts {
    fn add(&mut self, ending: Ending) {
        match ending {
            Ending::Lf => self.lf += 1,
            Ending::Crlf => self.crlf += 1,
            Ending::Cr => self.cr += 1,
        }
    }

    fn all(self) -> u32 {
        self.lf + self.crlf + self.cr
    }

    /// The one most lines have.
    fn usual(self) -> Ending {
        if self.crlf > self.lf && self.crlf >= self.cr {
            Ending::Crlf
        } else if self.cr > self.lf {
            Ending::Cr
        } else {
            Ending::Lf
        }
    }

    fn endings(self) -> LineEndings {
        let all = self.all();
        if self.lf == all {
            LineEndings::Lf
        } else if self.crlf == all {
            LineEndings::Crlf
        } else if self.cr == all {
            LineEndings::Cr
        } else {
            LineEndings::Mixed
        }
    }
}

/// A line: its bytes without its ending, and that ending. The last line has
/// none.
struct Line<'a> {
    bytes: &'a [u8],
    ending: Option<Ending>,
}

/// The lines of a file, the empty one after a last ending included.
struct Lines<'a> {
    left: Option<&'a [u8]>,
    encoding: FileEncoding,
}

impl<'a> Lines<'a> {
    /// The lines of `body`, a file without its mark.
    fn of(body: &'a [u8], encoding: FileEncoding) -> Self {
        Self {
            left: Some(body),
            encoding,
        }
    }
}

impl<'a> Iterator for Lines<'a> {
    type Item = Line<'a>;

    fn next(&mut self) -> Option<Line<'a>> {
        let left = self.left?;
        let width = width(self.encoding);
        let unit = |at: usize| match self.encoding {
            FileEncoding::Utf16Le => u16::from_le_bytes([left[at], left[at + 1]]),
            FileEncoding::Utf16Be => u16::from_be_bytes([left[at], left[at + 1]]),
            _ => u16::from(left[at]),
        };
        let units = left.len() / width;
        let end = if width == 1 {
            left.iter().position(|byte| matches!(byte, b'\n' | b'\r'))
        } else {
            (0..units).find(|at| matches!(unit(at * width), 0x0a | 0x0d))
        };
        let Some(end) = end else {
            self.left = None;
            return Some(Line {
                bytes: left,
                ending: None,
            });
        };
        let ending = if unit(end * width) == 0x0a {
            Ending::Lf
        } else if end + 1 < units && unit((end + 1) * width) == 0x0a {
            Ending::Crlf
        } else {
            Ending::Cr
        };
        let after = (end + ending.text().len()) * width;
        self.left = Some(&left[after..]);
        Some(Line {
            bytes: &left[..end * width],
            ending: Some(ending),
        })
    }
}

/// How many bytes a line ending's characters take.
fn width(encoding: FileEncoding) -> usize {
    match encoding {
        FileEncoding::Utf16Le | FileEncoding::Utf16Be => 2,
        _ => 1,
    }
}

/// How many bytes of a file are its mark.
fn mark(encoding: FileEncoding) -> usize {
    match encoding {
        FileEncoding::Utf8 | FileEncoding::Windows1252 => 0,
        FileEncoding::Utf8Bom => 3,
        FileEncoding::Utf16Le | FileEncoding::Utf16Be => 2,
    }
}

/// Whether a file without a mark for UTF-16 holds something other than text.
pub(super) fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(SNIFF)].contains(&0)
}

/// How `bytes` write their text, or none when they aren't text.
fn encoding_of(bytes: &[u8]) -> Option<FileEncoding> {
    let utf16 = if bytes.starts_with(&[0xff, 0xfe]) {
        Some(FileEncoding::Utf16Le)
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        Some(FileEncoding::Utf16Be)
    } else {
        None
    };
    if let Some(encoding) = utf16 {
        return bytes.len().is_multiple_of(2).then_some(encoding);
    }
    if is_binary(bytes) {
        return None;
    }
    if std::str::from_utf8(bytes).is_err() {
        return Some(FileEncoding::Windows1252);
    }
    Some(if bytes.starts_with("\u{feff}".as_bytes()) {
        FileEncoding::Utf8Bom
    } else {
        FileEncoding::Utf8
    })
}

/// A file as the editor reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Text {
    /// The text, with every line ending as `\n`.
    pub(super) text: String,
    pub(super) encoding: FileEncoding,
    pub(super) endings: LineEndings,
    /// How many lines there are, the empty one after a last ending included.
    pub(super) lines: u32,
}

/// The text of a file, or none when it isn't text.
pub(super) fn read(bytes: &[u8]) -> Option<Text> {
    let encoding = encoding_of(bytes)?;
    let body = &bytes[mark(encoding)..];
    let mut text = String::with_capacity(body.len());
    let mut counts = Counts::default();
    for line in Lines::of(body, encoding) {
        decode(line.bytes, encoding, &mut text);
        if let Some(ending) = line.ending {
            text.push('\n');
            counts.add(ending);
        }
    }
    Some(Text {
        text,
        encoding,
        endings: counts.endings(),
        lines: counts.all() + 1,
    })
}

fn decode(bytes: &[u8], encoding: FileEncoding, into: &mut String) {
    match encoding {
        FileEncoding::Utf8 | FileEncoding::Utf8Bom => {
            // The whole file was looked at, and a line ending is never part
            // of another character.
            into.push_str(&String::from_utf8_lossy(bytes));
        }
        FileEncoding::Windows1252 => into.extend(bytes.iter().map(|&byte| match byte {
            0x80..=0x9f => HIGH[usize::from(byte - 0x80)],
            _ => char::from(byte),
        })),
        FileEncoding::Utf16Le | FileEncoding::Utf16Be => {
            let units = bytes.as_chunks::<2>().0.iter().map(|&two| {
                if encoding == FileEncoding::Utf16Le {
                    u16::from_le_bytes(two)
                } else {
                    u16::from_be_bytes(two)
                }
            });
            into.extend(
                char::decode_utf16(units).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)),
            );
        }
    }
}

fn encode(text: &str, encoding: FileEncoding, into: &mut Vec<u8>) -> Result<(), No> {
    match encoding {
        FileEncoding::Utf8 | FileEncoding::Utf8Bom => into.extend_from_slice(text.as_bytes()),
        FileEncoding::Windows1252 => {
            for c in text.chars() {
                let byte = match u8::try_from(u32::from(c)) {
                    // These stand for other characters here.
                    Ok(byte @ 0x80..=0x9f) if HIGH[usize::from(byte - 0x80)] != c => None,
                    Ok(byte) => Some(byte),
                    Err(_) => HIGH
                        .iter()
                        .position(|&high| high == c)
                        .and_then(|at| u8::try_from(at + 0x80).ok()),
                };
                into.push(byte.ok_or_else(|| {
                    No::new(
                        FilesWhy::Encoding,
                        format!(
                            "This file isn't UTF-8, and its encoding has no \u{201c}{c}\u{201d}."
                        ),
                    )
                })?);
            }
        }
        FileEncoding::Utf16Le => into.extend(text.encode_utf16().flat_map(u16::to_le_bytes)),
        FileEncoding::Utf16Be => into.extend(text.encode_utf16().flat_map(u16::to_be_bytes)),
    }
    Ok(())
}

/// The file `bytes` with `edits` made to it.
pub(super) fn edited(bytes: &[u8], edits: &[LineEdit]) -> Result<Vec<u8>, No> {
    let Some(encoding) = encoding_of(bytes) else {
        return Err(not_text());
    };
    let past = || No::new(FilesWhy::Invalid, "The edits don't fit this file.");
    let (head, body) = bytes.split_at(mark(encoding));
    let mut counts = Counts::default();
    for line in Lines::of(body, encoding) {
        line.ending
            .into_iter()
            .for_each(|ending| counts.add(ending));
    }
    let mut out = Out {
        bytes: head.to_vec(),
        encoding,
        before: None,
        last: counts.usual(),
        ended: usize::MAX,
    };
    out.bytes.reserve(body.len());
    let mut lines = Lines::of(body, encoding);
    let mut at = 0;
    for edit in edits {
        if edit.from < at || edit.to < edit.from {
            return Err(past());
        }
        while at < edit.from {
            out.keep(&lines.next().ok_or_else(past)?)?;
            at += 1;
        }
        for new in &edit.lines {
            // One that takes a line's place takes its ending too.
            let ending = if at < edit.to {
                at += 1;
                lines.next().ok_or_else(past)?.ending
            } else {
                None
            };
            out.add(new, ending)?;
        }
        while at < edit.to {
            lines.next().ok_or_else(past)?;
            at += 1;
        }
    }
    for line in lines {
        out.keep(&line)?;
    }
    Ok(out.bytes)
}

/// What a file that isn't text says.
pub(super) fn not_text() -> No {
    No::new(FilesWhy::Binary, "This file isn't text.")
}

/// A file while its lines are put together. A line's ending goes in once
/// there's a line after it, since the last one has none.
struct Out {
    bytes: Vec<u8>,
    encoding: FileEncoding,
    /// The ending of the line put in last, if it brought one, or none before
    /// the first line.
    before: Option<Option<Ending>>,
    /// The ending put in last.
    last: Ending,
    /// How long it was once that was in.
    ended: usize,
}

impl Out {
    fn next(&mut self, ending: Option<Ending>) -> Result<(), No> {
        if let Some(before) = self.before.replace(ending) {
            let next = before.unwrap_or(self.last);
            // With nothing in the line, a CR before it and an LF after it
            // would read as one ending.
            let joins =
                self.ended == self.bytes.len() && (self.last, next) == (Ending::Cr, Ending::Lf);
            self.last = if joins { Ending::Cr } else { next };
            encode(self.last.text(), self.encoding, &mut self.bytes)?;
            self.ended = self.bytes.len();
        }
        Ok(())
    }

    fn keep(&mut self, line: &Line<'_>) -> Result<(), No> {
        self.next(line.ending)?;
        self.bytes.extend_from_slice(line.bytes);
        self.fits()
    }

    fn add(&mut self, line: &str, ending: Option<Ending>) -> Result<(), No> {
        if line.contains(['\n', '\r', '\0']) {
            return Err(No::new(
                FilesWhy::Invalid,
                "A line can't hold a line ending or a zero byte.",
            ));
        }
        self.next(ending)?;
        encode(line, self.encoding, &mut self.bytes)?;
        self.fits()
    }

    fn fits(&self) -> Result<(), No> {
        if self.bytes.len() > MAX_EDITED_FILE {
            return Err(too_large());
        }
        Ok(())
    }
}

/// What a file over the limit says.
pub(super) fn too_large() -> No {
    No::new(
        FilesWhy::TooLarge,
        format!("Files over {} MB don't open here.", MAX_EDITED_FILE >> 20),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(from: u32, to: u32, lines: &[&str]) -> LineEdit {
        LineEdit {
            from,
            to,
            lines: lines.iter().map(|&line| line.to_owned()).collect(),
        }
    }

    fn utf16(text: &str, little: bool) -> Vec<u8> {
        let units = "\u{feff}".encode_utf16().chain(text.encode_utf16());
        units
            .flat_map(|unit| {
                if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                }
            })
            .collect()
    }

    #[test]
    fn a_text_reads_with_plain_endings_and_says_what_it_had() {
        let found = |bytes: &[u8]| {
            let text = read(bytes).unwrap();
            (text.text, text.encoding, text.endings, text.lines)
        };
        use FileEncoding as E;
        use LineEndings as L;
        for (bytes, want) in [
            (&b""[..], ("", E::Utf8, L::Lf, 1)),
            (b"a\nb\n", ("a\nb\n", E::Utf8, L::Lf, 3)),
            (b"a\r\nb", ("a\nb", E::Utf8, L::Crlf, 2)),
            (b"a\rb\r", ("a\nb\n", E::Utf8, L::Cr, 3)),
            (b"a\r\n\nb\r\r\n", ("a\n\nb\n\n", E::Utf8, L::Mixed, 5)),
            (b"\xef\xbb\xbfa\n", ("a\n", E::Utf8Bom, L::Lf, 2)),
            (
                b"caf\xe9 \x80\x81\n",
                ("caf\u{e9} \u{20ac}\u{81}\n", E::Windows1252, L::Lf, 2),
            ),
        ] {
            let (text, encoding, endings, lines) = want;
            assert_eq!(found(bytes), (text.to_owned(), encoding, endings, lines));
        }
        for little in [true, false] {
            let (text, encoding, endings, lines) =
                found(&utf16("caf\u{e9}\r\n\u{1f600}\u{a0a}", little));
            assert_eq!(text, "caf\u{e9}\n\u{1f600}\u{a0a}");
            assert_eq!(encoding, if little { E::Utf16Le } else { E::Utf16Be });
            assert_eq!((endings, lines), (L::Crlf, 2));
        }
        assert!(read(b"\x89PNG\0\0").is_none());
        assert!(read(b"\xff\xfea").is_none(), "half a character");
    }

    #[test]
    fn every_line_left_alone_keeps_its_bytes() {
        // A mix no editor would write, with a byte that isn't UTF-8.
        let old = b"one\r\ntwo\nth\xe9ree\rfour\r\n\r\nlast";
        let new = edited(old, &[edit(1, 2, &["TWO", "and"])]).unwrap();
        assert_eq!(new, b"one\r\nTWO\nand\nth\xe9ree\rfour\r\n\r\nlast");
        let new = edited(old, &[edit(0, 0, &["top"]), edit(5, 6, &["end", ""])]).unwrap();
        assert_eq!(new, b"top\r\none\r\ntwo\nth\xe9ree\rfour\r\n\r\nend\r\n");
        assert_eq!(edited(old, &[]).unwrap(), old);
    }

    #[test]
    fn a_last_line_ending_comes_and_goes_as_asked() {
        assert_eq!(edited(b"a", &[edit(1, 1, &[""])]).unwrap(), b"a\n");
        assert_eq!(
            edited(b"a\r\nb\r\n", &[edit(2, 3, &[])]).unwrap(),
            b"a\r\nb"
        );
        assert_eq!(edited(b"", &[edit(0, 1, &["x", ""])]).unwrap(), b"x\n");
        assert_eq!(edited(b"a\nb", &[edit(0, 2, &[""])]).unwrap(), b"");
    }

    #[test]
    fn an_edit_makes_the_text_the_editor_shows() {
        // What the editor holds after an edit, line by line, is what a read
        // of the file gives.
        let files: Vec<Vec<u8>> = vec![
            b"a\nb\nc\n".to_vec(),
            b"a\r\nb\r\nc".to_vec(),
            b"\xef\xbb\xbfa\rb\nc\r\n".to_vec(),
            b"a\nb\r\nc\n\xe9".to_vec(),
            utf16("a\r\nb\nc", true),
            utf16("\nb\rc\n", false),
        ];
        let edits = [
            vec![edit(0, 1, &["x"])],
            vec![edit(1, 1, &["x", "y"])],
            vec![edit(0, 0, &["x"]), edit(1, 3, &["y"])],
            vec![edit(2, 3, &["x", "", ""])],
            vec![edit(1, 2, &[])],
        ];
        for file in &files {
            for edits in &edits {
                let before = read(file).unwrap();
                let mut lines: Vec<&str> = before.text.split('\n').collect();
                for edit in edits.iter().rev() {
                    let (from, to) = (edit.from as usize, edit.to as usize);
                    lines.splice(from..to, edit.lines.iter().map(String::as_str));
                }
                let after = read(&edited(file, edits).unwrap()).unwrap();
                assert_eq!(after.text, lines.join("\n"), "{file:?} {edits:?}");
                assert_eq!(after.encoding, before.encoding);
            }
        }
    }

    #[test]
    fn no_edit_joins_the_lines_around_it() {
        // A lone CR and a lone LF make one ending once nothing is between.
        let new = edited(b"x\ry\n\nz", &[edit(1, 2, &[])]).unwrap();
        assert_eq!(read(&new).unwrap().text, "x\n\nz");
        // Every way to put a few endings and edits together.
        let endings = ["\n", "\r", "\r\n"];
        for mix in 0..81 {
            let ending = |n: u32| endings[mix / 3usize.pow(n) % 3];
            for blank in 0..16 {
                let mut old = String::new();
                for n in 0..4u32 {
                    old += if blank >> n & 1 == 1 { "" } else { "a" };
                    old += ending(n);
                }
                let before = read(old.as_bytes()).unwrap();
                let was: Vec<&str> = before.text.split('\n').collect();
                for from in 0..was.len() {
                    for to in from..=was.len() {
                        for with in [&[][..], &[""], &["b"], &["", ""]] {
                            let mut want = was.clone();
                            want.splice(from..to, with.iter().copied());
                            let (at, end) = (u32::try_from(from), u32::try_from(to));
                            let edits = [edit(at.unwrap(), end.unwrap(), with)];
                            let new = edited(old.as_bytes(), &edits).unwrap();
                            assert_eq!(
                                read(&new).unwrap().text,
                                want.join("\n"),
                                "{old:?} {edits:?}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn what_doesnt_fit_is_refused() {
        let why = |bytes: &[u8], edits: &[LineEdit]| edited(bytes, edits).unwrap_err().why;
        for edits in [
            vec![edit(3, 3, &["x"])],
            vec![edit(0, 3, &[])],
            vec![edit(1, 0, &[])],
            vec![edit(1, 2, &[]), edit(0, 1, &[])],
            vec![edit(0, 0, &["a\nb"])],
            vec![edit(0, 0, &["a\0"])],
        ] {
            assert_eq!(why(b"a\nb", &edits), FilesWhy::Invalid, "{edits:?}");
        }
        assert_eq!(
            why(b"\xe9", &[edit(0, 0, &["\u{4e2d}"])]),
            FilesWhy::Encoding
        );
        assert_eq!(why(b"\xe9", &[edit(0, 0, &["\u{80}"])]), FilesWhy::Encoding);
        assert_eq!(
            edited(b"\xe9", &[edit(0, 1, &["\u{20ac}\u{81}"])]).unwrap(),
            b"\x80\x81"
        );
        assert_eq!(why(b"\0", &[]), FilesWhy::Binary);
        let long = "x".repeat(MAX_EDITED_FILE);
        assert_eq!(why(b"a\nb", &[edit(0, 0, &[&long])]), FilesWhy::TooLarge);
    }
}
