//! The steps around scoping that are not whole-stylesheet regexes: the runtime's original-selector
//! comments, the `::slotted` selector fix-ups, and `expandPartSelectors`.

use crate::ScopeCssError;
use crate::rules::{Walker, is_scopable_at_rule, push_content};
use crate::stages::Slotted;
use crate::text::{
    Range, digits_end, find, find_byte, push_usize, starts_at, trim, trim_end, trim_start,
    ws_len, ws_len_before,
};

// ---------------------------------------------------------------------------------------------
// commentOriginalSelector

/// The original selectors, in placeholder order, in one buffer.
pub struct Comments {
    pub bytes: Vec<u8>,
    pub sels: Vec<Range>,
}

impl Comments {
    pub fn new() -> Comments {
        Comments {
            bytes: Vec::new(),
            sels: Vec::new(),
        }
    }
}

fn push_comment_placeholder(out: &mut Vec<u8>, n: usize) {
    out.extend_from_slice(b"/*!@___");
    push_usize(out, n);
    out.extend_from_slice(b"___*/");
}

/// Stencil's `commentOriginalSelector` pass: each rule selector gets `/*!@___N___*/` in front.
pub fn comment_rules(
    text: &[u8],
    org: &mut Comments,
    out: &mut Vec<u8>,
) -> Result<(), ScopeCssError> {
    let mut w = Walker::new(text);
    while let Some(r) = w.next_rule() {
        w.copy_gap(out, r.start);
        out.extend_from_slice(&text[r.start..r.sel_start]);
        let sel = &text[r.sel_start..r.sel_end];
        let at_rule = sel[0] == b'@';
        if !at_rule {
            push_comment_placeholder(out, org.sels.len());
            org.sels.push(Range {
                start: org.bytes.len(),
                end: org.bytes.len() + sel.len(),
            });
            org.bytes.extend_from_slice(sel);
        }
        out.extend_from_slice(sel);
        out.extend_from_slice(&text[r.sel_end..r.t]);
        if r.block {
            out.push(b'{');
            if at_rule && is_scopable_at_rule(sel) {
                match r.content {
                    Some(c) => comment_rules(&text[c.start..c.end], org, out)?,
                    None => return Err(crate::stray_block()),
                }
            } else {
                push_content(out, text, r.content);
            }
            out.extend_from_slice(&text[r.suffix..r.end]);
        } else {
            out.extend_from_slice(&text[r.t..r.end]);
        }
        w.last = r.end;
    }
    w.copy_gap(out, text.len());
    Ok(())
}

fn push_comment(out: &mut Vec<u8>, org: &Comments, n: usize) {
    out.extend_from_slice(b"/*!@");
    out.extend_from_slice(&org.bytes[org.sels[n].start..org.sels[n].end]);
    out.extend_from_slice(b"*/");
}

/// `css = css.replace(placeholder, comment)` for each placeholder in order, each time the first
/// occurrence. One forward pass gives the same result when every `!@___` in the text is a
/// whole placeholder naming a distinct index, and no selector can make a new one (it holds no
/// `!@___` and does not start with `___`): then each placeholder occurs once, its replacement
/// creates none, and order does not matter. Anything else takes Stencil's way.
pub fn restore_comments(text: &[u8], org: &Comments) -> Vec<u8> {
    let n = org.sels.len();
    let mut safe = true;
    let mut k = 0;
    while k < n {
        let sel = &org.bytes[org.sels[k].start..org.sels[k].end];
        if starts_at(sel, 0, b"___") || find(sel, 0, b"!@___").is_some() {
            safe = false;
        }
        k += 1;
    }
    if safe {
        let mut used = vec![false; n];
        let mut out = Vec::with_capacity(text.len() + org.bytes.len() + 6 * n);
        let mut copied = 0;
        let mut i = 0;
        while let Some(q) = find(text, i, b"!@___") {
            let d = q + 5;
            let de = digits_end(text, d);
            let whole = q >= 2
                && text[q - 2] == b'/'
                && text[q - 1] == b'*'
                && de > d
                && starts_at(text, de, b"___*/");
            if !whole {
                safe = false;
                break;
            }
            // Only canonical decimals name a placeholder (`01` is not `1`).
            let canonical = !(text[d] == b'0' && de > d + 1);
            let idx = if canonical {
                crate::text::parse_index(&text[d..de])
            } else {
                None
            };
            match idx {
                Some(m) if m < n => {
                    if used[m] {
                        safe = false;
                        break;
                    }
                    used[m] = true;
                    out.extend_from_slice(&text[copied..q - 2]);
                    push_comment(&mut out, org, m);
                    copied = de + 5;
                }
                _ => {}
            }
            i = de + 5;
        }
        if safe {
            out.extend_from_slice(&text[copied..]);
            return out;
        }
    }
    let mut cur = text.to_vec();
    let mut m = 0;
    while m < n {
        let mut ph = Vec::new();
        push_comment_placeholder(&mut ph, m);
        if let Some(p) = find(&cur, 0, &ph) {
            let mut next = Vec::with_capacity(cur.len() + 64);
            next.extend_from_slice(&cur[..p]);
            push_comment(&mut next, org, m);
            next.extend_from_slice(&cur[p + ph.len()..]);
            cur = next;
        }
        m += 1;
    }
    cur
}

