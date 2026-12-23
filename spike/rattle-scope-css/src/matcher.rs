//! `makeScopeMatcher(scope).test(selector)`: is a selector already scoped? Stencil builds
//! `new RegExp("^(" + scope + ")" + "([>\\s~+[.,{:][\\s\\S]*)?$", "m")` (with `[` and `]`
//! escaped) on every call. The usual scope id has no regex syntax but `.`, and is matched as a
//! literal with `.` as a wildcard. Anything else goes through a small backtracking matcher for
//! the subset of JS regex a scope id can hold here: characters, `.`, `^`, `$`, and the
//! quantifiers `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}` (greedy or lazy, which a yes/no test cannot
//! tell apart). JS throws on a pattern with nothing to repeat; so does `test` here. Groups,
//! alternation and escapes (`(`, `)`, `|`, `\`) are refused as `ScopeCssError` (see notes).

use crate::ScopeCssError;
use crate::text::{char_len, lt_before, lt_len, starts_at, ws_len};

#[derive(Clone, Copy)]
enum Atom {
    /// A character: `pattern[start..end]`.
    Char(usize, usize),
    /// `.`: any character but a line terminator.
    Any,
    /// `^` with the `m` flag.
    LineStart,
    /// `$` with the `m` flag.
    LineEnd,
}

#[derive(Clone, Copy)]
struct Node {
    atom: Atom,
    min: usize,
    max: usize,
}

pub struct Matcher {
    pattern: Vec<u8>,
    literal: bool,
    nodes: Vec<Node>,
    /// Why the pattern cannot be used, raised at the first `test` (Stencil throws there).
    error: Option<&'static str>,
}

/// `{n}`, `{n,}` or `{n,m}` at `i`: (min, max, end). `max` is `usize::MAX` for no bound.
fn braced(p: &[u8], i: usize) -> Option<(usize, usize, usize)> {
    let mut j = i + 1;
    let d0 = j;
    let mut min: usize = 0;
    while j < p.len() && p[j].is_ascii_digit() {
        min = min.saturating_mul(10).saturating_add((p[j] - b'0') as usize);
        j += 1;
    }
    if j == d0 {
        return None;
    }
    let mut max = min;
    if j < p.len() && p[j] == b',' {
        j += 1;
        let d1 = j;
        let mut m: usize = 0;
        while j < p.len() && p[j].is_ascii_digit() {
            m = m.saturating_mul(10).saturating_add((p[j] - b'0') as usize);
            j += 1;
        }
        max = if j == d1 { usize::MAX } else { m };
    }
    if j < p.len() && p[j] == b'}' {
        return Some((min, max, j + 1));
    }
    None
}

/// A quantifier at `i`: (min, max, end), lazy `?` included.
fn quantifier(p: &[u8], i: usize) -> Option<(usize, usize, usize)> {
    if i >= p.len() {
        return None;
    }
    let (min, max, mut end) = match p[i] {
        b'*' => (0, usize::MAX, i + 1),
        b'+' => (1, usize::MAX, i + 1),
        b'?' => (0, 1, i + 1),
        b'{' => braced(p, i)?,
        _ => return None,
    };
    if end < p.len() && p[end] == b'?' {
        end += 1;
    }
    Some((min, max, end))
}

fn parse(p: &[u8], nodes: &mut Vec<Node>) -> Option<&'static str> {
    let mut i = 0;
    while i < p.len() {
        let b = p[i];
        if b == b'(' || b == b')' || b == b'|' || b == b'\\' {
            return Some("scope id uses regex groups, alternation or escapes");
        }
        if quantifier(p, i).is_some() {
            return Some("invalid scope id regex: nothing to repeat");
        }
        let atom;
        let mut quantifiable = true;
        if b == b'^' {
            atom = Atom::LineStart;
            quantifiable = false;
            i += 1;
        } else if b == b'$' {
            atom = Atom::LineEnd;
            quantifiable = false;
            i += 1;
        } else if b == b'.' {
            atom = Atom::Any;
            i += 1;
        } else {
            let n = char_len(p, i);
            atom = Atom::Char(i, i + n);
            i += n;
        }
        let mut node = Node {
            atom,
            min: 1,
            max: 1,
        };
        if let Some((min, max, end)) = quantifier(p, i) {
            if !quantifiable {
                return Some("invalid scope id regex: nothing to repeat");
            }
            if max < min {
                return Some("invalid scope id regex: numbers out of order");
            }
            node.min = min;
            node.max = max;
            i = end;
            if quantifier(p, i).is_some() {
                return Some("invalid scope id regex: nothing to repeat");
            }
        }
        nodes.push(node);
    }
    None
}

