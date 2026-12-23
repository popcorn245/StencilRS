//! The whole-stylesheet passes before scoping: comments, `insertPolyfillHostInCssText`, the
//! three colon-rule conversions and `convertShadowDOMSelectors`, plus `Flags`, the presence of
//! the literals that decide which of those passes can be skipped.

use super::text::{
    CONTEXT, Edit, HOST, HOST_NO_COMBINATOR, Range, SLOTTED, char_len, find, find_byte, find_ci,
    push_usize, rfind_byte2, starts_at, starts_at_ci, trim, trim_end, word_at, ws_len,
};

/// Which literals a text holds: `-shadowcsshost`, `-shadowcsscontext`, `-shadowcssslotted`
/// (ASCII case-insensitive, like the colon-rule regexes) and `::shadow` or `::content`.
#[derive(Clone, Copy)]
pub struct Flags {
    pub host: bool,
    pub context: bool,
    pub slotted: bool,
    pub shadow_dom: bool,
}

impl Flags {
    pub fn none() -> Flags {
        Flags {
            host: false,
            context: false,
            slotted: false,
            shadow_dom: false,
        }
    }
}

/// Flags for a `-` at `i`.
fn flag_dash(s: &[u8], i: usize, f: &mut Flags) {
    if starts_at_ci(s, i, b"-shadowcss") {
        let j = i + 10;
        if starts_at_ci(s, j, b"host") {
            f.host = true;
        } else if starts_at_ci(s, j, b"context") {
            f.context = true;
        } else if starts_at_ci(s, j, b"slotted") {
            f.slotted = true;
        }
    }
}

/// Flags for a `:` at `i`.
fn flag_colon(s: &[u8], i: usize, f: &mut Flags) {
    if starts_at(s, i, b"::shadow") || starts_at(s, i, b"::content") {
        f.shadow_dom = true;
    }
}

/// All flags of `s`, in one scan.
pub fn scan_flags(s: &[u8], f: &mut Flags) {
    let mut i = 0;
    while i < s.len() {
        i = super::text::find_any3(s, i, b'-', b':', b':');
        if i >= s.len() {
            break;
        }
        let b = s[i];
        if b == b'-' {
            flag_dash(s, i, f);
        } else if b == b':' {
            flag_colon(s, i, f);
        }
        i += 1;
    }
}

// ---------------------------------------------------------------------------------------------
// Comments

/// `/\*\s*#\s*source(Mapping)?URL=[\s\S]+?\*/` at `p` (a `/*`): its end.
fn match_hash_comment(s: &[u8], p: usize) -> Option<usize> {
    let mut j = p + 2;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if j >= s.len() || s[j] != b'#' {
        return None;
    }
    j += 1;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if !starts_at(s, j, b"source") {
        return None;
    }
    j += 6;
    if starts_at(s, j, b"Mapping") {
        j += 7;
    }
    if !starts_at(s, j, b"URL=") {
        return None;
    }
    j += 4;
    // `[\s\S]+?`: at least one character before the `*/`.
    if j >= s.len() {
        return None;
    }
    j += char_len(s, j);
    let close = find(s, j, b"*/")?;
    Some(close + 2)
}

/// One scan over the `/*` openers does both comment regexes: it collects every
/// `/\*\s*#\s*source(Mapping)?URL=[\s\S]+?\*/` (as ranges of `css`, appended at the end) and
/// drops every `/\*\s*[\s\S]*?\*/`. The two find their matches independently, as in Stencil:
/// a source-map comment can sit inside another comment or run past the first `*/`.
pub fn strip_comments(css: &[u8], hashes: &mut Vec<Range>) -> Option<Vec<u8>> {
    let mut e = Edit::new();
    let mut hash_from = 0;
    let mut comment_from = 0;
    let mut i = 0;
    while let Some(p) = find(css, i, b"/*") {
        if p >= hash_from {
            if let Some(end) = match_hash_comment(css, p) {
                hashes.push(Range { start: p, end });
                hash_from = end;
            }
        }
        if p >= comment_from {
            match find(css, p + 2, b"*/") {
                // No `*/` after this opener: no later comment or source-map comment closes.
                None => break,
                Some(close) => {
                    e.replace(css, p, close + 2, b"");
                    comment_from = close + 2;
                }
            }
        }
        i = p + 1;
    }
    e.finish(css)
}

