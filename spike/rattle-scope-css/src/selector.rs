//! `scopeSelectors` and everything under it: one output buffer for the whole stylesheet
//! (nested at-rules write into it in place), and per-selector work in reused scratch buffers.

use crate::ScopeCssError;
use crate::matcher::Matcher;
use crate::rules::{Walker, is_scopable_at_rule, push_content};
use crate::text::{
    HOST, HOST_NO_COMBINATOR, Range, char_len, contains, contains_ci, digits_end, find,
    find_byte, lt_len, parse_index, push_replaced_ci, push_usize, starts_at, trim, ws_len,
};

/// What every selector is scoped with, computed once per stylesheet.
pub struct Scope {
    pub matcher: Matcher,
    /// The scope id with `[is=x]` replaced by `x` (`applyStrictSelectorScope` does that on every
    /// call; the result never changes).
    pub scope: Vec<u8>,
    /// `.` + `scope`.
    pub class_name: Vec<u8>,
    /// `.` + host scope id.
    pub host_class: Vec<u8>,
    /// `.` + slot scope id.
    pub slot_class: Vec<u8>,
}

impl Scope {
    pub fn new(scope_id: &[u8], host_class: &[u8], slot_class: &[u8]) -> Scope {
        let mut scope = Vec::with_capacity(scope_id.len());
        // `scopeSelector.replace(/\[is=([^\]]*)\]/g, "$1")`
        let mut copied = 0;
        let mut i = 0;
        while let Some(p) = find(scope_id, i, b"[is=") {
            match find_byte(scope_id, p + 4, b']') {
                Some(close) => {
                    scope.extend_from_slice(&scope_id[copied..p]);
                    scope.extend_from_slice(&scope_id[p + 4..close]);
                    copied = close + 1;
                    i = close + 1;
                }
                None => break,
            }
        }
        scope.extend_from_slice(&scope_id[copied..]);
        let mut class_name = Vec::with_capacity(scope.len() + 1);
        class_name.push(b'.');
        class_name.extend_from_slice(&scope);
        Scope {
            matcher: Matcher::new(scope_id),
            scope,
            class_name,
            host_class: host_class.to_vec(),
            slot_class: slot_class.to_vec(),
        }
    }
}

/// Buffers reused by every selector of a stylesheet.
pub struct Scratch {
    sel: Vec<u8>,
    safe: Vec<u8>,
    tmp: Vec<u8>,
    ph_bytes: Vec<u8>,
    ph: Vec<Range>,
    scoped: Vec<u8>,
    restored: Vec<u8>,
}

impl Scratch {
    pub fn new() -> Scratch {
        Scratch {
            sel: Vec::new(),
            safe: Vec::new(),
            tmp: Vec::new(),
            ph_bytes: Vec::new(),
            ph: Vec::new(),
            scoped: Vec::new(),
            restored: Vec::new(),
        }
    }
}

/// `trim(selector.replace(/\s{2,}/g, " "))`, appended. Trimming first is the same: the
/// collapse only touches runs, and the trim removes the outer ones either way.
pub fn push_collapsed(out: &mut Vec<u8>, s: &[u8]) {
    let s = trim(s);
    let mut i = 0;
    let mut copied = 0;
    while i < s.len() {
        let w = ws_len(s, i);
        if w == 0 {
            i += 1;
            continue;
        }
        let run_start = i;
        let mut count = 0;
        loop {
            let w2 = ws_len(s, i);
            if w2 == 0 {
                break;
            }
            i += w2;
            count += 1;
        }
        if count >= 2 {
            out.extend_from_slice(&s[copied..run_start]);
            out.push(b' ');
            copied = i;
        }
    }
    out.extend_from_slice(&s[copied..]);
}