// ---------------------------------------------------------------------------------------------
// ::slotted fix-ups

/// `css.replace(new RegExp(escape(org) + "(?=\\s*[,{]|$)", "g"), updated)`.
pub fn replace_slotted(css: &[u8], s: &Slotted) -> Option<Vec<u8>> {
    let needle = &s.org;
    if needle.is_empty() {
        return None;
    }
    let mut out: Vec<u8> = Vec::new();
    let mut matched = false;
    let mut copied = 0;
    let mut i = 0;
    while let Some(p) = find(css, i, needle) {
        let end = p + needle.len();
        let mut a = end;
        while ws_len(css, a) > 0 {
            a += ws_len(css, a);
        }
        let ok = end == css.len() || (a < css.len() && (css[a] == b',' || css[a] == b'{'));
        if ok {
            if !matched {
                matched = true;
                out.reserve(css.len() + s.updated.len());
            }
            out.extend_from_slice(&css[copied..p]);
            out.extend_from_slice(&s.updated);
            copied = end;
            i = end;
        } else {
            i = p + 1;
        }
    }
    if !matched {
        return None;
    }
    out.extend_from_slice(&css[copied..]);
    Some(out)
}

// ---------------------------------------------------------------------------------------------
// expandPartSelectors

/// Ported from StencilRS: true when `expandPartSelectors` would return `css` unchanged (no
/// `::part(`, no `%BLOCK%`, balanced braces, no empty selectors, top-level commas already `, `).
pub fn can_skip_expand(css: &[u8]) -> bool {
    if find(css, 0, b"::part(").is_some() || find(css, 0, b"%BLOCK%").is_some() {
        return false;
    }
    let mut depth = 0usize;
    let mut has_selector = false;
    let mut i = 0;
    while i < css.len() {
        let b = css[i];
        if b == b'{' {
            if depth == 0 && !has_selector {
                return false;
            }
            depth += 1;
            has_selector = false;
        } else if b == b'}' {
            if depth == 0 {
                return false;
            }
            depth -= 1;
            has_selector = false;
        } else if b == b';' && depth == 0 {
            if !has_selector {
                return false;
            }
            has_selector = false;
        } else if b == b',' && depth == 0 {
            let prev_ok = i > 0 && ws_len_before(css, i) == 0 && !is_boundary(css[i - 1]);
            if !prev_ok {
                return false;
            }
            if !(i + 1 < css.len() && css[i + 1] == b' ') {
                return false;
            }
            let next_ok = i + 2 < css.len() && ws_len(css, i + 2) == 0 && !is_boundary(css[i + 2]);
            if !next_ok {
                return false;
            }
            has_selector = true;
        } else if depth == 0 {
            let w = ws_len(css, i);
            if w > 0 {
                i += w;
                continue;
            }
            has_selector = true;
        }
        i += 1;
    }
    depth == 0
}

fn is_boundary(b: u8) -> bool {
    b == b';' || b == b'{' || b == b'}' || b == b','
}