/// After the scope: `([>\s~+[.,{:][\s\S]*)?$` with `m` holds when the scope ends the text or a
/// line, or the next character is in the class (`[\s\S]*` then reaches the end).
fn suffix_ok(s: &[u8], pos: usize) -> bool {
    if pos >= s.len() || lt_len(s, pos) > 0 || ws_len(s, pos) > 0 {
        return true;
    }
    let b = s[pos];
    b == b'>' || b == b'~' || b == b'+' || b == b'[' || b == b'.' || b == b',' || b == b'{' || b == b':'
}

impl Matcher {
    pub fn new(scope: &[u8]) -> Matcher {
        let mut literal = true;
        let mut i = 0;
        while i < scope.len() {
            let b = scope[i];
            if b == b'*'
                || b == b'+'
                || b == b'?'
                || b == b'^'
                || b == b'$'
                || b == b'{'
                || b == b'}'
                || b == b'('
                || b == b')'
                || b == b'|'
                || b == b'\\'
            {
                literal = false;
            }
            i += 1;
        }
        let mut nodes = Vec::new();
        let mut error = None;
        if !literal {
            error = parse(scope, &mut nodes);
        }
        Matcher {
            pattern: scope.to_vec(),
            literal,
            nodes,
            error,
        }
    }

    /// The literal scope (with `.` any non-terminator character) at `pos`: where it ends.
    fn literal_at(&self, s: &[u8], pos: usize) -> Option<usize> {
        let p = &self.pattern;
        let mut i = 0;
        let mut j = pos;
        while i < p.len() {
            if j >= s.len() {
                return None;
            }
            if p[i] == b'.' {
                if lt_len(s, j) > 0 {
                    return None;
                }
                j += char_len(s, j);
            } else {
                if s[j] != p[i] {
                    return None;
                }
                j += 1;
            }
            i += 1;
        }
        Some(j)
    }

    /// One match of `atom` at `pos`: where it ends.
    fn atom_at(&self, atom: Atom, s: &[u8], pos: usize) -> Option<usize> {
        match atom {
            Atom::Char(a, b) => {
                if starts_at(s, pos, &self.pattern[a..b]) {
                    Some(pos + (b - a))
                } else {
                    None
                }
            }
            Atom::Any => {
                if pos < s.len() && lt_len(s, pos) == 0 {
                    Some(pos + char_len(s, pos))
                } else {
                    None
                }
            }
            Atom::LineStart | Atom::LineEnd => None,
        }
    }

    fn match_from(&self, k: usize, s: &[u8], pos: usize) -> bool {
        if k == self.nodes.len() {
            return suffix_ok(s, pos);
        }
        let node = self.nodes[k];
        match node.atom {
            Atom::LineStart => {
                if pos == 0 || lt_before(s, pos) {
                    return self.match_from(k + 1, s, pos);
                }
                return false;
            }
            Atom::LineEnd => {
                if pos >= s.len() || lt_len(s, pos) > 0 {
                    return self.match_from(k + 1, s, pos);
                }
                return false;
            }
            _ => {}
        }
        // Every end reachable with min..=max repetitions, tried longest first.
        let mut ends: Vec<usize> = Vec::new();
        ends.push(pos);
        let mut cur = pos;
        let mut n = 0;
        while n < node.max {
            match self.atom_at(node.atom, s, cur) {
                Some(next) => {
                    cur = next;
                    n += 1;
                    ends.push(cur);
                }
                None => break,
            }
        }
        let mut r = ends.len();
        while r > node.min {
            r -= 1;
            if self.match_from(k + 1, s, ends[r]) {
                return true;
            }
        }
        false
    }

    /// The scope at `pos`, then the suffix.
    fn matches_at(&self, s: &[u8], pos: usize) -> bool {
        if self.literal {
            match self.literal_at(s, pos) {
                Some(end) => suffix_ok(s, end),
                None => false,
            }
        } else {
            self.match_from(0, s, pos)
        }
    }

    /// `^` with `m`: the scope must start the text or a line.
    pub fn test(&self, s: &[u8]) -> Result<bool, ScopeCssError> {
        if let Some(reason) = self.error {
            return Err(ScopeCssError { reason });
        }
        if self.matches_at(s, 0) {
            return Ok(true);
        }
        let mut i = 0;
        while i < s.len() {
            let w = lt_len(s, i);
            if w > 0 {
                i += w;
                if self.matches_at(s, i) {
                    return Ok(true);
                }
            } else {
                i += 1;
            }
        }
        Ok(false)
    }
}
