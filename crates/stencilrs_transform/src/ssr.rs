//! Compiled render functions for the string renderer (`runtime-string.js`, option `ssr_render`).
//!
//! For a component whose `render()` is leaf markup, the stencilrs output gets a second method, `__ssr()`, that does what the
//! string renderer does with that template at request time (parse it, number its nodes, claim a number for each text, splice
//! the texts in) with the work done here instead: the static markup and the claim numbers around it are string constants,
//! and a render is the values read once, a check that every one is plain text, and a few concatenations. The runtime calls it
//! in place of `render()` (`renderComponent` in `runtime-string.js`) and falls back to `render()`'s own path whenever it
//! does not apply, so this module only has to be right about what it writes, and to say nothing about the rest:
//!
//! - Only templates in the shape below are written. Anything else (a component or custom element in the markup, an
//!   attribute, class, style, ref or spread part, a `<slot>`, `<Host>`, an svg, a table, an entity, a comment, a tag the
//!   runtime's parser treats specially) leaves the component with `render()` alone.
//! - `render()` must be a `return <jsx>` that is its last statement, after nothing but variable declarations without JSX.
//!   The values are read once, in the order `render()` would: when one is not text (a template, a list, a vnode, an object,
//!   a function) the method returns the very `t(template, values)` `render()` would have, and the runtime goes on with that.
//!   So conditionals and `.map` lists run through the runtime unchanged.
//! - Text parts take a claim number each when their value is not null, undefined or a boolean, in part order; a number,
//!   a string and its escaping come out as the runtime writes them (`escText`).
//!
//! Byte parity with the runtime's own path is tested in `test/ssr-compiled.test.js`, which renders a corpus both ways.

use crate::codegen::json;

/// A part of a template, as `fine.rs` made it (`[mark, type, name]` in the output).
#[derive(Clone, Debug)]
pub struct Part {
    pub mark: usize,
    pub ty: u8,
    pub name: Option<String>,
    /// An event handler written inline (`onClick={() => ...}`): known to be a function, so it need not be created to be counted.
    pub fn_literal: bool,
}

/// A template `fine.rs` finished: what `__rs_t(__rs_tmpl<index>, [values])` was made of.
#[derive(Clone, Debug)]
pub struct Finished {
    pub index: usize,
    pub html: String,
    pub parts: Vec<Part>,
    pub values: Vec<String>,
    pub has_host: bool,
    pub has_key: bool,
    pub svg: bool,
}

const NODE: u8 = 0;
const EVENT: u8 = 2;

/// The elements a compiled template may hold: plain flow and phrasing content whose parse and serialization have no quirks
/// (`runtime-string.js`'s `PLAIN` less everything with a rule of its own: forms, media, tables, `<pre>`...).
const TAGS: [&str; 33] = [
    "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "button", "a", "label", "section", "header", "footer", "main", "nav",
    "article", "aside", "strong", "em", "b", "i", "small", "code", "br", "hr", "img", "blockquote", "figure",
];
const VOID: [&str; 3] = ["br", "hr", "img"];
/// Opening one of these closes an open `<p>` in the HTML parser, which the runtime sends to its fallback.
const CLOSES_P: [&str; 30] = [
    "address", "article", "aside", "blockquote", "details", "dialog", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header",
    "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "ul",
];

/// The events written as `on<Name>`, and the type the runtime's `eventType` makes of each (all of them are in its `WINDOW_ON`, so
/// the type is the name in lower case). `test/ssr-compiled.test.js` checks this table against the runtime.
const EVENTS: [(&str, &str); 20] = [
    ("onClick", "click"),
    ("onDblClick", "dblclick"),
    ("onInput", "input"),
    ("onChange", "change"),
    ("onSubmit", "submit"),
    ("onFocus", "focus"),
    ("onBlur", "blur"),
    ("onKeyDown", "keydown"),
    ("onKeyUp", "keyup"),
    ("onKeyPress", "keypress"),
    ("onMouseDown", "mousedown"),
    ("onMouseUp", "mouseup"),
    ("onMouseEnter", "mouseenter"),
    ("onMouseLeave", "mouseleave"),
    ("onMouseOver", "mouseover"),
    ("onMouseOut", "mouseout"),
    ("onPointerDown", "pointerdown"),
    ("onPointerUp", "pointerup"),
    ("onReset", "reset"),
    ("onScroll", "scroll"),
];

enum Node {
    Text(String),
    /// A `<!--rs-->` marker.
    Marker,
    Elem { tag: String, attrs: Vec<(String, String)>, marked: bool, kids: Vec<Node> },
}

