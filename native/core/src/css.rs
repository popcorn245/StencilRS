//! The CSS subset: a small stylesheet parser, selectors, and the computed style of a node
//! (a Taffy layout style plus the paint properties the native views take).
//!
//! Supported selectors: compounds of tag, `*`, `.class`, `#id`, `[attr]`, `[attr=v]` and `:host`,
//! joined by descendant (` `) or child (`>`) combinators. Anything else (pseudo-classes other than
//! `:host`, `+`, `~`, `::before`...) drops the rule and is reported once.

use std::collections::HashMap;
use std::rc::Rc;
use taffy::prelude::*;
use taffy::{Overflow, Point};

#[derive(Debug, Clone, Default)]
pub struct Compound {
    pub tag: Option<String>,
    pub id: Option<String>,
    pub classes: Vec<String>,
    pub attrs: Vec<(String, Option<String>)>,
    pub host: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comb {
    Descendant,
    Child,
}

/// Rightmost compound last; `parts[i].0` is the combinator between `parts[i-1]` and `parts[i]`.
#[derive(Debug, Clone)]
pub struct Selector {
    pub parts: Vec<(Comb, Compound)>,
    pub spec: u32,
}

#[derive(Debug, Clone)]
pub struct Rule {
    pub sel: Selector,
    pub decls: Rc<Vec<(String, String)>>,
    pub order: u32,
}

#[derive(Debug, Default)]
pub struct Sheet {
    pub rules: Vec<Rule>,
    /// Rules whose rightmost compound is `:host` (with or without more).
    pub host_rules: Vec<Rule>,
    pub dropped: Vec<String>,
}

pub fn parse_sheet(css: &str) -> Sheet {
    let css = strip_comments(css);
    let mut sheet = Sheet::default();
    let mut order = 0;
    let mut rest = css.as_str();
    while let Some(open) = rest.find('{') {
        let prelude = rest[..open].trim();
        // A nested block (`@media`) is skipped whole.
        let close = match_brace(rest, open);
        let body = &rest[open + 1..close.saturating_sub(0).min(rest.len())];
        rest = if close < rest.len() {
            &rest[close + 1..]
        } else {
            ""
        };
        if prelude.starts_with('@') {
            sheet.dropped.push(prelude.to_owned());
            continue;
        }
        let decls = Rc::new(parse_decls(body));
        for sel in prelude.split(',') {
            let sel = sel.trim();
            match parse_selector(sel) {
                Some(s) => {
                    let rule = Rule {
                        sel: s,
                        decls: decls.clone(),
                        order,
                    };
                    order += 1;
                    if rule.sel.parts.len() == 1 && rule.sel.parts[0].1.host {
                        sheet.host_rules.push(rule);
                    } else {
                        sheet.rules.push(rule);
                    }
                }
                None => sheet.dropped.push(sel.to_owned()),
            }
        }
    }
    sheet
}

fn strip_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(i) = rest.find("/*") {
        out.push_str(&rest[..i]);
        rest = rest[i..].find("*/").map_or("", |e| &rest[i + e + 2..]);
    }
    out.push_str(rest);
    out
}

fn match_brace(s: &str, open: usize) -> usize {
    let mut depth = 0;
    for (i, c) in s[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return open + i;
                }
            }
            _ => {}
        }
    }
    s.len()
}

pub fn parse_decls(body: &str) -> Vec<(String, String)> {
    body.split(';')
        .filter_map(|d| {
            let (k, v) = d.split_once(':')?;
            let k = k.trim();
            let v = v.trim().trim_end_matches("!important").trim();
            (!k.is_empty()).then(|| {
                (
                    if k.starts_with("--") {
                        k.to_owned()
                    } else {
                        k.to_ascii_lowercase()
                    },
                    v.to_owned(),
                )
            })
        })
        .collect()
}