/// `scopeSelectors`: every rule of `text` written to `out`.
pub fn scope_rules(
    text: &[u8],
    sc: &Scope,
    scratch: &mut Scratch,
    out: &mut Vec<u8>,
) -> Result<(), ScopeCssError> {
    let mut w = Walker::new(text);
    while let Some(r) = w.next_rule() {
        w.copy_gap(out, r.start);
        out.extend_from_slice(&text[r.start..r.sel_start]);
        let sel = &text[r.sel_start..r.sel_end];
        let at_rule = sel[0] == b'@';
        if !at_rule {
            scratch.sel.clear();
            scope_selector(sel, sc, scratch)?;
            push_collapsed(out, &scratch.sel);
        } else {
            push_collapsed(out, sel);
        }
        out.extend_from_slice(&text[r.sel_end..r.t]);
        if r.block {
            out.push(b'{');
            if at_rule && is_scopable_at_rule(sel) {
                match r.content {
                    Some(c) => scope_rules(&text[c.start..c.end], sc, scratch, out)?,
                    None => return Err(crate::stray_block()),
                }
            } else {
                push_content(out, text, r.content);
            }
            out.extend_from_slice(&text[r.suffix..r.end]);
        } else {
            // A `;` rule's content is "": scoping it (for an at-rule) writes nothing.
            out.extend_from_slice(&text[r.t..r.end]);
        }
        w.last = r.end;
    }
    w.copy_gap(out, text.len());
    Ok(())
}

/// `scopeSelector`: each comma piece, trimmed, scoped unless it holds the slot class or is
/// scoped already; joined with `, ` into `scratch.sel`.
fn scope_selector(sel: &[u8], sc: &Scope, scratch: &mut Scratch) -> Result<(), ScopeCssError> {
    let mut i = 0;
    let mut first = true;
    loop {
        let end = match find_byte(sel, i, b',') {
            Some(c) => c,
            None => sel.len(),
        };
        let part = &sel[i..end];
        if !first {
            scratch.sel.extend_from_slice(b", ");
        }
        first = false;
        if contains(part, &sc.slot_class) {
            scratch.sel.extend_from_slice(trim(part));
        } else if !sc.matcher.test(part)? {
            apply_strict(part, sc, scratch);
            scratch.sel.extend_from_slice(trim(&scratch.restored));
        } else {
            scratch.sel.extend_from_slice(trim(part));
        }
        if end == sel.len() {
            return Ok(());
        }
        i = end + 1;
    }
}

// ---------------------------------------------------------------------------------------------
// SafeSelector

fn push_placeholder(ph_bytes: &mut Vec<u8>, ph: &mut Vec<Range>, text: &[u8]) -> usize {
    let n = ph.len();
    ph.push(Range {
        start: ph_bytes.len(),
        end: ph_bytes.len() + text.len(),
    });
    ph_bytes.extend_from_slice(text);
    n
}

/// `\[\s*part~=\s*("[^"]*"|'[^']*')\s*\]` at `p` (a `[`): its end.
fn match_part_attr(s: &[u8], p: usize) -> Option<usize> {
    let mut j = p + 1;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if !starts_at(s, j, b"part~=") {
        return None;
    }
    j += 6;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if j >= s.len() || (s[j] != b'"' && s[j] != b'\'') {
        return None;
    }
    let close = find_byte(s, j + 1, s[j])?;
    j = close + 1;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if j < s.len() && s[j] == b']' {
        return Some(j + 1);
    }
    None
}

/// `[-A-Za-z0-9_]`
fn is_nth_name(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

/// `(:nth-[-A-Za-z0-9_]+)(\([^)]+\))` at `p` (a `:`): (end of group 1, end).
fn match_nth(s: &[u8], p: usize) -> Option<(usize, usize)> {
    if !starts_at(s, p, b":nth-") {
        return None;
    }
    let mut j = p + 5;
    let name = j;
    while j < s.len() && is_nth_name(s[j]) {
        j += 1;
    }
    if j == name || j >= s.len() || s[j] != b'(' {
        return None;
    }
    let close = find_byte(s, j + 1, b')')?;
    if close == j + 1 {
        return None;
    }
    Some((j, close + 1))
}

/// Which `SafeSelector` regex a pass runs.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SafePass {
    PartAttr,
    Attr,
    Nth,
}

