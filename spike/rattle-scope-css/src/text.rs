//! Byte helpers shared by every pass: JS `\s` and line terminators as UTF-8 sequences, ASCII
//! case-insensitive literals, literal search, and `Edit`, the one growing output of a pass.
//! Inputs are valid UTF-8, so a byte below 0x80 is always a whole character.

pub const HOST: &[u8] = b"-shadowcsshost";
pub const CONTEXT: &[u8] = b"-shadowcsscontext";
pub const SLOTTED: &[u8] = b"-shadowcssslotted";
pub const HOST_NO_COMBINATOR: &[u8] = b"-shadowcsshost-no-combinator";

/// A byte range of some text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub start: usize,
    pub end: usize,
}

/// Length of the JS `\s` character at `i` (what `trim` strips), or 0. The set is
/// `\t \n \v \f \r space U+00A0 U+1680 U+2000-200A U+2028 U+2029 U+202F U+205F U+3000 U+FEFF`.
pub fn ws_len(s: &[u8], i: usize) -> usize {
    if i >= s.len() {
        return 0;
    }
    let b = s[i];
    if b == b' ' || (b >= 0x09 && b <= 0x0D) {
        return 1;
    }
    if b < 0xC2 {
        return 0;
    }
    if b == 0xC2 {
        if i + 1 < s.len() && s[i + 1] == 0xA0 {
            return 2;
        }
        return 0;
    }
    if i + 2 >= s.len() {
        return 0;
    }
    let b1 = s[i + 1];
    let b2 = s[i + 2];
    if b == 0xE2 {
        if b1 == 0x80 && (b2 <= 0x8A || b2 == 0xA8 || b2 == 0xA9 || b2 == 0xAF) {
            return 3;
        }
        if b1 == 0x81 && b2 == 0x9F {
            return 3;
        }
        return 0;
    }
    if (b == 0xE1 && b1 == 0x9A && b2 == 0x80)
        || (b == 0xE3 && b1 == 0x80 && b2 == 0x80)
        || (b == 0xEF && b1 == 0xBB && b2 == 0xBF)
    {
        return 3;
    }
    0
}

/// Length of the JS `\s` character that ends at `end`, or 0.
pub fn ws_len_before(s: &[u8], end: usize) -> usize {
    if end == 0 {
        return 0;
    }
    let b = s[end - 1];
    if b < 0x80 {
        if b == b' ' || (b >= 0x09 && b <= 0x0D) {
            return 1;
        }
        return 0;
    }
    if end >= 2 && s[end - 2] == 0xC2 && b == 0xA0 {
        return 2;
    }
    if end >= 3 && ws_len(s, end - 3) == 3 {
        return 3;
    }
    0
}

/// Length of the JS line terminator at `i` (`\n`, `\r`, U+2028, U+2029), or 0.
pub fn lt_len(s: &[u8], i: usize) -> usize {
    if i >= s.len() {
        return 0;
    }
    let b = s[i];
    if b == b'\n' || b == b'\r' {
        return 1;
    }
    if b == 0xE2 && i + 2 < s.len() && s[i + 1] == 0x80 && (s[i + 2] == 0xA8 || s[i + 2] == 0xA9)
    {
        return 3;
    }
    0
}

/// Does a line terminator end at `end`?
pub fn lt_before(s: &[u8], end: usize) -> bool {
    if end == 0 {
        return false;
    }
    let b = s[end - 1];
    if b == b'\n' || b == b'\r' {
        return true;
    }
    end >= 3 && lt_len(s, end - 3) == 3
}

/// Length of the character starting at `i` (from its lead byte).
pub fn char_len(s: &[u8], i: usize) -> usize {
    let b = s[i];
    if b < 0x80 {
        1
    } else if b < 0xE0 {
        2
    } else if b < 0xF0 {
        3
    } else {
        4
    }
}

/// Length of the character that ends at `end` (> 0).
pub fn prev_char_len(s: &[u8], end: usize) -> usize {
    let mut i = end - 1;
    while i > 0 && (s[i] & 0xC0) == 0x80 {
        i -= 1;
    }
    end - i
}