fn parse_selector(s: &str) -> Option<Selector> {
    let mut parts = Vec::new();
    let mut comb = Comb::Descendant;
    let mut spec = 0;
    for tok in s.replace('>', " > ").split_whitespace() {
        if tok == ">" {
            comb = Comb::Child;
            continue;
        }
        let c = parse_compound(tok, &mut spec)?;
        parts.push((comb, c));
        comb = Comb::Descendant;
    }
    (!parts.is_empty()).then_some(Selector { parts, spec })
}

fn parse_compound(tok: &str, spec: &mut u32) -> Option<Compound> {
    let mut c = Compound::default();
    let b = tok.as_bytes();
    let mut i = 0;
    let ident = |i: &mut usize| {
        let s = *i;
        while *i < b.len() && (b[*i].is_ascii_alphanumeric() || b[*i] == b'-' || b[*i] == b'_') {
            *i += 1;
        }
        tok[s..*i].to_owned()
    };
    while i < b.len() {
        match b[i] {
            b'*' => i += 1,
            b'.' => {
                i += 1;
                c.classes.push(ident(&mut i));
                *spec += 100;
            }
            b'#' => {
                i += 1;
                c.id = Some(ident(&mut i));
                *spec += 10_000;
            }
            b'[' => {
                let end = tok[i..].find(']')? + i;
                let inner = &tok[i + 1..end];
                c.attrs.push(match inner.split_once('=') {
                    Some((k, v)) => (
                        k.to_owned(),
                        Some(v.trim_matches(|q| q == '"' || q == '\'').to_owned()),
                    ),
                    None => (inner.to_owned(), None),
                });
                *spec += 100;
                i = end + 1;
            }
            b':' => {
                if tok[i..].starts_with(":host") && tok.len() == i + 5 {
                    c.host = true;
                    *spec += 100;
                    i += 5;
                } else {
                    return None;
                }
            }
            _ if b[i].is_ascii_alphabetic() => {
                c.tag = Some(ident(&mut i).to_ascii_lowercase());
                *spec += 1;
            }
            _ => return None,
        }
    }
    Some(c)
}

// ---------------------------------------------------------------------------------------------
// Computed style

pub type Vars = Rc<HashMap<String, String>>;

#[derive(Debug, Clone, PartialEq)]
pub struct Paint {
    pub bg: u32,
    pub color: u32,
    pub font_size: f32,
    pub font_weight: u16,
    pub line_height: f32,
    pub text_align: u8,
    pub radius: f32,
    pub border_width: f32,
    pub border_color: u32,
    pub opacity: f32,
}