// ---------------------------------------------------------------------------------------------
// insertPolyfillHostInCssText

/// `@supports\s+selector\s*\(\s*([^)]*)\s*\)` at `i`: (group 1, end).
fn match_supports(s: &[u8], i: usize) -> Option<(Range, usize)> {
    if !starts_at(s, i, b"@supports") {
        return None;
    }
    let mut j = i + 9;
    if ws_len(s, j) == 0 {
        return None;
    }
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if !starts_at(s, j, b"selector") {
        return None;
    }
    j += 8;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if j >= s.len() || s[j] != b'(' {
        return None;
    }
    j += 1;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    // `[^)]*` is greedy, so group 1 keeps the trailing whitespace and `\s*` matches nothing.
    let close = find_byte(s, j, b')')?;
    Some((Range { start: j, end: close }, close + 1))
}

/// The three `replace_selector` passes (`:host-context`, `:host`, `::slotted`) in one scan.
///
/// Each pass is `(^|[^@]|@(?!supports...))(SEL\b)` → `$1POLYFILL` (see StencilRS's
/// `replace_selector`): `SEL` not followed by `\w`, and not starting right where that same pass's
/// previous replacement ended. Merging is exact: the replacements hold no `:`, so a later pass
/// only ever matches original text, its `\b` sees `-` where the original had `:` (both non-word),
/// and "right where the previous replacement ended" means the same in both coordinates. A
/// `:host-context` the first pass skips falls through to the `:host` check, as in pass 2.
///
/// With `protect`, `@supports selector(...)` is folded in too: Stencil swaps each for a
/// `__supports_N__` placeholder, runs the passes and puts the groups back; here the group is
/// copied verbatim and the whitespace the placeholder dropped is dropped. Only valid when the
/// text holds no `__supports_` of its own (the caller checks).
///
/// Also fills `f` for the output: the flags of the input (the replaced spans hold none of the
/// literals) plus the polyfills written.
fn subs_pass(css: &[u8], protect: bool, f: &mut Flags) -> Option<Vec<u8>> {
    let mut e = Edit::new();
    let mut last_ctx = 0;
    let mut last_host = 0;
    let mut last_slot = 0;
    let len = css.len();
    let mut i = 0;
    let at = if protect { b'@' } else { b':' };
    while i < len {
        i = super::text::find_any3(css, i, b':', b'-', at);
        if i >= len {
            break;
        }
        let b = css[i];
        if b == b':' {
            flag_colon(css, i, f);
            if starts_at(css, i, b":host-context")
                && !word_at(css, i + 13)
                && !(i > 0 && last_ctx == i)
            {
                e.replace(css, i, i + 13, CONTEXT);
                f.context = true;
                last_ctx = i + 13;
                i += 13;
                continue;
            }
            if starts_at(css, i, b":host") && !word_at(css, i + 5) && !(i > 0 && last_host == i) {
                e.replace(css, i, i + 5, HOST);
                f.host = true;
                last_host = i + 5;
                i += 5;
                continue;
            }
            if starts_at(css, i, b"::slotted")
                && !word_at(css, i + 9)
                && !(i > 0 && last_slot == i)
            {
                e.replace(css, i, i + 9, SLOTTED);
                f.slotted = true;
                last_slot = i + 9;
                i += 9;
                continue;
            }
        } else if b == b'-' {
            flag_dash(css, i, f);
        } else if b == b'@' && protect {
            if let Some((group, end)) = match_supports(css, i) {
                let out = e.open(css, i);
                out.extend_from_slice(b"@supports selector(");
                out.extend_from_slice(&css[group.start..group.end]);
                out.push(b')');
                e.skip_to(end);
                scan_flags(&css[group.start..group.end], f);
                i = end;
                continue;
            }
        }
        i += 1;
    }
    e.finish(css)
}

