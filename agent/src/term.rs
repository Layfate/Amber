//! Terminal plumbing for the agent: raw mode, a stdin reader thread, key parsing and
//! a small line editor with history and bracketed paste.
//!
//! The terminal stays in raw mode the whole time, so Ctrl+C arrives as a byte
//! (not a signal) both while editing and while a reply is streaming.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;
use unicode_width::UnicodeWidthChar;

pub mod c {
    pub const RESET: &str = "\x1b[0m";
    pub const BOLD: &str = "\x1b[1m";
    pub const ITALIC: &str = "\x1b[3m";
    pub const RED: &str = "\x1b[38;5;203m";
    pub const GREEN: &str = "\x1b[38;5;114m";
    pub const YELLOW: &str = "\x1b[38;5;221m";
    pub const BLUE: &str = "\x1b[38;5;75m";
    pub const AMBER: &str = "\x1b[38;5;214m";
    pub const CYAN: &str = "\x1b[38;5;80m";
    pub const GRAY: &str = "\x1b[38;5;244m";
}

/// Newlines inside a pasted message are shown as this marker while editing.
const PASTE_NL: char = '↵';

pub fn out(s: &str) {
    let mut o = std::io::stdout().lock();
    let _ = o.write_all(s.as_bytes());
    let _ = o.flush();
}

pub fn line(s: &str) {
    out(&format!("{s}\r\n"));
}

/// Raw mode turns off the terminal's own newline translation, so print \r\n.
pub fn nl(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\n', "\r\n")
}

fn term_cols() -> usize {
    crossterm::terminal::size().map(|(c, _)| c as usize).unwrap_or(80).max(10)
}

/* ---------------------------------------------------------------- raw mode */

pub struct RawGuard {
    #[cfg(windows)]
    saved: Option<(u32, u32)>,
}

impl Drop for RawGuard {
    fn drop(&mut self) {
        out("\x1b[?2004l");
        #[cfg(windows)]
        if let Some((inp, outp)) = self.saved {
            win::restore(inp, outp);
        }
        #[cfg(unix)]
        let _ = crossterm::terminal::disable_raw_mode();
    }
}

pub fn enter_raw() -> RawGuard {
    #[cfg(windows)]
    let guard = RawGuard { saved: win::enter_raw() };
    #[cfg(unix)]
    let guard = {
        let _ = crossterm::terminal::enable_raw_mode();
        RawGuard {}
    };
    out("\x1b[?2004h"); // bracketed paste: the terminal wraps pastes in ESC[200~ … ESC[201~
    guard
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::System::Console::*;

    /// Raw input with VT sequences (arrow keys, bracketed paste arrive as escape codes),
    /// VT output, UTF-8 both ways.
    pub fn enter_raw() -> Option<(u32, u32)> {
        unsafe {
            let hin = GetStdHandle(STD_INPUT_HANDLE);
            let hout = GetStdHandle(STD_OUTPUT_HANDLE);
            let (mut im, mut om) = (0u32, 0u32);
            if GetConsoleMode(hin, &mut im) == 0 {
                return None;
            }
            GetConsoleMode(hout, &mut om);
            let raw_in = (im & !(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT | ENABLE_PROCESSED_INPUT)) | ENABLE_VIRTUAL_TERMINAL_INPUT;
            SetConsoleMode(hin, raw_in);
            SetConsoleMode(hout, om | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
            SetConsoleCP(65001);
            SetConsoleOutputCP(65001);
            Some((im, om))
        }
    }

    pub fn restore(im: u32, om: u32) {
        unsafe {
            SetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), im);
            SetConsoleMode(GetStdHandle(STD_OUTPUT_HANDLE), om);
        }
    }
}

/* -------------------------------------------------------------------- keys */

#[derive(Debug, PartialEq)]
enum Key {
    Char(char),
    Enter,
    Backspace,
    Delete,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    CtrlC,
    CtrlD,
    CtrlK,
    CtrlU,
    CtrlW,
    CtrlL,
    PasteStart,
    PasteEnd,
    Ignore,
}

pub enum LineResult {
    Line(String),
    Interrupted,
    Eof,
}

pub struct Input {
    rx: Receiver<Vec<u8>>,
    pending: VecDeque<u8>,
    history: Vec<String>,
    closed: bool,
}

impl Input {
    pub fn spawn() -> Input {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut stdin = std::io::stdin();
            let mut buf = [0u8; 4096];
            while let Ok(n) = stdin.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        Input { rx, pending: VecDeque::new(), history: Vec::new(), closed: false }
    }

    /// Make sure at least `n` bytes are pending, waiting up to `wait` for each chunk.
    fn want(&mut self, n: usize, wait: Option<Duration>) -> bool {
        while self.pending.len() < n {
            let chunk = match wait {
                None => self.rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some(d) => self.rx.recv_timeout(d),
            };
            match chunk {
                Ok(c) => self.pending.extend(c),
                Err(RecvTimeoutError::Disconnected) => {
                    self.closed = true;
                    return false;
                }
                Err(RecvTimeoutError::Timeout) => return false,
            }
        }
        true
    }