/// One match of `([^\s,{][^,{]*?)::part\(\s*([^)]+?)\s*\)((?:[:.][^,{]*)*)` at or after `from`:
/// (group 1, group 2, end of group 3). Group 1 is lazy, so it ends at the first `::part(` whose
/// parentheses hold something; group 2 is that content trimmed, or its last character when it
/// is all whitespace (the leading `\s*` gives one back).
fn next_part(s: &[u8], from: usize) -> Option<(Range, Range, Range)> {
    let len = s.len();
    let mut p = from;
    loop {
        // A start: not whitespace, `,` or `{`.
        while p < len {
            let w = ws_len(s, p);
            if w > 0 {
                p += w;
            } else if s[p] == b',' || s[p] == b'{' {
                p += 1;
            } else {
                break;
            }
        }
        if p >= len {
            return None;
        }
        let first_end = p + crate::text::char_len(s, p);
        let mut q = first_end;
        loop {
            // The next `::part(` before a `,` or `{` (which group 1 cannot cross).
            let mut k = q;
            let mut barrier = len;
            let mut found = len;
            while k < len {
                if s[k] == b',' || s[k] == b'{' {
                    barrier = k;
                    break;
                }
                if starts_at(s, k, b"::part(") {
                    found = k;
                    break;
                }
                k += 1;
            }
            if found == len {
                if barrier == len {
                    return None;
                }
                // No start before the barrier matches either.
                p = barrier + 1;
                break;
            }
            let c = found + 7;
            match find_byte(s, c, b')') {
                None => return None,
                Some(close) => {
                    if close == c {
                        q = found + 1;
                        continue;
                    }
                    let content = &s[c..close];
                    let lead = trim_start(content);
                    let g2 = if lead == content.len() {
                        let last = content.len() - ws_len_before(content, content.len());
                        Range {
                            start: c + last,
                            end: close,
                        }
                    } else {
                        Range {
                            start: c + lead,
                            end: c + trim_end(content),
                        }
                    };
                    let mut g3 = close + 1;
                    if g3 < len && (s[g3] == b':' || s[g3] == b'.') {
                        while g3 < len && s[g3] != b',' && s[g3] != b'{' {
                            g3 += 1;
                        }
                    }
                    return Some((
                        Range { start: p, end: found },
                        g2,
                        Range {
                            start: close + 1,
                            end: g3,
                        },
                    ));
                }
            }
        }
    }
}

/// `str.split(/\s+/)` on a trimmed string: calls `f` on each piece (one empty piece for "").
fn push_part_attrs(out: &mut Vec<u8>, names: &[u8], rule_sel: &[u8]) {
    let mut start = 0;
    let mut i = 0;
    loop {
        let w = ws_len(names, i);
        if i >= names.len() || w > 0 {
            let name = &names[start..i];
            let mut attr = Vec::with_capacity(name.len() + 12);
            attr.extend_from_slice(b"[part~=\"");
            attr.extend_from_slice(name);
            attr.extend_from_slice(b"\"]");
            if find(rule_sel, 0, &attr).is_none() {
                out.extend_from_slice(&attr);
            }
            if i >= names.len() {
                return;
            }
            while ws_len(names, i) > 0 {
                i += ws_len(names, i);
            }
            start = i;
            continue;
        }
        i += 1;
    }
}

/// The new selector list of one rule.
fn expand_selector(out: &mut Vec<u8>, rule_sel: &[u8]) {
    let mut i = 0;
    let mut first = true;
    loop {
        let end = match find_byte(rule_sel, i, b',') {
            Some(c) => c,
            None => rule_sel.len(),
        };
        let sel = &rule_sel[i..end];
        if !first {
            out.extend_from_slice(b", ");
        }
        first = false;
        let ts = trim(sel);
        out.extend_from_slice(ts);
        if find(sel, 0, b"::part(").is_some() {
            let mut from = 0;
            while let Some((g1, g2, g3)) = next_part(sel, from) {
                let mut attrs = Vec::new();
                push_part_attrs(&mut attrs, trim(&sel[g2.start..g2.end]), rule_sel);
                let before = &sel[g1.start..g1.end];
                let before = &before[..trim_end(before)];
                let suffix = &sel[g3.start..g3.end];
                let mut expanded = Vec::with_capacity(before.len() + 1 + attrs.len() + suffix.len());
                expanded.extend_from_slice(before);
                expanded.push(b' ');
                expanded.extend_from_slice(&attrs);
                expanded.extend_from_slice(suffix);
                if !attrs.is_empty() && expanded.as_slice() != ts {
                    out.extend_from_slice(b", ");
                    out.extend_from_slice(&expanded);
                }
                from = g3.end;
            }
        }
        if end == rule_sel.len() {
            return;
        }
        i = end + 1;
    }
}

/// `expandPartSelectors`: `x::part(a b)` also gets `x [part~="a"][part~="b"]`.
pub fn expand_rules(text: &[u8], out: &mut Vec<u8>) {
    let mut w = Walker::new(text);
    while let Some(r) = w.next_rule() {
        w.copy_gap(out, r.start);
        out.extend_from_slice(&text[r.start..r.sel_start]);
        let sel = &text[r.sel_start..r.sel_end];
        if sel[0] == b'@' {
            out.extend_from_slice(sel);
        } else {
            expand_selector(out, sel);
        }
        out.extend_from_slice(&text[r.sel_end..r.t]);
        if r.block {
            out.push(b'{');
            push_content(out, text, r.content);
            out.extend_from_slice(&text[r.suffix..r.end]);
        } else {
            out.extend_from_slice(&text[r.t..r.end]);
        }
        w.last = r.end;
    }
    w.copy_gap(out, text.len());
}
