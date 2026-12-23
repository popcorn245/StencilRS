//! Stencil's `processRules` without building `escapeBlocks`'s escaped string or its `blocks`.
//!
//! `escapeBlocks` replaces every top-level `{...}` body with `%BLOCK%` and keeps the bodies in
//! order; the rule regex then runs over the escaped string and the callback gets body
//! `nextBlockIndex++`. Here one scan records each top-level body as a span of the input, and the
//! rule matcher reads the input as if each body were `%BLOCK%`: a body is a slice, never a copy.
//! Text that no rule matches keeps its bodies escaped in the output, as in Stencil.
//!
//! Quirks kept: a `{` that opens no body (after an unbalanced `}`) followed by a literal
//! `%BLOCK%` reads as `{%BLOCK%` and takes the next body index, so later bodies shift, and a
//! rule past the last body gets `undefined`.

use crate::text::{Range, prev_char_len, starts_at, trim_end, trim_start, ws_len};

pub const BLOCK: &[u8] = b"%BLOCK%";

/// A top-level body: `open` is its `{`, `close` its matching `}` (or the end of the text).
#[derive(Clone, Copy)]
struct Span {
    open: usize,
    close: usize,
}

/// One match of `/(\s*)([^;{}]+?)(\s*)((?:\{%BLOCK%\}?\s*;?)|(?:\s*;))/g` on the escaped text.
pub struct Rule {
    /// Where the match starts (group 1).
    pub start: usize,
    /// Group 2, the selector.
    pub sel_start: usize,
    pub sel_end: usize,
    /// The `;` or `{` that ends group 3.
    pub t: usize,
    /// Where the match ends.
    pub end: usize,
    /// `{%BLOCK%...` rather than `;`.
    pub block: bool,
    /// The body (`blocks[nextBlockIndex]`); `None` is JS's `undefined`.
    pub content: Option<Range>,
    /// Start of what follows `{%BLOCK%` in the match (`}`, whitespace, `;`).
    pub suffix: usize,
}

pub struct Walker<'a> {
    text: &'a [u8],
    spans: Vec<Span>,
    next_block: usize,
    /// First span whose opener the matcher may still meet.
    cursor: usize,
    /// First span that `copy_gap` may still meet.
    gap_cursor: usize,
    /// End of the last match: the caller sets it after writing a rule.
    pub last: usize,
}

/// `escapeBlocks`' bracket counting: which `{` open a body and where each body ends.
fn block_spans(text: &[u8]) -> Vec<Span> {
    let mut spans = Vec::new();
    let mut depth: isize = 0;
    let mut open = 0;
    let mut i = 0;
    while i < text.len() {
        i = crate::text::find_any3(text, i, b'{', b'}', b'}');
        if i >= text.len() {
            break;
        }
        let b = text[i];
        if b == b'{' {
            if depth == 0 {
                open = i;
            }
            depth += 1;
        } else if b == b'}' {
            depth -= 1;
            if depth == 0 {
                spans.push(Span { open, close: i });
            }
        }
        i += 1;
    }
    if depth > 0 {
        spans.push(Span {
            open,
            close: text.len(),
        });
    }
    spans
}

/// The first `;`, `{` or `}` at or after `from`.
fn find_rule_end(s: &[u8], from: usize) -> Option<usize> {
    let i = crate::text::find_any3(s, from, b';', b'{', b'}');
    if i < s.len() { Some(i) } else { None }
}