impl Default for Paint {
    fn default() -> Self {
        Paint {
            bg: 0,
            color: 0xff00_0000,
            font_size: 16.0,
            font_weight: 400,
            line_height: 0.0,
            text_align: 0,
            radius: 0.0,
            border_width: 0.0,
            border_color: 0xff00_0000,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Computed {
    pub layout: Style,
    pub paint: Paint,
    pub vars: Vars,
    pub scroll: bool,
}

impl Computed {
    pub fn root() -> Self {
        Computed {
            layout: Style {
                display: Display::Flex,
                flex_direction: FlexDirection::Column,
                ..Style::default()
            },
            paint: Paint::default(),
            vars: Rc::default(),
            scroll: false,
        }
    }

    /// The starting style of a child of `parent`: inherited properties, and the tag's defaults.
    pub fn inherit(parent: &Computed, tag: &str) -> Self {
        let p = &parent.paint;
        let mut paint = Paint {
            color: p.color,
            font_size: p.font_size,
            font_weight: p.font_weight,
            line_height: p.line_height,
            text_align: p.text_align,
            ..Paint::default()
        };
        let mut layout = Style {
            display: Display::Block,
            ..Style::default()
        };
        match tag {
            "h1" => (paint.font_size, paint.font_weight) = (32.0, 700),
            "h2" => (paint.font_size, paint.font_weight) = (24.0, 700),
            "h3" => (paint.font_size, paint.font_weight) = (18.72, 700),
            "b" | "strong" | "th" => paint.font_weight = 700,
            "p" => {
                layout.margin = Rect {
                    top: length(16.0_f32),
                    bottom: length(16.0_f32),
                    left: zero(),
                    right: zero(),
                }
            }
            "button" => layout.display = Display::Flex,
            _ => {}
        }
        Computed {
            layout,
            paint,
            vars: parent.vars.clone(),
            scroll: false,
        }
    }

    pub fn apply(&mut self, decls: &[(String, String)]) {
        // Custom properties first, so a `var()` in the same block sees them.
        if decls.iter().any(|(k, _)| k.starts_with("--")) {
            let vars = Rc::make_mut(&mut self.vars);
            for (k, v) in decls.iter().filter(|(k, _)| k.starts_with("--")) {
                vars.insert(k.clone(), v.clone());
            }
        }
        for (k, v) in decls {
            if k.starts_with("--") {
                continue;
            }
            let v = if v.contains("var(") {
                resolve_vars(v, &self.vars)
            } else {
                v.clone()
            };
            self.set(k, &v);
        }
    }

    fn set(&mut self, k: &str, v: &str) {
        let fs = self.paint.font_size;
        let l = &mut self.layout;
        let vals: Vec<&str> = v.split_whitespace().collect();
        match k {
            "display" => {
                l.display = match v {
                    "flex" | "inline-flex" => Display::Flex,
                    "grid" | "inline-grid" => Display::Grid,
                    "none" => Display::None,
                    _ => Display::Block,
                }
            }
            "position" => {
                l.position = if v == "absolute" || v == "fixed" {
                    Position::Absolute
                } else {
                    Position::Relative
                }
            }
            "flex-direction" => {
                l.flex_direction = match v {
                    "row" => FlexDirection::Row,
                    "row-reverse" => FlexDirection::RowReverse,
                    "column-reverse" => FlexDirection::ColumnReverse,
                    _ => FlexDirection::Column,
                }
            }
            "flex-wrap" => {
                l.flex_wrap = if v == "wrap" {
                    FlexWrap::Wrap
                } else {
                    FlexWrap::NoWrap
                }
            }
            "flex-grow" => l.flex_grow = v.parse().unwrap_or(0.0),
            "flex-shrink" => l.flex_shrink = v.parse().unwrap_or(1.0),
            "flex-basis" => l.flex_basis = dim(v, fs),
            "flex" => match vals.as_slice() {
                ["none"] => {
                    (l.flex_grow, l.flex_shrink, l.flex_basis) = (0.0, 0.0, Dimension::auto())
                }
                ["auto"] => {
                    (l.flex_grow, l.flex_shrink, l.flex_basis) = (1.0, 1.0, Dimension::auto())
                }
                [g] => {
                    (l.flex_grow, l.flex_shrink, l.flex_basis) =
                        (g.parse().unwrap_or(0.0), 1.0, Dimension::length(0.0))
                }
                [g, s] => {
                    (l.flex_grow, l.flex_shrink, l.flex_basis) = (
                        g.parse().unwrap_or(0.0),
                        s.parse().unwrap_or(1.0),
                        Dimension::length(0.0),
                    )
                }
                [g, s, b, ..] => {
                    (l.flex_grow, l.flex_shrink, l.flex_basis) = (
                        g.parse().unwrap_or(0.0),
                        s.parse().unwrap_or(1.0),
                        dim(b, fs),
                    )
                }
                _ => {}
            },
            "justify-content" => l.justify_content = align_content(v),
            "align-content" => l.align_content = align_content(v),
            "align-items" => l.align_items = align_items(v),
            "align-self" => l.align_self = align_items(v),
            "gap" => {
                let r = lp(vals.first().copied().unwrap_or("0"), fs);
                let c = vals.get(1).map_or(r, |c| lp(c, fs));
                l.gap = Size {
                    width: c,
                    height: r,
                };
            }
            "row-gap" => l.gap.height = lp(v, fs),
            "column-gap" => l.gap.width = lp(v, fs),
            "width" => l.size.width = dim(v, fs),
            "height" => l.size.height = dim(v, fs),
            "min-width" => l.min_size.width = dim(v, fs),
            "min-height" => l.min_size.height = dim(v, fs),
            "max-width" => l.max_size.width = dim(v, fs),
            "max-height" => l.max_size.height = dim(v, fs),
            "aspect-ratio" => {
                l.aspect_ratio = v.split_once('/').map_or(v.parse().ok(), |(a, b)| {
                    Some(a.trim().parse::<f32>().ok()? / b.trim().parse::<f32>().ok()?)
                })
            }
            "padding" => l.padding = four(&vals, |s| lp(s, fs)),
            "padding-top" => l.padding.top = lp(v, fs),
            "padding-right" => l.padding.right = lp(v, fs),
            "padding-bottom" => l.padding.bottom = lp(v, fs),
            "padding-left" => l.padding.left = lp(v, fs),
            "padding-inline" => (l.padding.left, l.padding.right) = (lp(v, fs), lp(v, fs)),
            "padding-block" => (l.padding.top, l.padding.bottom) = (lp(v, fs), lp(v, fs)),
            "margin" => l.margin = four(&vals, |s| lpa(s, fs)),
            "margin-top" => l.margin.top = lpa(v, fs),
            "margin-right" => l.margin.right = lpa(v, fs),
            "margin-bottom" => l.margin.bottom = lpa(v, fs),
            "margin-left" => l.margin.left = lpa(v, fs),
            "inset" => l.inset = four(&vals, |s| lpa(s, fs)),
            "top" => l.inset.top = lpa(v, fs),
            "right" => l.inset.right = lpa(v, fs),
            "bottom" => l.inset.bottom = lpa(v, fs),
            "left" => l.inset.left = lpa(v, fs),
            "box-sizing" => {
                l.box_sizing = if v == "content-box" {
                    taffy::BoxSizing::ContentBox
                } else {
                    taffy::BoxSizing::BorderBox
                }
            }
            "overflow" | "overflow-y" => {
                let o = match v {
                    "scroll" | "auto" => Overflow::Scroll,
                    "hidden" | "clip" => Overflow::Hidden,
                    _ => Overflow::Visible,
                };
                self.scroll = o == Overflow::Scroll;
                l.overflow = Point {
                    x: if k == "overflow" { o } else { l.overflow.x },
                    y: o,
                };
            }
            "border" => {
                for t in &vals {
                    if let Some(w) = px(t, fs) {
                        self.paint.border_width = w;
                    } else if let Some(c) = color(t) {
                        self.paint.border_color = c;
                    }
                }
                let w = self.paint.border_width;
                l.border = Rect {
                    left: length(w),
                    right: length(w),
                    top: length(w),
                    bottom: length(w),
                };
            }
            "border-width" => {
                let w = px(v, fs).unwrap_or(0.0);
                self.paint.border_width = w;
                l.border = Rect {
                    left: length(w),
                    right: length(w),
                    top: length(w),
                    bottom: length(w),
                };
            }
            "border-color" => self.paint.border_color = color(v).unwrap_or(self.paint.border_color),
            "border-radius" => {
                self.paint.radius = vals.first().and_then(|s| px(s, fs)).unwrap_or(0.0)
            }
            "background" | "background-color" => self.paint.bg = color(v).unwrap_or(0),
            "color" => self.paint.color = color(v).unwrap_or(self.paint.color),
            "opacity" => self.paint.opacity = v.parse().unwrap_or(1.0),
            "font-size" => self.paint.font_size = px(v, fs).unwrap_or(fs),
            "font-weight" => {
                self.paint.font_weight = match v {
                    "bold" | "bolder" => 700,
                    "normal" => 400,
                    "lighter" => 300,
                    n => n.parse().unwrap_or(400),
                }
            }
            "line-height" => {
                self.paint.line_height = v
                    .parse::<f32>()
                    .map(|m| m * fs)
                    .ok()
                    .or_else(|| px(v, fs))
                    .unwrap_or(0.0)
            }
            "text-align" => {
                self.paint.text_align = match v {
                    "center" => 1,
                    "right" | "end" => 2,
                    _ => 0,
                }
            }
            "grid-template-columns" => l.grid_template_columns = tracks(v, fs),
            "grid-template-rows" => l.grid_template_rows = tracks(v, fs),
            _ => {}
        }
    }
}

fn resolve_vars(v: &str, vars: &HashMap<String, String>) -> String {
    let mut out = v.to_owned();
    for _ in 0..8 {
        let Some(i) = out.find("var(") else { break };
        let mut depth = 0;
        let mut end = out.len();
        for (j, c) in out[i..].char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        end = i + j;
                        break;
                    }
                }
                _ => {}
            }
        }
        let inner = &out[i + 4..end];
        let (name, fallback) = inner
            .split_once(',')
            .map_or((inner.trim(), ""), |(n, f)| (n.trim(), f.trim()));
        let val = vars
            .get(name)
            .cloned()
            .unwrap_or_else(|| fallback.to_owned());
        out = format!("{}{}{}", &out[..i], val, &out[(end + 1).min(out.len())..]);
    }
    out
}