/// `insertPolyfillHostInCssText`.
pub fn insert_polyfill_host(css: &[u8], f: &mut Flags) -> Option<Vec<u8>> {
    if find(css, 0, b"__supports_").is_none() {
        return subs_pass(css, true, f);
    }
    // The text names a placeholder itself: do Stencil's three steps, first occurrences and all.
    let mut groups: Vec<Range> = Vec::new();
    let mut e = Edit::new();
    let mut i = 0;
    while let Some(p) = find_byte(css, i, b'@') {
        if let Some((group, end)) = match_supports(css, p) {
            let out = e.open(css, p);
            out.extend_from_slice(b"@supports selector(__supports_");
            push_usize(out, groups.len());
            out.extend_from_slice(b"__)");
            e.skip_to(end);
            groups.push(group);
            i = end;
        } else {
            i = p + 1;
        }
    }
    let step1 = e.finish(css);
    let mut ignored = Flags::none();
    let mut cur: Vec<u8> = match &step1 {
        Some(v) => match subs_pass(v, false, &mut ignored) {
            Some(w) => w,
            None => v.clone(),
        },
        None => match subs_pass(css, false, &mut ignored) {
            Some(w) => w,
            None => css.to_vec(),
        },
    };
    let mut k = 0;
    while k < groups.len() {
        let mut ph = b"__supports_".to_vec();
        push_usize(&mut ph, k);
        ph.extend_from_slice(b"__");
        if let Some(p) = find(&cur, 0, &ph) {
            let mut next = Vec::with_capacity(cur.len() + 16);
            next.extend_from_slice(&cur[..p]);
            next.extend_from_slice(&css[groups[k].start..groups[k].end]);
            next.extend_from_slice(&cur[p + ph.len()..]);
            cur = next;
        }
        k += 1;
    }
    scan_flags(&cur, f);
    if cur.as_slice() == css {
        return None;
    }
    Some(cur)
}

// ---------------------------------------------------------------------------------------------
// convertColonRule / convertColonSlotted

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Colon {
    Host,
    Context,
    Slotted,
}

/// An entry of `convertColonSlotted`'s `selectors`.
pub struct Slotted {
    pub org: Vec<u8>,
    pub updated: Vec<u8>,
}

/// `\(((?:\([^)(]*\)|[^)(]*)+?)\)` after the `(` at `q - 1`: the `)` that ends group 2. The lazy
/// group stops at the first `)` outside a one-level `(...)`; a second level of parentheses
/// fails the whole optional group.
fn paren_group_end(s: &[u8], q: usize) -> Option<usize> {
    let mut i = q;
    while i < s.len() {
        let b = s[i];
        if b == b')' {
            return Some(i);
        }
        if b == b'(' {
            let mut j = i + 1;
            while j < s.len() && s[j] != b'(' && s[j] != b')' {
                j += 1;
            }
            if j < s.len() && s[j] == b')' {
                i = j + 1;
                continue;
            }
            return None;
        }
        i += 1;
    }
    None
}

/// `[^,{]*` from `i`.
fn suffix_end(s: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < s.len() && s[j] != b',' && s[j] != b'{' {
        j += 1;
    }
    j
}

/// `colonHostPartReplacer`: `host + part.replace("-shadowcsshost", "") + suffix`.
fn host_part(out: &mut Vec<u8>, part: &[u8], suffix: &[u8]) {
    out.extend_from_slice(HOST_NO_COMBINATOR);
    match find(part, 0, HOST) {
        Some(p) => {
            out.extend_from_slice(&part[..p]);
            out.extend_from_slice(&part[p + HOST.len()..]);
        }
        None => out.extend_from_slice(part),
    }
    out.extend_from_slice(suffix);
}

/// `colonHostContextPartReplacer`.
fn context_part(out: &mut Vec<u8>, part: &[u8], suffix: &[u8]) {
    if find(part, 0, HOST).is_some() {
        host_part(out, part, suffix);
        return;
    }
    out.extend_from_slice(HOST_NO_COMBINATOR);
    out.extend_from_slice(part);
    out.extend_from_slice(suffix);
    out.extend_from_slice(b", ");
    out.extend_from_slice(part);
    out.push(b' ');
    out.extend_from_slice(HOST_NO_COMBINATOR);
    out.extend_from_slice(suffix);
}