fn plain_text(s: &str) -> bool {
    // The only references the generated markup holds are the `&lt;` and `&gt;` of JSX text, which the runtime decodes and escapes again.
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        rest = &rest[i..];
        if rest.starts_with("&lt;") || rest.starts_with("&gt;") {
            rest = &rest[4..];
        } else {
            return false;
        }
    }
    s.chars().all(|c| c as u32 > 8) && !s.contains('<') && !s.contains('>')
}

fn plain_attr_value(s: &str) -> bool {
    s.chars().all(|c| c as u32 > 8 && !matches!(c, '&' | '"' | '\'' | '<' | '>'))
}

fn plain_attr_name(s: &str) -> bool {
    let mut cs = s.chars();
    cs.next().is_some_and(|c| c.is_ascii_lowercase()) && cs.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') && s != "rs"
}

/// The markup `fine.rs` writes, as a tree; `None` for anything it would not write (so, anything this module does not model).
fn parse(html: &str) -> Option<Vec<Node>> {
    let b = html.as_bytes();
    let mut i = 0;
    // A stack of open elements; the root list is the first entry.
    let mut stack: Vec<(Option<String>, Vec<Node>, Vec<(String, String)>, bool)> = vec![(None, Vec::new(), Vec::new(), false)];
    while i < b.len() {
        if b[i] != b'<' {
            let j = html[i..].find('<').map_or(b.len(), |k| i + k);
            let text = &html[i..j];
            if !plain_text(text) {
                return None;
            }
            stack.last_mut()?.1.push(Node::Text(text.to_owned()));
            i = j;
        } else if html[i..].starts_with("<!--rs-->") {
            stack.last_mut()?.1.push(Node::Marker);
            i += 9;
        } else if html[i..].starts_with("<!--") {
            return None;
        } else if b.get(i + 1) == Some(&b'/') {
            let j = i + html[i..].find('>')?;
            let name = &html[i + 2..j];
            let (tag, kids, attrs, marked) = stack.pop()?;
            if tag.as_deref() != Some(name) || stack.is_empty() {
                return None;
            }
            stack.last_mut()?.1.push(Node::Elem { tag: name.to_owned(), attrs, marked, kids });
            i = j + 1;
        } else {
            let mut j = i + 1;
            while j < b.len() && !matches!(b[j], b' ' | b'>' | b'/') {
                j += 1;
            }
            let tag = &html[i + 1..j];
            if !TAGS.contains(&tag) {
                return None;
            }
            let mut attrs: Vec<(String, String)> = Vec::new();
            let mut marked = false;
            loop {
                while b.get(j) == Some(&b' ') {
                    j += 1;
                }
                match b.get(j)? {
                    b'>' => {
                        j += 1;
                        break;
                    }
                    b'/' => return None,
                    _ => {}
                }
                let mut k = j;
                while k < b.len() && !matches!(b[k], b' ' | b'=' | b'>') {
                    k += 1;
                }
                let name = &html[j..k];
                let mut value = "";
                j = k;
                if b.get(j) == Some(&b'=') {
                    if b.get(j + 1) != Some(&b'"') {
                        return None;
                    }
                    let end = j + 2 + html[j + 2..].find('"')?;
                    value = &html[j + 2..end];
                    j = end + 1;
                }
                if name == "rs" && value.is_empty() {
                    marked = true;
                } else if plain_attr_name(name) && plain_attr_value(value) && !attrs.iter().any(|(n, _)| n == name) {
                    attrs.push((name.to_owned(), value.to_owned()));
                } else {
                    return None;
                }
            }
            i = j;
            if VOID.contains(&tag) {
                stack.last_mut()?.1.push(Node::Elem { tag: tag.to_owned(), attrs, marked, kids: Vec::new() });
            } else {
                stack.push((Some(tag.to_owned()), Vec::new(), attrs, marked));
            }
        }
    }
    if stack.len() != 1 {
        return None;
    }
    Some(stack.pop()?.1)
}

/// The parser's rules the runtime enforces by falling back: a block inside `<p>`, `<a>` in `<a>`, `<button>` in `<button>`.
fn nesting_ok(nodes: &[Node], in_p: bool, in_a: bool, in_button: bool) -> bool {
    nodes.iter().all(|n| match n {
        Node::Elem { tag, kids, .. } => {
            let t = tag.as_str();
            if in_p && CLOSES_P.contains(&t) {
                return false;
            }
            if (in_a && t == "a") || (in_button && t == "button") {
                return false;
            }
            nesting_ok(kids, in_p || t == "p", in_a || t == "a", in_button || t == "button")
        }
        _ => true,
    })
}