fn four<T: Copy>(vals: &[&str], f: impl Fn(&str) -> T) -> Rect<T> {
    let v: Vec<T> = vals.iter().map(|s| f(s)).collect();
    match v.len() {
        0 => Rect {
            top: f("0"),
            right: f("0"),
            bottom: f("0"),
            left: f("0"),
        },
        1 => Rect {
            top: v[0],
            right: v[0],
            bottom: v[0],
            left: v[0],
        },
        2 => Rect {
            top: v[0],
            right: v[1],
            bottom: v[0],
            left: v[1],
        },
        3 => Rect {
            top: v[0],
            right: v[1],
            bottom: v[2],
            left: v[1],
        },
        _ => Rect {
            top: v[0],
            right: v[1],
            bottom: v[2],
            left: v[3],
        },
    }
}

/// A length in CSS px. `em` is the node's font size; `rem` is 16.
pub fn px(s: &str, fs: f32) -> Option<f32> {
    let s = s.trim();
    if let Some(n) = s.strip_suffix("px") {
        n.parse().ok()
    } else if let Some(n) = s.strip_suffix("rem") {
        n.parse::<f32>().ok().map(|n| n * 16.0)
    } else if let Some(n) = s.strip_suffix("em") {
        n.parse::<f32>().ok().map(|n| n * fs)
    } else if s == "0" {
        Some(0.0)
    } else {
        None
    }
}

