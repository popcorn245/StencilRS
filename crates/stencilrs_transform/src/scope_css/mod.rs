//! Stencil's `scopeCss` (`src/utils/shadow-css.ts`), byte for byte, as the Rust control for the
//! Rattle port: the same output as StencilRS's `scope_css` (4fc8dc8) on every input, with fewer
//! passes over the stylesheet and no regex engine. Bytes in, one `Vec<u8>` out per pass, plain
//! loops; every hand matcher names the JS regex it replaces. Ported from the stencil-rattle
//! experiment (issue #389), replacing the regex-based version.
//!
//! Passes over the stylesheet, in order (each skipped when it would change nothing):
//! 1. comments: strip + collect source-map comments in one scan of the `/*` openers;
//! 2. (runtime only) `/*!@___N___*/` before each selector;
//! 3. `@supports selector(...)` protection + `:host-context`/`:host`/`::slotted` → polyfills,
//!    one scan that also records which polyfill literals the text holds;
//! 4-6. the colon-rule conversions for host, context and slotted, each only if its literal is
//!    there;
//! 7. `::shadow`/`::content`, only if there;
//! 8. scoping: rules read straight off the text (bodies are slices), one output buffer;
//! 9. `-shadowcsshost-no-combinator` → host class and the `> * x` fix-up, one scan;
//! then trim, source-map comments, runtime comments (one forward pass), `::slotted` fix-ups,
//! and `expandPartSelectors` (skipped when it cannot change anything).

mod finish;
mod matcher;
mod rules;
mod selector;
mod stages;
mod text;

use stages::{Colon, Flags, Slotted};
use text::{HOST_NO_COMBINATOR, Range, find, push_replaced, trim_end, trim_start, ws_len};

/// CSS that Stencil's `scopeCss` throws on: a scopable at-rule whose body is a stray
/// `%BLOCK%`, or a scope id the scope matcher cannot compile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeCssError(pub String);

impl std::fmt::Display for ScopeCssError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ScopeCssError {}

/// The byte-level failure, before it becomes a [`ScopeCssError`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Failure {
    pub reason: &'static str,
}

pub(crate) fn stray_block() -> Failure {
    Failure {
        reason: "stray %BLOCK% in the stylesheet",
    }
}

/// The text a pass reads: the caller's input until a pass first changes it.
struct Text<'a> {
    input: &'a [u8],
    owned: Vec<u8>,
    is_owned: bool,
}

impl<'a> Text<'a> {
    fn get(&self) -> &[u8] {
        if self.is_owned { &self.owned } else { self.input }
    }

    fn set(&mut self, v: Vec<u8>) {
        self.owned = v;
        self.is_owned = true;
    }

    fn set_if(&mut self, v: Option<Vec<u8>>) -> bool {
        match v {
            Some(v) => {
                self.set(v);
                true
            }
            None => false,
        }
    }
}

fn with_suffix(id: &[u8], dot: bool, suffix: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(id.len() + 3);
    if dot {
        v.push(b'.');
    }
    v.extend_from_slice(id);
    v.extend_from_slice(suffix);
    v
}

/// No byte that could move a `> * x` match if it appeared in the host class.
fn is_plain(class: &[u8]) -> bool {
    let mut i = 0;
    while i < class.len() {
        let b = class[i];
        if b == b'{' || b == b',' || b == b'>' || b == b'*' || ws_len(class, i) > 0 {
            return false;
        }
        i += 1;
    }
    true
}

/// Runs the colon pass `kind`; after a replacement that joined pieces, re-reads the flags.
fn colon_stage(cur: &mut Text, kind: Colon, slot_class: &[u8], slotted: &mut Vec<Slotted>, f: &mut Flags) {
    let mut joined = false;
    let v = stages::colon_pass(cur.get(), kind, slot_class, slotted, &mut joined);
    if cur.set_if(v) && joined {
        *f = Flags::none();
        stages::scan_flags(cur.get(), f);
    }
}

/// Stencil's `scopeCss(cssText, scopeId, commentOriginalSelector)`. The compiler passes
/// `false`; the runtime passes `true` for shadow components it has to scope instead.
pub fn scope_css(css: &str, scope_id: &str, comment_original_selector: bool) -> Result<String, ScopeCssError> {
    let out = scope_css_bytes(css.as_bytes(), scope_id.as_bytes(), comment_original_selector)
        .map_err(|e| ScopeCssError(e.reason.to_string()))?;
    // Every pass copies whole input slices split at ASCII bytes, or ASCII literals, so the
    // output stays UTF-8; checked anyway, since it is cheap next to the passes.
    String::from_utf8(out).map_err(|e| ScopeCssError(e.to_string()))
}

