use serde_json::Value;
use std::{collections::HashSet, str};

const MAX_DEPTH: usize = 32;
pub const MAX_NUMBER: u64 = 9_007_199_254_740_991;
const MAX_DIGITS: &[u8] = b"9007199254740991";

pub fn parse(bytes: &[u8]) -> Option<Value> {
    // Validate encoding before inspecting tokens. An object must start with `{`, so this also
    // rules out a byte order mark, which is not among JSON's four whitespace bytes.
    str::from_utf8(bytes).ok()?;
    let mut scanner = Scanner { remaining: bytes };
    scanner.whitespace();
    scanner.object(1)?;
    scanner.whitespace();
    if !scanner.remaining.is_empty() {
        return None;
    }
    // serde_json checks escaped values, including surrogate pairs, while constructing the value.
    // The scan has already checked decoded keys, number spellings and nesting.
    serde_json::from_slice(bytes).ok()
}

struct Scanner<'a> {
    remaining: &'a [u8],
}

impl<'a> Scanner<'a> {
    fn whitespace(&mut self) {
        let end = self
            .remaining
            .iter()
            .take_while(|&&b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
            .count();
        self.remaining = &self.remaining[end..];
    }

    fn token(&mut self, token: &[u8]) -> Option<()> {
        self.remaining = self.remaining.strip_prefix(token)?;
        Some(())
    }

    fn value(&mut self, depth: usize) -> Option<()> {
        match self.remaining.first()? {
            b'{' => self.object(depth + 1),
            b'[' => self.array(depth + 1),
            b'"' => self.string().map(|_| ()),
            b'0'..=b'9' => self.number(),
            b't' => self.token(b"true"),
            b'f' => self.token(b"false"),
            b'n' => self.token(b"null"),
            _ => None,
        }
    }

    fn object(&mut self, depth: usize) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.token(b"{")?;
        self.whitespace();
        if self.token(b"}").is_some() {
            return Some(());
        }
        let mut keys = HashSet::new();
        loop {
            let key = serde_json::from_slice::<String>(self.string()?).ok()?;
            if !keys.insert(key) {
                return None;
            }
            self.whitespace();
            self.token(b":")?;
            self.whitespace();
            self.value(depth)?;
            self.whitespace();
            if self.token(b"}").is_some() {
                return Some(());
            }
            self.token(b",")?;
            self.whitespace();
        }
    }

    fn array(&mut self, depth: usize) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.token(b"[")?;
        self.whitespace();
        if self.token(b"]").is_some() {
            return Some(());
        }
        loop {
            self.value(depth)?;
            self.whitespace();
            if self.token(b"]").is_some() {
                return Some(());
            }
            self.token(b",")?;
            self.whitespace();
        }
    }

    fn number(&mut self) -> Option<()> {
        let end = self
            .remaining
            .iter()
            .take(MAX_DIGITS.len() + 1)
            .take_while(|b| b.is_ascii_digit())
            .count();
        let (digits, rest) = self.remaining.split_at(end);
        if end > MAX_DIGITS.len()
            || (end == MAX_DIGITS.len() && digits > MAX_DIGITS)
            || (end > 1 && digits[0] == b'0')
        {
            return None;
        }
        self.remaining = rest;
        // A fraction or exponent leaves a byte that the enclosing object or array refuses.
        Some(())
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        let start = self.remaining;
        self.token(b"\"")?;
        let mut escaped = false;
        for (i, &byte) in self.remaining.iter().enumerate() {
            match (escaped, byte) {
                (true, _) => escaped = false,
                (false, b'\\') => escaped = true,
                (false, b'"') => {
                    let end = i + 2;
                    self.remaining = &start[end..];
                    return Some(&start[..end]);
                }
                _ => {}
            }
        }
        None
    }
}