/// Index of the first byte that is not JS whitespace.
pub fn trim_start(s: &[u8]) -> usize {
    let mut i = 0;
    loop {
        let w = ws_len(s, i);
        if w == 0 {
            return i;
        }
        i += w;
    }
}

/// End of `s` without its trailing JS whitespace.
pub fn trim_end(s: &[u8]) -> usize {
    let mut end = s.len();
    loop {
        let w = ws_len_before(s, end);
        if w == 0 {
            return end;
        }
        end -= w;
    }
}

/// `String.prototype.trim`.
pub fn trim(s: &[u8]) -> &[u8] {
    let start = trim_start(s);
    if start == s.len() {
        return &s[start..];
    }
    &s[start..trim_end(s)]
}

/// JS `\w` (ASCII only).
pub fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Is there a `\w` character at `i`?
pub fn word_at(s: &[u8], i: usize) -> bool {
    i < s.len() && is_word(s[i])
}

pub fn starts_at(s: &[u8], i: usize, lit: &[u8]) -> bool {
    if i + lit.len() > s.len() {
        return false;
    }
    let mut k = 0;
    while k < lit.len() {
        if s[i + k] != lit[k] {
            return false;
        }
        k += 1;
    }
    true
}

/// `lit` (lower case) at `i`, ASCII case-insensitively: JS's `i` flag without `u`.
pub fn starts_at_ci(s: &[u8], i: usize, lit: &[u8]) -> bool {
    if i + lit.len() > s.len() {
        return false;
    }
    let mut k = 0;
    while k < lit.len() {
        if s[i + k].to_ascii_lowercase() != lit[k] {
            return false;
        }
        k += 1;
    }
    true
}

pub fn find_byte(s: &[u8], from: usize, b: u8) -> Option<usize> {
    let i = find_any3(s, from, b, b, b);
    if i < s.len() { Some(i) } else { None }
}

/// The first index at or after `from` holding `a`, `b` or `c`, else `s.len()` (or `from` if past the
/// end). With the `simd` feature on x86-64, 16 bytes at a time with SSE2, as the Rattle port's
/// `find_any3_simd` does; otherwise a byte at a time. Both give the same answer.
#[inline]
pub fn find_any3(s: &[u8], from: usize, a: u8, b: u8, c: u8) -> usize {
    let mut i = from;
    #[cfg(all(feature = "simd", target_arch = "x86_64"))]
    {
        use std::arch::x86_64::*;
        // SAFETY: SSE2 is part of the x86-64 baseline, and each load reads s[i..i + 16], in bounds.
        unsafe {
            let va = _mm_set1_epi8(a as i8);
            let vb = _mm_set1_epi8(b as i8);
            let vc = _mm_set1_epi8(c as i8);
            while i + 16 <= s.len() {
                let v = _mm_loadu_si128(s.as_ptr().add(i) as *const __m128i);
                let m = _mm_or_si128(
                    _mm_or_si128(_mm_cmpeq_epi8(v, va), _mm_cmpeq_epi8(v, vb)),
                    _mm_cmpeq_epi8(v, vc),
                );
                let bits = _mm_movemask_epi8(m) as u32;
                if bits != 0 {
                    return i + bits.trailing_zeros() as usize;
                }
                i += 16;
            }
        }
    }
    while i < s.len() {
        let x = s[i];
        if x == a || x == b || x == c {
            return i;
        }
        i += 1;
    }
    if i > s.len() { i } else { s.len() }
}

/// The last `a` or `b` byte before `end`.
pub fn rfind_byte2(s: &[u8], end: usize, a: u8, b: u8) -> Option<usize> {
    let mut i = end;
    while i > 0 {
        i -= 1;
        if s[i] == a || s[i] == b {
            return Some(i);
        }
    }
    None
}

/// The first occurrence of `lit` (non-empty) at or after `from`.
pub fn find(s: &[u8], from: usize, lit: &[u8]) -> Option<usize> {
    let first = lit[0];
    let mut i = from;
    while i + lit.len() <= s.len() {
        match find_byte(s, i, first) {
            None => return None,
            Some(p) => {
                if starts_at(s, p, lit) {
                    return Some(p);
                }
                i = p + 1;
            }
        }
    }
    None
}