fn scope_css_bytes(css: &[u8], scope_id: &[u8], comment: bool) -> Result<Vec<u8>, Failure> {
    let host_class = with_suffix(scope_id, true, b"-h");
    let slot_class = with_suffix(scope_id, true, b"-s");
    let mut cur = Text {
        input: css,
        owned: Vec::new(),
        is_owned: false,
    };

    // 1. Comments.
    let mut hashes: Vec<Range> = Vec::new();
    cur.set_if(stages::strip_comments(css, &mut hashes));

    // 2. Original-selector comments (runtime).
    let mut org = finish::Comments::new();
    if comment {
        let mut out = Vec::with_capacity(cur.get().len() + cur.get().len() / 4 + 16);
        finish::comment_rules(cur.get(), &mut org, &mut out)?;
        cur.set(out);
    }

    // 3. Polyfills, and which literals the later passes will find.
    let mut f = Flags::none();
    let v = stages::insert_polyfill_host(cur.get(), &mut f);
    cur.set_if(v);

    // 4-6. Colon rules.
    let mut slotted: Vec<Slotted> = Vec::new();
    if f.host {
        colon_stage(&mut cur, Colon::Host, &slot_class, &mut slotted, &mut f);
    }
    if f.context {
        colon_stage(&mut cur, Colon::Context, &slot_class, &mut slotted, &mut f);
    }
    if f.slotted {
        colon_stage(&mut cur, Colon::Slotted, &slot_class, &mut slotted, &mut f);
    }

    // 7. `::shadow`, `::content`.
    if f.shadow_dom {
        let v = stages::shadow_dom_pass(cur.get());
        cur.set_if(v);
    }

    // 8. Scoping.
    if !scope_id.is_empty() {
        let sc = selector::Scope::new(scope_id, &host_class, &slot_class);
        let mut scratch = selector::Scratch::new();
        let len = cur.get().len();
        let mut out = Vec::with_capacity(len + len / 2 + 16);
        selector::scope_rules(cur.get(), &sc, &mut scratch, &mut out)?;
        cur.set(out);
    }

    // 9. Host class and `> * x`.
    let v = stages::host_star_pass(cur.get(), &host_class, is_plain(&host_class));
    cur.set_if(v);

    let mut k = 0;
    while k < slotted.len() {
        let s = &mut slotted[k];
        if find(&s.org, 0, HOST_NO_COMBINATOR).is_some() {
            let mut v = Vec::with_capacity(s.org.len());
            push_replaced(&mut v, &s.org, HOST_NO_COMBINATOR, &host_class);
            s.org = v;
        }
        if find(&s.updated, 0, HOST_NO_COMBINATOR).is_some() {
            let mut v = Vec::with_capacity(s.updated.len());
            push_replaced(&mut v, &s.updated, HOST_NO_COMBINATOR, &host_class);
            s.updated = v;
        }
        k += 1;
    }

    // Trim, then the source-map comments on their own lines.
    let body = cur.get();
    let start = trim_start(body);
    let end = if start == body.len() { start } else { trim_end(body) };
    let mut result: Vec<u8>;
    if hashes.is_empty() && cur.is_owned {
        result = std::mem::take(&mut cur.owned);
        result.truncate(end);
        if start > 0 {
            result.drain(..start);
        }
    } else {
        let mut extra = 0;
        let mut h = 0;
        while h < hashes.len() {
            extra += hashes[h].end - hashes[h].start + 1;
            h += 1;
        }
        result = Vec::with_capacity(end - start + extra);
        result.extend_from_slice(&body[start..end]);
        h = 0;
        while h < hashes.len() {
            result.push(b'\n');
            result.extend_from_slice(&css[hashes[h].start..hashes[h].end]);
            h += 1;
        }
    }

    if comment {
        result = finish::restore_comments(&result, &org);
    }
    let mut k = 0;
    while k < slotted.len() {
        if let Some(v) = finish::replace_slotted(&result, &slotted[k]) {
            result = v;
        }
        k += 1;
    }
    if finish::can_skip_expand(&result) {
        return Ok(result);
    }
    let mut out = Vec::with_capacity(result.len() + 64);
    finish::expand_rules(&result, &mut out);
    Ok(out)
}

/// Stencil's `getScopeId`: `sc-` + tag, plus `-mode` for a named mode.
pub fn scope_id(tag: &str, mode: Option<&str>) -> String {
    match mode {
        Some(m) if !m.is_empty() && m != "$" => format!("sc-{tag}-{m}"),
        _ => format!("sc-{tag}"),
    }
}