impl<'a> Walker<'a> {
    pub fn new(text: &'a [u8]) -> Walker<'a> {
        Walker {
            text,
            spans: block_spans(text),
            next_block: 0,
            cursor: 0,
            gap_cursor: 0,
            last: 0,
        }
    }

    /// The close of the body opened by the `{` at `open`, if that `{` opens one. Positions
    /// asked for never go down, so the cursor only moves forward.
    fn body_opened_at(&mut self, open: usize) -> Option<usize> {
        while self.cursor < self.spans.len() && self.spans[self.cursor].open < open {
            self.cursor += 1;
        }
        if self.cursor < self.spans.len() && self.spans[self.cursor].open == open {
            return Some(self.spans[self.cursor].close);
        }
        None
    }

    fn take_block(&mut self) -> Option<Range> {
        let k = self.next_block;
        self.next_block += 1;
        if k < self.spans.len() {
            return Some(Range {
                start: self.spans[k].open + 1,
                end: self.spans[k].close,
            });
        }
        None
    }

    /// The next rule at or after `last`. Group 2 cannot cross `;`, `{` or `}`, so a start only
    /// matches when the first of those after it is a `;` or a `{%BLOCK%` with text in between;
    /// if not, no start before that character does.
    pub fn next_rule(&mut self) -> Option<Rule> {
        let text = self.text;
        let len = text.len();
        let mut from = self.last;
        loop {
            // Just past a body's `{`: the escaped text reads `%BLOCK%}` here, which fails.
            if from > 0 {
                if let Some(close) = self.body_opened_at(from - 1) {
                    if close >= len {
                        return None;
                    }
                    from = close + 1;
                    continue;
                }
            }
            let t = find_rule_end(text, from)?;
            if t > from {
                let b = text[t];
                if b == b';' {
                    return Some(self.rule(from, t, t + 1, false, None, t + 1));
                }
                if b == b'{' {
                    if let Some(close) = self.body_opened_at(t) {
                        let content = self.take_block();
                        let end = self.block_suffix_end(close);
                        return Some(self.rule(from, t, end, true, content, close));
                    }
                    if starts_at(text, t + 1, BLOCK) {
                        let content = self.take_block();
                        let end = self.block_suffix_end(t + 1 + BLOCK.len());
                        return Some(self.rule(from, t, end, true, content, t + 1 + BLOCK.len()));
                    }
                }
            }
            from = t + 1;
        }
    }

    /// `\}?\s*;?` from `at`.
    fn block_suffix_end(&self, at: usize) -> usize {
        let text = self.text;
        let mut e = at;
        if e < text.len() && text[e] == b'}' {
            e += 1;
        }
        loop {
            let w = ws_len(text, e);
            if w == 0 {
                break;
            }
            e += w;
        }
        if e < text.len() && text[e] == b';' {
            e += 1;
        }
        e
    }

    /// Groups 1-3 of a match on `text[from..t]`: group 1 takes the leading whitespace but
    /// leaves group 2 a character, group 3 is the trailing whitespace.
    fn rule(
        &self,
        from: usize,
        t: usize,
        end: usize,
        block: bool,
        content: Option<Range>,
        suffix: usize,
    ) -> Rule {
        let region = &self.text[from..t];
        let lead = trim_start(region);
        let (sel_start, sel_end) = if lead == region.len() {
            (t - prev_char_len(self.text, t), t)
        } else {
            (from + lead, from + trim_end(region))
        };
        Rule {
            start: from,
            sel_start,
            sel_end,
            t,
            end,
            block,
            content,
            suffix,
        }
    }

    /// Writes the escaped text of `text[last..to]` (unmatched): bodies read `%BLOCK%`.
    pub fn copy_gap(&mut self, out: &mut Vec<u8>, to: usize) {
        let text = self.text;
        let mut pos = self.last;
        while self.gap_cursor < self.spans.len() && self.spans[self.gap_cursor].open < pos {
            self.gap_cursor += 1;
        }
        while self.gap_cursor < self.spans.len() && self.spans[self.gap_cursor].open < to {
            let span = self.spans[self.gap_cursor];
            out.extend_from_slice(&text[pos..span.open + 1]);
            out.extend_from_slice(BLOCK);
            pos = span.close;
            self.gap_cursor += 1;
        }
        if pos < to {
            out.extend_from_slice(&text[pos..to]);
        }
    }
}

/// Writes a body that is put back unchanged: `undefined` when there is none.
pub fn push_content(out: &mut Vec<u8>, text: &[u8], content: Option<Range>) {
    match content {
        Some(c) => out.extend_from_slice(&text[c.start..c.end]),
        None => out.extend_from_slice(b"undefined"),
    }
}

/// `@media`, `@supports`, `@page`, `@document`, `@layer`, `@container`: rules whose bodies
/// hold rules.
pub fn is_scopable_at_rule(sel: &[u8]) -> bool {
    starts_at(sel, 0, b"@media")
        || starts_at(sel, 0, b"@supports")
        || starts_at(sel, 0, b"@page")
        || starts_at(sel, 0, b"@document")
        || starts_at(sel, 0, b"@layer")
        || starts_at(sel, 0, b"@container")
}