/// The first case-insensitive occurrence of `lit`, whose first byte has no case (`-`).
pub fn find_ci(s: &[u8], from: usize, lit: &[u8]) -> Option<usize> {
    let first = lit[0];
    let mut i = from;
    while i + lit.len() <= s.len() {
        match find_byte(s, i, first) {
            None => return None,
            Some(p) => {
                if starts_at_ci(s, p, lit) {
                    return Some(p);
                }
                i = p + 1;
            }
        }
    }
    None
}

pub fn contains(s: &[u8], lit: &[u8]) -> bool {
    find(s, 0, lit).is_some()
}

pub fn contains_ci(s: &[u8], lit: &[u8]) -> bool {
    find_ci(s, 0, lit).is_some()
}

/// Appends `n` in decimal.
pub fn push_usize(out: &mut Vec<u8>, n: usize) {
    let mut digits = [0u8; 20];
    let mut len = 0;
    let mut v = n;
    loop {
        digits[len] = b'0' + (v % 10) as u8;
        len += 1;
        v /= 10;
        if v == 0 {
            break;
        }
    }
    while len > 0 {
        len -= 1;
        out.push(digits[len]);
    }
}

/// End of the run of ASCII digits starting at `i`.
pub fn digits_end(s: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < s.len() && s[j].is_ascii_digit() {
        j += 1;
    }
    j
}

/// JS `+digits` as an array index: `None` when it would not name an element.
pub fn parse_index(d: &[u8]) -> Option<usize> {
    let mut n: usize = 0;
    let mut k = 0;
    while k < d.len() {
        n = n.checked_mul(10)?.checked_add((d[k] - b'0') as usize)?;
        k += 1;
    }
    Some(n)
}

/// Appends `src` with every `lit` replaced by `with` (leftmost, non-overlapping).
pub fn push_replaced(out: &mut Vec<u8>, src: &[u8], lit: &[u8], with: &[u8]) {
    let mut copied = 0;
    while let Some(p) = find(src, copied, lit) {
        out.extend_from_slice(&src[copied..p]);
        out.extend_from_slice(with);
        copied = p + lit.len();
    }
    out.extend_from_slice(&src[copied..]);
}

/// Appends `src` with every case-insensitive `lit` replaced by `with`.
pub fn push_replaced_ci(out: &mut Vec<u8>, src: &[u8], lit: &[u8], with: &[u8]) {
    let mut copied = 0;
    while let Some(p) = find_ci(src, copied, lit) {
        out.extend_from_slice(&src[copied..p]);
        out.extend_from_slice(with);
        copied = p + lit.len();
    }
    out.extend_from_slice(&src[copied..]);
}

/// The output of one pass over `src`: untouched text is copied lazily, so a pass that changes
/// nothing allocates nothing and its caller keeps the input.
pub struct Edit {
    pub out: Vec<u8>,
    pub copied: usize,
    pub changed: bool,
}

impl Edit {
    pub fn new() -> Edit {
        Edit {
            out: Vec::new(),
            copied: 0,
            changed: false,
        }
    }

    /// Copies `src[copied..at]` and returns the output, for the caller to append a replacement.
    /// The caller then calls `skip_to` with the end of what it replaced.
    pub fn open(&mut self, src: &[u8], at: usize) -> &mut Vec<u8> {
        if !self.changed {
            self.changed = true;
            self.out.reserve(src.len() + src.len() / 8 + 16);
        }
        self.out.extend_from_slice(&src[self.copied..at]);
        self.copied = at;
        &mut self.out
    }

    pub fn skip_to(&mut self, to: usize) {
        self.copied = to;
    }

    /// `src[from..to]` becomes `with`.
    pub fn replace(&mut self, src: &[u8], from: usize, to: usize, with: &[u8]) {
        let out = self.open(src, from);
        out.extend_from_slice(with);
        self.copied = to;
    }

    pub fn finish(mut self, src: &[u8]) -> Option<Vec<u8>> {
        if !self.changed {
            return None;
        }
        self.out.extend_from_slice(&src[self.copied..]);
        Some(self.out)
    }
}