fn pct(s: &str) -> Option<f32> {
    s.trim()
        .strip_suffix('%')?
        .parse::<f32>()
        .ok()
        .map(|p| p / 100.0)
}

fn dim(s: &str, fs: f32) -> Dimension {
    px(s, fs)
        .map(Dimension::length)
        .or_else(|| pct(s).map(Dimension::percent))
        .unwrap_or(Dimension::auto())
}
fn lp(s: &str, fs: f32) -> LengthPercentage {
    px(s, fs)
        .map(LengthPercentage::length)
        .or_else(|| pct(s).map(LengthPercentage::percent))
        .unwrap_or(LengthPercentage::length(0.0))
}
fn lpa(s: &str, fs: f32) -> LengthPercentageAuto {
    px(s, fs)
        .map(LengthPercentageAuto::length)
        .or_else(|| pct(s).map(LengthPercentageAuto::percent))
        .unwrap_or(LengthPercentageAuto::auto())
}

fn tracks(v: &str, fs: f32) -> Vec<GridTemplateComponent<String>> {
    let mut out = Vec::new();
    let mut push = |t: &str| {
        if let Some(f) = t.strip_suffix("fr").and_then(|n| n.parse::<f32>().ok()) {
            out.push(GridTemplateComponent::Single(fr(f)));
        } else if let Some(p) = px(t, fs) {
            out.push(GridTemplateComponent::Single(length(p)));
        } else if t == "auto" {
            out.push(GridTemplateComponent::Single(auto()));
        }
    };
    // `repeat(n, x)` is expanded.
    if let Some(inner) = v
        .trim()
        .strip_prefix("repeat(")
        .and_then(|r| r.strip_suffix(')'))
    {
        if let Some((n, t)) = inner.split_once(',') {
            for _ in 0..n.trim().parse::<usize>().unwrap_or(0) {
                push(t.trim());
            }
        }
    } else {
        for t in v.split_whitespace() {
            push(t);
        }
    }
    out
}