    /// While a reply streams or a command runs: was Ctrl+C pressed? Other typing is dropped.
    pub fn ctrl_c_pressed(&mut self) -> bool {
        while let Ok(c) = self.rx.try_recv() {
            self.pending.extend(c);
        }
        let hit = self.pending.contains(&0x03);
        self.pending.clear();
        hit
    }

    fn next_key(&mut self) -> Option<Key> {
        if !self.want(1, None) {
            return None;
        }
        let b = self.pending.pop_front().unwrap();
        let short = Some(Duration::from_millis(30));
        Some(match b {
            0x1b => {
                if !self.want(1, short) {
                    return Some(Key::Ignore);
                }
                match self.pending.pop_front().unwrap() {
                    b'[' => self.csi(),
                    b'O' => {
                        if !self.want(1, short) {
                            return Some(Key::Ignore);
                        }
                        match self.pending.pop_front().unwrap() {
                            b'A' => Key::Up,
                            b'B' => Key::Down,
                            b'C' => Key::Right,
                            b'D' => Key::Left,
                            b'H' => Key::Home,
                            b'F' => Key::End,
                            _ => Key::Ignore,
                        }
                    }
                    _ => Key::Ignore, // Alt+key
                }
            }
            b'\r' => {
                if self.pending.front() == Some(&b'\n') {
                    self.pending.pop_front();
                }
                Key::Enter
            }
            b'\n' => Key::Enter,
            0x7f | 0x08 => Key::Backspace,
            0x01 => Key::Home,
            0x02 => Key::Left,
            0x03 => Key::CtrlC,
            0x04 => Key::CtrlD,
            0x05 => Key::End,
            0x06 => Key::Right,
            0x09 => Key::Char('\t'),
            0x0b => Key::CtrlK,
            0x0c => Key::CtrlL,
            0x0e => Key::Down,
            0x10 => Key::Up,
            0x15 => Key::CtrlU,
            0x17 => Key::CtrlW,
            b if b < 0x20 => Key::Ignore,
            b => {
                let len = match b {
                    0xc0..=0xdf => 2,
                    0xe0..=0xef => 3,
                    0xf0..=0xf7 => 4,
                    _ => 1,
                };
                let mut bytes = vec![b];
                if len > 1 && self.want(len - 1, Some(Duration::from_millis(100))) {
                    bytes.extend(self.pending.drain(..len - 1));
                }
                String::from_utf8_lossy(&bytes).chars().next().map(Key::Char).unwrap_or(Key::Ignore)
            }
        })
    }

    fn csi(&mut self) -> Key {
        let mut params = String::new();
        loop {
            if !self.want(1, Some(Duration::from_millis(30))) {
                return Key::Ignore;
            }
            let b = self.pending.pop_front().unwrap();
            if (0x40..=0x7e).contains(&b) {
                return match b {
                    b'A' => Key::Up,
                    b'B' => Key::Down,
                    b'C' => Key::Right,
                    b'D' => Key::Left,
                    b'H' => Key::Home,
                    b'F' => Key::End,
                    b'~' => match params.split(';').next().unwrap_or("") {
                        "1" | "7" => Key::Home,
                        "4" | "8" => Key::End,
                        "3" => Key::Delete,
                        "200" => Key::PasteStart,
                        "201" => Key::PasteEnd,
                        _ => Key::Ignore,
                    },
                    _ => Key::Ignore,
                };
            }
            params.push(b as char);
        }
    }

    /// Is more input arriving right behind this Enter? Then it's part of a paste
    /// from a terminal that doesn't bracket pastes, not the user pressing Enter.
    fn more_follows(&mut self) -> bool {
        !self.pending.is_empty() || self.want(1, Some(Duration::from_millis(15)))
    }