/// One `SafeSelector` replace-all over `src` into `dst` (cleared): placeholders get the next
/// index. Returns whether anything matched. The three stay separate passes in Stencil's order:
/// their indices and overlaps decide what a stray `__ph-N__` in the source restores to.
fn safe_pass(
    kind: SafePass,
    src: &[u8],
    dst: &mut Vec<u8>,
    ph_bytes: &mut Vec<u8>,
    ph: &mut Vec<Range>,
) -> bool {
    dst.clear();
    let mut copied = 0;
    let mut i = 0;
    let lead = match kind {
        SafePass::PartAttr | SafePass::Attr => b'[',
        SafePass::Nth => b':',
    };
    while let Some(p) = find_byte(src, i, lead) {
        match kind {
            SafePass::PartAttr => match match_part_attr(src, p) {
                Some(end) => {
                    dst.extend_from_slice(&src[copied..p]);
                    let n = push_placeholder(ph_bytes, ph, &src[p..end]);
                    dst.extend_from_slice(b"__part-");
                    push_usize(dst, n);
                    dst.extend_from_slice(b"__");
                    copied = end;
                    i = end;
                }
                None => i = p + 1,
            },
            // `(\[[^\]]*\])`: no `]` after this `[` means none after any later one.
            SafePass::Attr => match find_byte(src, p + 1, b']') {
                Some(close) => {
                    dst.extend_from_slice(&src[copied..p]);
                    let n = push_placeholder(ph_bytes, ph, &src[p..close + 1]);
                    dst.extend_from_slice(b"__ph-");
                    push_usize(dst, n);
                    dst.extend_from_slice(b"__");
                    copied = close + 1;
                    i = close + 1;
                }
                None => break,
            },
            SafePass::Nth => match match_nth(src, p) {
                Some((g1, end)) => {
                    dst.extend_from_slice(&src[copied..g1]);
                    let n = push_placeholder(ph_bytes, ph, &src[g1..end]);
                    dst.extend_from_slice(b"__ph-");
                    push_usize(dst, n);
                    dst.extend_from_slice(b"__");
                    copied = end;
                    i = end;
                }
                None => i = p + 1,
            },
        }
    }
    if copied == 0 {
        return false;
    }
    dst.extend_from_slice(&src[copied..]);
    true
}

/// `new SafeSelector(selector)`: the content in `safe`, placeholders in `ph_bytes`/`ph`.
fn safe_selector(part: &[u8], scratch: &mut Scratch) {
    scratch.safe.clear();
    scratch.safe.extend_from_slice(part);
    scratch.ph_bytes.clear();
    scratch.ph.clear();
    if contains(&scratch.safe, b"part~=")
        && safe_pass(
            SafePass::PartAttr,
            &scratch.safe,
            &mut scratch.tmp,
            &mut scratch.ph_bytes,
            &mut scratch.ph,
        )
    {
        std::mem::swap(&mut scratch.safe, &mut scratch.tmp);
    }
    if find_byte(&scratch.safe, 0, b'[').is_some()
        && safe_pass(
            SafePass::Attr,
            &scratch.safe,
            &mut scratch.tmp,
            &mut scratch.ph_bytes,
            &mut scratch.ph,
        )
    {
        std::mem::swap(&mut scratch.safe, &mut scratch.tmp);
    }
    if contains(&scratch.safe, b":nth-")
        && safe_pass(
            SafePass::Nth,
            &scratch.safe,
            &mut scratch.tmp,
            &mut scratch.ph_bytes,
            &mut scratch.ph,
        )
    {
        std::mem::swap(&mut scratch.safe, &mut scratch.tmp);
    }
}

/// `content.replace(/PREFIX([0-9]+)__/g, (_, i) => placeholders[+i])`, appended to `dst`: a
/// number with no placeholder reads `undefined`.
fn restore_pass(src: &[u8], prefix: &[u8], ph_bytes: &[u8], ph: &[Range], dst: &mut Vec<u8>) {
    let mut copied = 0;
    let mut i = 0;
    while let Some(p) = find(src, i, prefix) {
        let d = p + prefix.len();
        let de = digits_end(src, d);
        if de > d && starts_at(src, de, b"__") {
            dst.extend_from_slice(&src[copied..p]);
            match parse_index(&src[d..de]) {
                Some(n) if n < ph.len() => {
                    dst.extend_from_slice(&ph_bytes[ph[n].start..ph[n].end]);
                }
                _ => dst.extend_from_slice(b"undefined"),
            }
            copied = de + 2;
            i = de + 2;
        } else {
            i = p + 1;
        }
    }
    dst.extend_from_slice(&src[copied..]);
}