/// Group 2 split on `,`: each piece trimmed and replaced, stopping at the first empty one.
fn colon_parts(out: &mut Vec<u8>, group: &[u8], suffix: &[u8], kind: Colon) {
    let mut i = 0;
    let mut first = true;
    loop {
        let end = match find_byte(group, i, b',') {
            Some(c) => c,
            None => group.len(),
        };
        let p = trim(&group[i..end]);
        if p.is_empty() {
            break;
        }
        if !first {
            out.push(b',');
        }
        first = false;
        if kind == Colon::Host {
            host_part(out, p, suffix);
        } else {
            context_part(out, p, suffix);
        }
        if end == group.len() {
            break;
        }
        i = end + 1;
    }
}

/// `convertColonRule` (host, context) and `convertColonSlotted`: one global replace of
/// `(POLYFILL)(?:\(((?:\([^)(]*\)|[^)(]*)+?)\))?([^,{]*)` (flags `gim`). Sets `joined` when a
/// replacement put pieces side by side that were apart (the parenthesised forms), since that
/// can create a literal the flags did not see.
pub fn colon_pass(
    css: &[u8],
    kind: Colon,
    slot_class: &[u8],
    slotted: &mut Vec<Slotted>,
    joined: &mut bool,
) -> Option<Vec<u8>> {
    let lit = match kind {
        Colon::Host => HOST,
        Colon::Context => CONTEXT,
        Colon::Slotted => SLOTTED,
    };
    let len = css.len();
    let mut e = Edit::new();
    let mut i = 0;
    while let Some(p) = find_ci(css, i, lit) {
        let q = p + lit.len();
        let mut group = Range { start: q, end: q };
        let mut has_group = false;
        let mut suffix_start = q;
        if q < len && css[q] == b'(' {
            if let Some(close) = paren_group_end(css, q + 1) {
                group = Range {
                    start: q + 1,
                    end: close,
                };
                has_group = close > q + 1;
                suffix_start = close + 1;
            }
        }
        let end = suffix_end(css, suffix_start);
        let suffix = &css[suffix_start..end];
        let out = e.open(css, p);
        if !has_group {
            out.extend_from_slice(HOST_NO_COMBINATOR);
            out.extend_from_slice(suffix);
        } else if kind != Colon::Slotted {
            *joined = true;
            colon_parts(out, &css[group.start..group.end], suffix, kind);
        } else {
            *joined = true;
            let sel_start = out.len();
            out.extend_from_slice(slot_class);
            out.extend_from_slice(b" > ");
            out.extend_from_slice(trim(&css[group.start..group.end]));
            out.extend_from_slice(suffix);
            let prefix_start = match rfind_byte2(css, p, b'}', b',') {
                Some(k) => k + 1,
                None => 0,
            };
            if let Some(s) = slotted_entry(&css[prefix_start..p], &out[sel_start..]) {
                slotted.push(s);
            }
        }
        e.skip_to(end);
        i = end;
    }
    e.finish(css)
}

/// `orgSelector = trim(prefix + slotted)`, `addedSelector = trim(trimEnd(prefix) + trim(slotted))`:
/// an entry when they differ.
fn slotted_entry(prefix: &[u8], sel: &[u8]) -> Option<Slotted> {
    let mut joined = Vec::with_capacity(prefix.len() + sel.len());
    joined.extend_from_slice(prefix);
    joined.extend_from_slice(sel);
    let org = trim(&joined).to_vec();
    let mut joined2 = Vec::with_capacity(prefix.len() + sel.len());
    joined2.extend_from_slice(&prefix[..trim_end(prefix)]);
    joined2.extend_from_slice(trim(sel));
    let added = trim(&joined2);
    if org.as_slice() == added {
        return None;
    }
    let mut updated = Vec::with_capacity(added.len() + 2 + org.len());
    updated.extend_from_slice(added);
    updated.extend_from_slice(b", ");
    updated.extend_from_slice(&org);
    Some(Slotted { org, updated })
}