fn align_items(v: &str) -> Option<AlignItems> {
    Some(match v {
        "flex-start" | "start" => AlignItems::FlexStart,
        "flex-end" | "end" => AlignItems::FlexEnd,
        "center" => AlignItems::Center,
        "baseline" => AlignItems::Baseline,
        "stretch" => AlignItems::Stretch,
        _ => return None,
    })
}

fn align_content(v: &str) -> Option<AlignContent> {
    Some(match v {
        "flex-start" | "start" => AlignContent::FlexStart,
        "flex-end" | "end" => AlignContent::FlexEnd,
        "center" => AlignContent::Center,
        "space-between" => AlignContent::SpaceBetween,
        "space-around" => AlignContent::SpaceAround,
        "space-evenly" => AlignContent::SpaceEvenly,
        "stretch" => AlignContent::Stretch,
        _ => return None,
    })
}

/// A color as ARGB.
pub fn color(s: &str) -> Option<u32> {
    let s = s.trim();
    if let Some(h) = s.strip_prefix('#') {
        let n = u32::from_str_radix(h, 16).ok()?;
        return Some(match h.len() {
            3 => {
                0xff00_0000
                    | ((n >> 8 & 0xf) * 0x11) << 16
                    | ((n >> 4 & 0xf) * 0x11) << 8
                    | (n & 0xf) * 0x11
            }
            6 => 0xff00_0000 | n,
            8 => (n & 0xff) << 24 | n >> 8,
            _ => return None,
        });
    }
    if let Some(inner) = s
        .strip_prefix("rgba(")
        .or_else(|| s.strip_prefix("rgb("))
        .and_then(|r| r.strip_suffix(')'))
    {
        let p: Vec<f32> = inner
            .split([',', ' ', '/'])
            .filter(|x| !x.is_empty())
            .filter_map(|x| x.trim().parse().ok())
            .collect();
        if p.len() < 3 {
            return None;
        }
        let a = p.get(3).copied().unwrap_or(1.0);
        return Some(
            ((a * 255.0) as u32) << 24 | (p[0] as u32) << 16 | (p[1] as u32) << 8 | p[2] as u32,
        );
    }
    Some(match s {
        "transparent" => 0,
        "white" => 0xffff_ffff,
        "black" => 0xff00_0000,
        "red" => 0xffff_0000,
        "green" => 0xff00_8000,
        "blue" => 0xff00_00ff,
        "gray" | "grey" => 0xff80_8080,
        "lightgray" | "lightgrey" => 0xffd3_d3d3,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sheet_and_values() {
        let s = parse_sheet(
            ":host { display: flex; } .a > b.c, x[y=z] { color: #f00 } a:hover { color: red } @media (x) { .q { color: red } }",
        );
        assert_eq!(s.host_rules.len(), 1);
        assert_eq!(s.rules.len(), 2);
        assert_eq!(s.rules[0].sel.parts[1].0, Comb::Child);
        assert_eq!(s.dropped.len(), 2);
        assert_eq!(color("#f00"), Some(0xffff0000));
        assert_eq!(color("rgba(0, 0, 0, 0.5)"), Some(0x7f000000));
        let mut c = Computed::root();
        c.apply(&parse_decls(
            "--pad: 12px; padding: var(--pad) 4px; font-size: 2em",
        ));
        assert_eq!(c.layout.padding.left, LengthPercentage::length(4.0));
        assert_eq!(c.layout.padding.top, LengthPercentage::length(12.0));
        assert_eq!(c.paint.font_size, 32.0);
    }
}