/// Does `s` match `__part-([0-9]+)__`?
fn has_part_placeholder(s: &[u8]) -> bool {
    let mut i = 0;
    while let Some(p) = find(s, i, b"__part-") {
        let d = p + 7;
        let de = digits_end(s, d);
        if de > d && starts_at(s, de, b"__") {
            return true;
        }
        i = p + 1;
    }
    false
}

// ---------------------------------------------------------------------------------------------
// applyStrictSelectorScope

/// `selector.replace(/(^.*?[^\\])??((:+)(.*)|$)/, "$1" + scoping + "$3$4")`, appended: the
/// scoping selector goes in before the first pseudo-class or pseudo-element, else at the end.
/// The regex tries no group 1 first (a colon or the end right there), then group 1 one
/// character longer at a time (all but the last a non-terminator, the last not a backslash)
/// until a colon or the end follows; failing that, the first colon anywhere, else the end.
fn inject_scoping(dst: &mut Vec<u8>, sel: &[u8], scoping: &[u8]) {
    let len = sel.len();
    let mut at = len + 1;
    if len == 0 || sel[0] == b':' {
        at = 0;
    } else {
        let mut i = 0;
        while i < len {
            let end = i + char_len(sel, i);
            if sel[i] != b'\\' && (end == len || sel[end] == b':') {
                at = end;
                break;
            }
            if lt_len(sel, i) > 0 {
                break;
            }
            i = end;
        }
    }
    if at > len {
        at = match find_byte(sel, 0, b':') {
            Some(c) => c,
            None => len,
        };
    }
    dst.extend_from_slice(&sel[..at]);
    dst.extend_from_slice(scoping);
    dst.extend_from_slice(&sel[at..]);
}

/// `_applySimpleSelectorScope` for a part holding `-shadowcsshost-no-combinator`.
fn apply_simple(dst: &mut Vec<u8>, p: &[u8], sc: &Scope) {
    if !contains_ci(p, HOST) {
        dst.extend_from_slice(&sc.scope);
        dst.push(b' ');
        dst.extend_from_slice(p);
        return;
    }
    // First `-shadowcsshost-no-combinator([^\s]*)` → inject(group 1, "." + host).
    let mut first = Vec::with_capacity(p.len() + sc.host_class.len());
    match find(p, 0, HOST_NO_COMBINATOR) {
        Some(m) => {
            let g = m + HOST_NO_COMBINATOR.len();
            let mut ge = g;
            while ge < p.len() && ws_len(p, ge) == 0 {
                ge += char_len(p, ge);
            }
            first.extend_from_slice(&p[..m]);
            inject_scoping(&mut first, &p[g..ge], &sc.host_class);
            first.extend_from_slice(&p[ge..]);
        }
        None => first.extend_from_slice(p),
    }
    // Then every `-shadowcsshost` (`gim`) → "." + host + " ".
    let mut with = Vec::with_capacity(sc.host_class.len() + 1);
    with.extend_from_slice(&sc.host_class);
    with.push(b' ');
    push_replaced_ci(dst, &first, HOST, &with);
}

/// `_scopeSelectorPart`, appended. `p` is trimmed for the empty check and the fallback only.
fn scope_part(dst: &mut Vec<u8>, p: &[u8], sc: &Scope, has_nc: bool) {
    let tp = trim(p);
    if tp.is_empty() {
        return;
    }
    if has_nc && contains(p, HOST_NO_COMBINATOR) {
        apply_simple(dst, p, sc);
        return;
    }
    if contains_ci(p, HOST) {
        let mut t = Vec::with_capacity(p.len());
        push_replaced_ci(&mut t, p, HOST, b"");
        if t.is_empty() {
            dst.extend_from_slice(tp);
        } else {
            inject_scoping(dst, &t, &sc.class_name);
        }
        return;
    }
    inject_scoping(dst, p, &sc.class_name);
}