/// `convertShadowDOMSelectors`: `::shadow` then `::content` become a space. One scan: neither
/// can overlap the other, and a space cannot join text into a new one.
pub fn shadow_dom_pass(css: &[u8]) -> Option<Vec<u8>> {
    let mut e = Edit::new();
    let mut i = 0;
    while let Some(p) = find(css, i, b"::") {
        if starts_at(css, p, b"::shadow") {
            e.replace(css, p, p + 8, b" ");
            i = p + 8;
        } else if starts_at(css, p, b"::content") {
            e.replace(css, p, p + 9, b" ");
            i = p + 9;
        } else {
            i = p + 1;
        }
    }
    e.finish(css)
}

// ---------------------------------------------------------------------------------------------
// After scoping: `-shadowcsshost-no-combinator` and `>\s*\*\s+([^{, ]+)`

/// `>\s*\*\s+([^{, ]+)` at `i` (a `>`): group 1. `\s+` is greedy and gives characters back to
/// group 1 when what follows the whitespace cannot start it, down to keeping one.
fn match_star(s: &[u8], i: usize) -> Option<Range> {
    let len = s.len();
    let mut j = i + 1;
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    if j >= len || s[j] != b'*' {
        return None;
    }
    j += 1;
    let ws_start = j;
    if ws_len(s, j) == 0 {
        return None;
    }
    while ws_len(s, j) > 0 {
        j += ws_len(s, j);
    }
    let mut g = j;
    loop {
        if g < len && s[g] != b'{' && s[g] != b',' && s[g] != b' ' {
            let mut k = g;
            while k < len && s[k] != b'{' && s[k] != b',' && s[k] != b' ' {
                k += 1;
            }
            return Some(Range { start: g, end: k });
        }
        // Give one whitespace character back, keeping at least one for `\s+`.
        let w = super::text::ws_len_before(s, g);
        if g - w <= ws_start {
            return None;
        }
        g -= w;
    }
}

/// `css.replace(/-shadowcsshost-no-combinator/g, "." + hostScopeId)` then
/// `css.replace(/>\s*\*\s+([^{, ]+)/gm, " $1 ")`. One scan when `plain_host` (the host class
/// holds none of `{`, `,`, `>`, `*` or whitespace): then the replacement cannot change where a
/// star match starts or where its group ends, so replacing inside the group is the same.
pub fn host_star_pass(css: &[u8], host_class: &[u8], plain_host: bool) -> Option<Vec<u8>> {
    if !plain_host {
        let mut e = Edit::new();
        let mut i = 0;
        while let Some(p) = find(css, i, HOST_NO_COMBINATOR) {
            e.replace(css, p, p + HOST_NO_COMBINATOR.len(), host_class);
            i = p + HOST_NO_COMBINATOR.len();
        }
        return match e.finish(css) {
            Some(v) => match star_pass(&v, host_class, false) {
                Some(w) => Some(w),
                None => Some(v),
            },
            None => star_pass(css, host_class, false),
        };
    }
    star_pass(css, host_class, true)
}

fn star_pass(css: &[u8], host_class: &[u8], with_host: bool) -> Option<Vec<u8>> {
    let mut e = Edit::new();
    let len = css.len();
    let mut i = 0;
    let dash = if with_host { b'-' } else { b'>' };
    while i < len {
        i = super::text::find_any3(css, i, b'>', dash, b'>');
        if i >= len {
            break;
        }
        let b = css[i];
        if b == b'-' && with_host && starts_at(css, i, HOST_NO_COMBINATOR) {
            e.replace(css, i, i + HOST_NO_COMBINATOR.len(), host_class);
            i += HOST_NO_COMBINATOR.len();
            continue;
        }
        if b == b'>' {
            if let Some(g) = match_star(css, i) {
                let out = e.open(css, i);
                out.push(b' ');
                if with_host {
                    super::text::push_replaced(
                        out,
                        &css[g.start..g.end],
                        HOST_NO_COMBINATOR,
                        host_class,
                    );
                } else {
                    out.extend_from_slice(&css[g.start..g.end]);
                }
                out.push(b' ');
                e.skip_to(g.end);
                i = g.end;
                continue;
            }
        }
        i += 1;
    }
    e.finish(css)
}