/// One piece of the output: a constant, or the text of the `n`th text part.
enum Piece {
    Str(String),
    Text(usize),
}

struct Writer {
    pieces: Vec<Piece>,
    /// Marked nodes met so far (their number in document order), and the template's counts.
    marked: usize,
    t: usize,
    m: usize,
    /// For each marked element, its event types joined (`r:e`).
    rse: Vec<Option<String>>,
    /// For each marker, the text part it belongs to.
    text_of: Vec<Option<usize>>,
}

impl Writer {
    fn s(&mut self, text: &str) {
        match self.pieces.last_mut() {
            Some(Piece::Str(last)) => last.push_str(text),
            _ => self.pieces.push(Piece::Str(text.to_owned())),
        }
    }
    /// The claims the runtime writes for a node: its index among the top-level nodes (when it is one) and its place among the marked ones.
    fn claims(&self, top: Option<usize>, m: Option<usize>) -> String {
        let at = |x: usize| 1 + x;
        let mk = |x: usize| 1 + self.t + x;
        match (top, m) {
            (Some(t), Some(m)) => format!("{},{}", at(t), mk(m)),
            (Some(t), None) => at(t).to_string(),
            (None, Some(m)) => mk(m).to_string(),
            (None, None) => String::new(),
        }
    }
    /// The nodes of one level; `top` is true at the top of the template.
    fn nodes(&mut self, nodes: &[Node], top: bool) {
        for (ti, n) in nodes.iter().enumerate() {
            let top_at = top.then_some(ti);
            match n {
                Node::Text(data) => {
                    if let Some(t) = top_at {
                        self.s(&format!("<!--^t{}-->", 1 + t));
                    }
                    self.s(data);
                }
                Node::Marker => {
                    let m = self.marked;
                    self.marked += 1;
                    if let Some(Some(part)) = self.text_of.get(m) {
                        self.pieces.push(Piece::Text(*part));
                    }
                    let claims = self.claims(top_at, Some(m));
                    self.s(&format!("<!--^{claims}-->"));
                }
                Node::Elem { tag, attrs, marked, kids } => {
                    let m = marked.then(|| {
                        self.marked += 1;
                        self.marked - 1
                    });
                    let mut open = format!("<{tag}");
                    for (name, value) in attrs {
                        if value.is_empty() {
                            open.push_str(&format!(" {name}"));
                        } else {
                            open.push_str(&format!(" {name}=\"{value}\""));
                        }
                    }
                    if top_at.is_some() || m.is_some() {
                        open.push_str(&format!(" r:n=\"{}\"", self.claims(top_at, m)));
                    }
                    if let Some(Some(types)) = m.map(|m| self.rse[m].clone()) {
                        open.push_str(&format!(" r:e=\"{types}\""));
                    }
                    open.push('>');
                    self.s(&open);
                    if !VOID.contains(&tag.as_str()) {
                        self.nodes(kids, false);
                        self.s(&format!("</{tag}>"));
                    }
                }
            }
        }
    }
}

/// Counts `(top-level nodes, marked nodes)` and checks that every marked element and marker is the kind a part needs.
fn count(nodes: &[Node], kinds: &mut Vec<bool>) {
    for n in nodes {
        match n {
            Node::Marker => kinds.push(false),
            Node::Elem { marked, kids, .. } => {
                if *marked {
                    kinds.push(true);
                }
                count(kids, kinds);
            }
            Node::Text(_) => {}
        }
    }
}