/// Combinator positions: `( |>|\+|~(?!=))(?=(?:[^()]*\([^()]*\))*[^()]*$)\s*` — a combinator
/// whose rest of the selector is unnested `(...)` groups. Read backwards that is two states,
/// so `outside(j)` is "past the last place the backward read went wrong, with an even number of
/// parentheses after `j`": one backward scan gives that place, a forward count the parity.
fn paren_info(s: &[u8]) -> (bool, usize, usize) {
    let mut total = 0;
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'(' || s[i] == b')' {
            total += 1;
        }
        i += 1;
    }
    if total == 0 {
        return (false, 0, 0);
    }
    let mut between = true;
    let mut dead_end = 0;
    let mut j = s.len();
    while j > 0 {
        j -= 1;
        let b = s[j];
        if b == b')' {
            if between {
                between = false;
            } else {
                dead_end = j + 1;
                break;
            }
        } else if b == b'(' {
            if !between {
                between = true;
            } else {
                dead_end = j + 1;
                break;
            }
        }
    }
    (true, total, dead_end)
}

/// `_applyStrictSelectorScope` into `scratch.restored`.
fn apply_strict(part: &[u8], sc: &Scope, scratch: &mut Scratch) {
    safe_selector(part, scratch);
    let s = &scratch.safe;
    let scoped = &mut scratch.scoped;
    scoped.clear();
    let has_nc = contains(s, HOST_NO_COMBINATOR);
    let (has_parens, total, dead_end) = paren_info(s);
    let len = s.len();
    let mut seen = 0;
    let mut start = 0;
    let mut should_scope = !has_nc;
    let mut i = 0;
    while i < len {
        let b = s[i];
        if b == b'(' || b == b')' {
            seen += 1;
            i += 1;
            continue;
        }
        let is_sep = b == b' '
            || b == b'>'
            || b == b'+'
            || (b == b'~' && !(i + 1 < len && s[i + 1] == b'='));
        if is_sep && (!has_parens || (i + 1 >= dead_end && (total - seen) % 2 == 0)) {
            let mut end = i + 1;
            loop {
                let w = ws_len(s, end);
                if w == 0 {
                    break;
                }
                end += w;
            }
            let piece = trim(&s[start..i]);
            should_scope = should_scope || (has_nc && contains(piece, HOST_NO_COMBINATOR));
            if should_scope {
                scope_part(scoped, piece, sc, has_nc);
            } else {
                scoped.extend_from_slice(piece);
            }
            scoped.push(b' ');
            scoped.push(b);
            scoped.push(b' ');
            start = end;
            i = end;
            continue;
        }
        i += 1;
    }
    let piece = &s[start..];
    let has_part = contains(piece, b"__part-") && has_part_placeholder(piece);
    should_scope =
        !has_part && (should_scope || (has_nc && contains(piece, HOST_NO_COMBINATOR)));
    if should_scope {
        scope_part(scoped, piece, sc, has_nc);
    } else {
        scoped.extend_from_slice(piece);
    }
    // restore(): `__part-N__` first, then `__ph-N__` over the result.
    scratch.restored.clear();
    if contains(&scratch.scoped, b"__part-") {
        scratch.tmp.clear();
        restore_pass(
            &scratch.scoped,
            b"__part-",
            &scratch.ph_bytes,
            &scratch.ph,
            &mut scratch.tmp,
        );
        if contains(&scratch.tmp, b"__ph-") {
            restore_pass(
                &scratch.tmp,
                b"__ph-",
                &scratch.ph_bytes,
                &scratch.ph,
                &mut scratch.restored,
            );
        } else {
            scratch.restored.extend_from_slice(&scratch.tmp);
        }
    } else if contains(&scratch.scoped, b"__ph-") {
        restore_pass(
            &scratch.scoped,
            b"__ph-",
            &scratch.ph_bytes,
            &scratch.ph,
            &mut scratch.restored,
        );
    } else {
        scratch.restored.extend_from_slice(&scratch.scoped);
    }
}