    /// Read one line. `with_history` adds it to (and lets Up/Down browse) the history.
    pub fn read_line(&mut self, prompt: &str, with_history: bool) -> LineResult {
        let mut ed = Editor { buf: Vec::new(), pos: 0, cur_row: 0, prompt, prompt_width: visible_width(prompt) };
        let mut hist_idx = self.history.len();
        let mut draft: Vec<char> = Vec::new();
        let mut in_paste = false;
        ed.render();
        loop {
            let Some(key) = self.next_key() else {
                ed.finish();
                return LineResult::Eof;
            };
            match key {
                Key::PasteStart => in_paste = true,
                Key::PasteEnd => in_paste = false,
                Key::Enter if in_paste || self.more_follows() => ed.insert('\n'),
                Key::Enter => {
                    ed.finish();
                    let text: String = ed.buf.iter().collect();
                    if with_history && !text.trim().is_empty() && self.history.last() != Some(&text) {
                        self.history.push(text.clone());
                        if self.history.len() > 200 {
                            self.history.remove(0);
                        }
                    }
                    return LineResult::Line(text);
                }
                Key::Char(ch) => ed.insert(ch),
                Key::Backspace if ed.pos > 0 => {
                    ed.pos -= 1;
                    ed.buf.remove(ed.pos);
                }
                Key::Delete if ed.pos < ed.buf.len() => {
                    ed.buf.remove(ed.pos);
                }
                Key::Left if ed.pos > 0 => ed.pos -= 1,
                Key::Right if ed.pos < ed.buf.len() => ed.pos += 1,
                Key::Home => ed.pos = 0,
                Key::End => ed.pos = ed.buf.len(),
                Key::CtrlK => ed.buf.truncate(ed.pos),
                Key::CtrlU => {
                    ed.buf.drain(..ed.pos);
                    ed.pos = 0;
                }
                Key::CtrlW => {
                    let mut start = ed.pos;
                    while start > 0 && ed.buf[start - 1].is_whitespace() {
                        start -= 1;
                    }
                    while start > 0 && !ed.buf[start - 1].is_whitespace() {
                        start -= 1;
                    }
                    ed.buf.drain(start..ed.pos);
                    ed.pos = start;
                }
                Key::CtrlL => {
                    out("\x1b[2J\x1b[H");
                    ed.cur_row = 0;
                }
                Key::Up if with_history && hist_idx > 0 => {
                    if hist_idx == self.history.len() {
                        draft = ed.buf.clone();
                    }
                    hist_idx -= 1;
                    ed.buf = self.history[hist_idx].chars().collect();
                    ed.pos = ed.buf.len();
                }
                Key::Down if with_history && hist_idx < self.history.len() => {
                    hist_idx += 1;
                    ed.buf = if hist_idx == self.history.len() { draft.clone() } else { self.history[hist_idx].chars().collect() };
                    ed.pos = ed.buf.len();
                }
                Key::CtrlC => {
                    ed.pos = ed.buf.len();
                    ed.render();
                    out(&format!("{}^C{}", c::GRAY, c::RESET));
                    ed.finish();
                    return LineResult::Interrupted;
                }
                Key::CtrlD if ed.buf.is_empty() => {
                    ed.finish();
                    return LineResult::Eof;
                }
                _ => continue,
            }
            ed.render();
        }
    }
}

/* ------------------------------------------------------------------ editor */

struct Editor<'a> {
    buf: Vec<char>,
    pos: usize,
    /// Row of the terminal cursor, counted from the prompt's first row.
    cur_row: usize,
    prompt: &'a str,
    prompt_width: usize,
}

fn shown(ch: char) -> char {
    match ch {
        '\n' => PASTE_NL,
        '\t' => ' ',
        c => c,
    }
}

/// Columns a string takes on screen, ignoring colour codes.
fn visible_width(s: &str) -> usize {
    let mut w = 0;
    let mut in_esc = false;
    for ch in s.chars() {
        if in_esc {
            in_esc = !ch.is_ascii_alphabetic();
        } else if ch == '\x1b' {
            in_esc = true;
        } else {
            w += ch.width().unwrap_or(0);
        }
    }
    w
}

fn width(chars: &[char]) -> usize {
    chars.iter().map(|&ch| shown(ch).width().unwrap_or(0)).sum()
}

impl Editor<'_> {
    fn insert(&mut self, ch: char) {
        self.buf.insert(self.pos, ch);
        self.pos += 1;
    }

    /// Redraw the prompt and text (which may wrap over several rows) and place the cursor.
    fn render(&mut self) {
        let cols = term_cols();
        let mut s = String::new();
        if self.cur_row > 0 {
            s += &format!("\x1b[{}A", self.cur_row);
        }
        s += "\r\x1b[J";
        s += self.prompt;
        for &ch in &self.buf {
            if ch == '\n' {
                s += &format!("{}{PASTE_NL}{}", c::GRAY, c::RESET);
            } else {
                s.push(shown(ch));
            }
        }
        let total = self.prompt_width + width(&self.buf);
        let at = self.prompt_width + width(&self.buf[..self.pos]);
        let (end_row, end_col) = (total / cols, total % cols);
        if end_col == 0 {
            s += "\r\n"; // the line exactly filled the last row: step past the pending wrap
        }
        let (row, col) = (at / cols, at % cols);
        if end_row > row {
            s += &format!("\x1b[{}A", end_row - row);
        }
        s += "\r";
        if col > 0 {
            s += &format!("\x1b[{col}C");
        }
        self.cur_row = row;
        out(&s);
    }

    /// Leave the cursor below the text, ready for output.
    fn finish(&mut self) {
        self.pos = self.buf.len();
        self.render();
        // render() already stepped to a new row if the text exactly filled the last one.
        if !(self.prompt_width + width(&self.buf)).is_multiple_of(term_cols()) {
            out("\r\n");
        }
        self.cur_row = 0;
    }
}