/// The method text for a component's render, or `None` when the template is not one this module writes. `lead` is the source of the
/// statements of `render()` before its `return` (variable declarations the values may use).
pub fn render_method(fin: &Finished, lead: &str) -> Option<String> {
    if fin.has_host || fin.has_key || fin.svg {
        return None;
    }
    let tree = parse(&fin.html)?;
    if !nesting_ok(&tree, false, false, false) {
        return None;
    }
    let mut kinds = Vec::new(); // per marked node, in document order: is it an element
    count(&tree, &mut kinds);
    let mut text_of: Vec<Option<usize>> = vec![None; kinds.len()];
    let mut events_of: Vec<Vec<usize>> = vec![Vec::new(); kinds.len()];
    let mut texts: Vec<usize> = Vec::new(); // part indexes of the text parts, in part order
    for (i, p) in fin.parts.iter().enumerate() {
        let is_elem = *kinds.get(p.mark)?;
        match p.ty {
            NODE if !is_elem && p.name.is_none() && text_of[p.mark].is_none() => {
                // The runtime claims in part order and writes in document order: they agree only when the parts are in document order.
                if texts.last().is_some_and(|&last| fin.parts[last].mark > p.mark) {
                    return None;
                }
                text_of[p.mark] = Some(texts.len());
                texts.push(i);
            }
            EVENT if is_elem => {
                EVENTS.iter().find(|(n, _)| Some(*n) == p.name.as_deref())?;
                events_of[p.mark].push(i);
            }
            _ => return None,
        }
    }
    // A marker without a part, or a marked element without events, is not what `fine.rs` writes.
    for (m, is_elem) in kinds.iter().enumerate() {
        if *is_elem && events_of[m].is_empty() || !*is_elem && text_of[m].is_none() {
            return None;
        }
    }
    // The events: one entry per event part, in part order; `r:e` lists an element's own types in part order, without repeats.
    let type_of = |name: &str| EVENTS.iter().find(|(n, _)| *n == name).map(|(_, t)| *t).unwrap_or("");
    let mut rse: Vec<Option<String>> = vec![None; kinds.len()];
    for (m, parts) in events_of.iter().enumerate() {
        let mut types: Vec<&str> = Vec::new();
        for &i in parts {
            let t = type_of(fin.parts[i].name.as_deref().unwrap_or(""));
            if !types.contains(&t) {
                types.push(t);
            }
        }
        if !types.is_empty() {
            rse[m] = Some(types.join(","));
        }
    }
    let t = tree.len();
    let mut w = Writer { pieces: Vec::new(), marked: 0, t, m: kinds.len(), rse, text_of };
    w.nodes(&tree, true);
    let claims_after_static = 1 + w.t + w.m;

    // The values: a name for each one that is read (text parts, and event handlers that are not written inline), in part order.
    let mut reads = String::new();
    let mut bail = Vec::new(); // the texts that are not plain
    let mut bail_events = Vec::new(); // the handlers that are objects (a signal is the runtime's to refuse)
    let mut args = Vec::new(); // what `render()` would pass to `t()`, for the way out
    let mut bits: Vec<String> = Vec::new();
    let mut event_list = Vec::new();
    for (i, p) in fin.parts.iter().enumerate() {
        let value = fin.values.get(i)?;
        match p.ty {
            NODE => {
                // A value that is a template or a list on every render is only a detour: the runtime's own path writes those.
                if value.starts_with("__rs_t(") || value.starts_with("__rs_fc(") || (value.contains(".map(") && !value.contains(".join(")) {
                    return None;
                }
                reads.push_str(&format!("const __v{i} = ({value}); "));
                bail.push(format!("(__v{i} != null && typeof __v{i} !== 'string' && typeof __v{i} !== 'number' && typeof __v{i} !== 'boolean')"));
                args.push(format!("__v{i}"));
            }
            _ => {
                let k = event_list.len();
                event_list.push(format!("{}:{}", p.name.as_deref().unwrap_or(""), type_of(p.name.as_deref().unwrap_or(""))));
                if p.fn_literal {
                    bits.push(format!("{}", 1u32 << k));
                    args.push(value.clone());
                } else {
                    reads.push_str(&format!("const __v{i} = ({value}); "));
                    bail_events.push(format!("(typeof __v{i} === 'object' && __v{i} !== null)"));
                    bits.push(format!("(__v{i} ? {} : 0)", 1u32 << k));
                    args.push(format!("__v{i}"));
                }
            }
        }
    }
    // Bits are an i32 in JS: more events than that is not a leaf.
    if event_list.len() > 30 {
        return None;
    }
    let events = if event_list.is_empty() { "null, 0".to_owned() } else { format!("{}, {}", json(&event_list.join(",")), bits.join(" | ")) };
    let mut body = String::new();
    body.push_str(lead);
    body.push(' ');
    body.push_str(&reads);
    let way_out = format!("return __rs_t(__rs_tmpl{}, [{}]); ", fin.index, args.join(", "));
    if !bail_events.is_empty() {
        body.push_str(&format!("if ({}) {way_out}", bail_events.join(" || ")));
    }
    // The usual render: every text is a string or a number, so each takes a claim and the whole content is one expression.
    if !texts.is_empty() {
        let is_text = texts.iter().map(|&i| format!("(typeof __v{i} === 'string' || typeof __v{i} === 'number')")).collect::<Vec<_>>().join(" && ");
        let mut expr = Vec::new();
        for piece in &w.pieces {
            match piece {
                Piece::Str(s) => expr.push(json(s)),
                Piece::Text(j) => expr.push(format!("'<!--^t{}-->' + __rs_e(__v{})", claims_after_static + j, texts[*j])),
            }
        }
        body.push_str(&format!("if ({is_text}) return __rs_end(this, {}, {}, {events}); ", expr.join(" + "), claims_after_static + texts.len()));
        // Otherwise: a template, a list, an object... go to the runtime; null, undefined and booleans write nothing and take no claim.
        body.push_str(&format!("if ({}) {way_out}", bail.join(" || ")));
    }
    let mut first = true;
    let mut counted = false;
    for piece in &w.pieces {
        match piece {
            Piece::Str(s) => {
                if first {
                    body.push_str(&format!("let __s = {}; ", json(s)));
                    first = false;
                } else {
                    body.push_str(&format!("__s += {}; ", json(s)));
                }
            }
            Piece::Text(j) => {
                if first {
                    body.push_str("let __s = ''; ");
                    first = false;
                }
                if !counted {
                    body.push_str(&format!("let __n = {claims_after_static}; "));
                    counted = true;
                }
                let v = format!("__v{}", texts[*j]);
                body.push_str(&format!("if ({v} != null && {v} !== false && {v} !== true) __s += '<!--^t' + __n++ + '-->' + __rs_e({v}); "));
            }
        }
    }
    if first {
        body.push_str("let __s = ''; ");
    }
    let n = if counted { "__n".to_owned() } else { claims_after_static.to_string() };
    body.push_str(&format!("return __rs_end(this, __s, {n}, {events});"));
    Some(format!(" __ssr() {{ {body} }} "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fin(html: &str, parts: Vec<Part>, values: &[&str]) -> Finished {
        Finished { index: 0, html: html.into(), parts, values: values.iter().map(|s| s.to_string()).collect(), has_host: false, has_key: false, svg: false }
    }
    fn node(mark: usize) -> Part {
        Part { mark, ty: NODE, name: None, fn_literal: false }
    }

    #[test]
    fn writes_the_claims_the_runtime_would() {
        let f = fin("<div class=\"card\"><h3><!--rs--></h3><button rs>x</button></div>", vec![node(0), Part { mark: 1, ty: EVENT, name: Some("onClick".into()), fn_literal: true }], &["this.name", "() => 1"]);
        let m = render_method(&f, "").unwrap();
        // T = 1, M = 2: the top element is claim 1, the marker 1 + 1 + 0, the button 1 + 1 + 1.
        assert!(m.contains("<div class=\\\"card\\\" r:n=\\\"1\\\"><h3>"), "{m}");
        assert!(m.contains("<!--^2-->"), "{m}");
        assert!(m.contains("<button r:n=\\\"3\\\" r:e=\\\"click\\\">x</button></div>"), "{m}");
        assert!(m.contains("let __n = 4;"), "{m}");
        assert!(m.contains("__rs_end(this, __s, __n, \"onClick:click\", 1)"), "{m}");
    }

    #[test]
    fn leaves_the_rest_to_the_runtime() {
        let no = |html: &str, parts: Vec<Part>| render_method(&fin(html, parts, &["x"; 4]), "").is_none();
        assert!(no("<my-el></my-el>", vec![]));
        assert!(no("<div><!--rs--></div>", vec![Part { mark: 0, ty: 1, name: Some("id".into()), fn_literal: false }]));
        assert!(no("<table></table>", vec![]));
        assert!(no("<p><div></div></p>", vec![]));
        assert!(no("<div>a &amp; b</div>", vec![]));
        assert!(no("<div title=\"a&quot;b\"></div>", vec![]));
        assert!(no("<div><!-- note --></div>", vec![]));
        assert!(no("<div onhover=\"x\" rs></div>", vec![Part { mark: 0, ty: EVENT, name: Some("onHover".into()), fn_literal: true }]));
        assert!(no("<div>a<!--rs--></div>", vec![node(1)]));
        assert!(!no("<div>a &lt; b</div>", vec![]));
    }

    #[test]
    fn text_parts_out_of_document_order_are_left_alone() {
        let f = fin("<div><!--rs--><!--rs--></div>", vec![node(1), node(0)], &["a", "b"]);
        assert!(render_method(&f, "").is_none());
    }
}
