//! The node tree a component renders into, and the commit that turns it into native views.
//!
//! JS (the native runtime, `runtime-native.js`) mutates the tree through a few calls:
//! instantiate a template, insert, remove, set an attribute or a text. Nothing reaches the
//! platform until `commit`, which restyles what changed, runs Taffy, and writes a batch of
//! mount ops (`ops.rs`) for the host to apply: create, attach, detach, frame, paint, text.
//!
//! The native tree mirrors the elements one to one. Adjacent text children of an element form
//! one run, shown by one text view (the run's first text node), so `Add <!--rs-->` is one label.
//! Native child order is not kept: every view is placed by an absolute frame from Taffy.

use std::collections::HashMap;
use std::rc::Rc;

use taffy::prelude::*;
use taffy::{AvailableSpace, TaffyTree};

use crate::css::{self, Comb, Compound, Computed, Paint, Sheet};
use crate::html::{self, Proto};
use crate::ops::{Kind as NKind, Ops};

pub type Id = u32;
pub const ROOT: Id = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Element,
    Text,
    Marker,
}

/// Measures a run of text: `(width, height)` in CSS px, wrapping at `max_width` when given.
pub trait TextMeasure {
    fn measure(&mut self, text: &str, paint: &Paint, max_width: Option<f32>) -> (f32, f32);
}

/// A stand-in for platform text measurement (tests, headless benchmarks): a fixed advance per
/// character and greedy wrapping.
pub struct ApproxText;

impl TextMeasure for ApproxText {
    fn measure(&mut self, text: &str, p: &Paint, max_width: Option<f32>) -> (f32, f32) {
        let adv = p.font_size * 0.55;
        let lh = if p.line_height > 0.0 {
            p.line_height
        } else {
            p.font_size * 1.2
        };
        let w = text.chars().count() as f32 * adv;
        match max_width {
            Some(m) if w > m && m > 0.0 => {
                let lines = (w / m).ceil();
                (m, lines * lh)
            }
            _ => (w, lh),
        }
    }
}

#[derive(Debug, Default, Clone)]
struct Native {
    created: bool,
    kind: u8,
    attached: Id,
    frame: [f32; 4],
    content: [f32; 2],
    paint: Option<Paint>,
    /// For a run head: the run's text as last sent.
    text: Option<String>,
}

#[derive(Debug)]
pub struct Node {
    pub kind: Kind,
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    classes: Vec<String>,
    inline: Vec<(String, String)>,
    pub text: String,
    pub parent: Id,
    pub children: Vec<Id>,
    /// The stylesheet of the component whose render made this node (0: none).
    scope: u32,
    /// For a component host: its own stylesheet (`:host` rules match it).
    sheet: u32,
    pub component: bool,
    taffy: Option<NodeId>,
    computed: Option<Computed>,
    style_dirty: bool,
    children_dirty: bool,
    /// Something in the subtree needs a commit.
    dirty_below: bool,
    /// For a text node: the run it heads (`None`: not a head).
    run: Option<String>,
    listeners: Vec<String>,
    native: Native,
}

impl Node {
    fn new(kind: Kind, tag: String, scope: u32) -> Self {
        Node {
            kind,
            tag,
            attrs: Vec::new(),
            classes: Vec::new(),
            inline: Vec::new(),
            text: String::new(),
            parent: 0,
            children: Vec::new(),
            scope,
            sheet: 0,
            component: false,
            taffy: None,
            computed: None,
            style_dirty: true,
            children_dirty: true,
            dirty_below: true,
            run: None,
            listeners: Vec::new(),
            native: Native::default(),
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct CommitStats {
    pub restyled: u32,
    pub visited: u32,
    pub ops: u32,
    pub style_us: u64,
    pub layout_us: u64,
    pub frames_us: u64,
}

pub struct Engine {
    nodes: Vec<Option<Node>>,
    taffy: TaffyTree<Id>,
    templates: Vec<Vec<Proto>>,
    template_ids: HashMap<String, u32>,
    sheets: Vec<Sheet>,
    /// Component tag → its sheet.
    tags: HashMap<String, u32>,
    ops: Ops,
    viewport: (f32, f32),
    measure_cache: HashMap<(String, u32, u16, u32), (f32, f32)>,
    pub stats: CommitStats,
    pub warnings: Vec<String>,
    /// A layout input changed since the last commit.
    layout_dirty: bool,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub fn new() -> Self {
        let mut e = Engine {
            nodes: vec![None],
            taffy: TaffyTree::new(),
            templates: Vec::new(),
            template_ids: HashMap::new(),
            sheets: vec![Sheet::default()],
            tags: HashMap::new(),
            ops: Ops::default(),
            viewport: (360.0, 640.0),
            measure_cache: HashMap::new(),
            stats: CommitStats::default(),
            warnings: Vec::new(),
            layout_dirty: true,
        };
        let root = e.create(Kind::Element, "stencilrs-root".into(), 0);
        debug_assert_eq!(root, ROOT);
        e
    }

    pub fn node(&self, id: Id) -> Option<&Node> {
        self.nodes.get(id as usize).and_then(|n| n.as_ref())
    }
    fn n(&mut self, id: Id) -> &mut Node {
        self.nodes[id as usize].as_mut().expect("live node")
    }

    /// Marks the ancestors of `id` (and `id`) as having something to commit below.
    fn mark(&mut self, mut id: Id) {
        while id != 0 {
            let n = self.n(id);
            if n.dirty_below {
                return;
            }
            n.dirty_below = true;
            id = n.parent;
        }
    }

    pub fn live_nodes(&self) -> usize {
        self.nodes.iter().filter(|n| n.is_some()).count()
    }

    pub fn set_viewport(&mut self, w: f32, h: f32) {
        self.viewport = (w, h);
        self.n(ROOT).style_dirty = true;
        self.mark(ROOT);
    }

    pub fn set_viewport_if_changed(&mut self, w: f32, h: f32) {
        if self.viewport != (w, h) {
            self.set_viewport(w, h);
        }
    }

    /// A component tag and its styles. Returns the sheet index.
    pub fn register_tag(&mut self, tag: &str, css: &str) -> u32 {
        let sheet = css::parse_sheet(css);
        for d in &sheet.dropped {
            self.warnings
                .push(format!("<{tag}>: unsupported CSS dropped: `{d}`"));
        }
        self.sheets.push(sheet);
        let idx = self.sheets.len() as u32 - 1;
        self.tags.insert(tag.to_owned(), idx);
        idx
    }

    pub fn template(&mut self, html: &str) -> Result<u32, String> {
        if let Some(&id) = self.template_ids.get(html) {
            return Ok(id);
        }
        let proto = html::parse(html)?;
        self.templates.push(proto);
        let id = self.templates.len() as u32 - 1;
        self.template_ids.insert(html.to_owned(), id);
        Ok(id)
    }

    fn create(&mut self, kind: Kind, tag: String, scope: u32) -> Id {
        let id = self.nodes.len() as Id;
        let mut node = Node::new(kind, tag, scope);
        if kind != Kind::Marker {
            node.taffy = Some(
                self.taffy
                    .new_leaf_with_context(Style::default(), id)
                    .expect("taffy leaf"),
            );
        }
        if kind == Kind::Element {
            if let Some(&sheet) = self.tags.get(&node.tag) {
                node.sheet = sheet;
                node.component = true;
            }
        }
        self.nodes.push(Some(node));
        id
    }

    pub fn create_element(&mut self, tag: &str, scope_host: Id) -> Id {
        let scope = self.scope_of_host(scope_host);
        self.create(Kind::Element, tag.to_owned(), scope)
    }

    pub fn create_text(&mut self, text: &str) -> Id {
        let id = self.create(Kind::Text, String::new(), 0);
        self.n(id).text = text.to_owned();
        id
    }

    pub fn create_marker(&mut self) -> Id {
        self.create(Kind::Marker, String::new(), 0)
    }

    fn scope_of_host(&self, host: Id) -> u32 {
        self.node(host).map_or(0, |n| n.sheet)
    }

    /// Clones template `tid` for a render by component `host`. Returns, flattened:
    /// `[n, top ids..., m, marked ids..., k, component host ids...]`.
    pub fn instantiate(&mut self, tid: u32, host: Id) -> Vec<u32> {
        let scope = self.scope_of_host(host);
        let protos = std::mem::take(&mut self.templates[tid as usize]);
        let mut top = Vec::new();
        let mut marks = Vec::new();
        let mut hosts = Vec::new();
        for p in &protos {
            let id = self.clone_proto(p, scope, &mut marks, &mut hosts);
            top.push(id);
        }
        self.templates[tid as usize] = protos;
        let mut out = Vec::with_capacity(3 + top.len() + marks.len() + hosts.len());
        out.push(top.len() as u32);
        out.extend(top);
        out.push(marks.len() as u32);
        out.extend(marks);
        out.push(hosts.len() as u32);
        out.extend(hosts);
        out
    }

    fn clone_proto(
        &mut self,
        p: &Proto,
        scope: u32,
        marks: &mut Vec<Id>,
        hosts: &mut Vec<Id>,
    ) -> Id {
        match p {
            Proto::Text(t) => self.create_text(t),
            Proto::Marker => {
                let id = self.create_marker();
                marks.push(id);
                id
            }
            Proto::Element {
                tag,
                attrs,
                children,
                marked,
            } => {
                let id = self.create(Kind::Element, tag.clone(), scope);
                if *marked {
                    marks.push(id);
                }
                if self.n(id).component {
                    hosts.push(id);
                }
                for (k, v) in attrs {
                    self.set_attr(id, k, Some(v));
                }
                for c in children {
                    let cid = self.clone_proto(c, scope, marks, hosts);
                    self.n(cid).parent = id;
                    self.n(id).children.push(cid);
                }
                id
            }
        }
    }

    pub fn tag(&self, id: Id) -> String {
        self.node(id).map_or(String::new(), |n| n.tag.clone())
    }

    pub fn parent(&self, id: Id) -> Id {
        self.node(id).map_or(0, |n| n.parent)
    }

    fn detach(&mut self, child: Id) {
        let parent = self.n(child).parent;
        if parent != 0 {
            let p = self.n(parent);
            if let Some(i) = p.children.iter().position(|&c| c == child) {
                p.children.remove(i);
            }
            p.children_dirty = true;
            self.n(child).parent = 0;
            self.mark(parent);
        }
    }

    /// Inserts `child` into `parent` before `before` (0: at the end).
    pub fn insert(&mut self, parent: Id, child: Id, before: Id) {
        let same = self.n(child).parent == parent;
        self.detach(child);
        let p = self.n(parent);
        let at = if before == 0 {
            None
        } else {
            p.children.iter().position(|&c| c == before)
        };
        match at {
            Some(i) => p.children.insert(i, child),
            None => p.children.push(child),
        }
        p.children_dirty = true;
        let c = self.n(child);
        c.parent = parent;
        if !same {
            c.style_dirty = true;
        }
        c.dirty_below = false;
        self.mark(child);
    }

    /// Inserts `child` before `before`, in `before`'s parent.
    pub fn insert_before(&mut self, child: Id, before: Id) {
        let parent = self.n(before).parent;
        self.insert(parent, child, before);
    }

    /// Removes and frees a subtree. Returns the nodes in it JS keeps state for: component hosts
    /// and nodes with listeners.
    pub fn remove(&mut self, id: Id) -> Vec<Id> {
        if self.node(id).is_none() {
            return Vec::new();
        }
        self.detach(id);
        let mut hosts = Vec::new();
        let mut stack = vec![id];
        let top_native = self.n(id).native.created;
        while let Some(n) = stack.pop() {
            let node = self.nodes[n as usize].take().expect("live node");
            if node.component || !node.listeners.is_empty() {
                hosts.push(n);
            }
            if let Some(t) = node.taffy {
                let _ = self.taffy.remove(t);
            }
            if node.native.created {
                self.ops
                    .destroy(n, n == id && top_native && node.native.attached != 0);
            }
            stack.extend(node.children);
        }
        hosts
    }

    pub fn set_text(&mut self, id: Id, text: &str) {
        let n = self.n(id);
        if n.text != text {
            n.text = text.to_owned();
            let parent = n.parent;
            if parent != 0 {
                self.n(parent).children_dirty = true;
                self.mark(parent);
            }
        }
    }

    pub fn set_attr(&mut self, id: Id, name: &str, value: Option<&str>) {
        let n = self.n(id);
        match name {
            "class" | "className" => {
                n.classes = value
                    .unwrap_or("")
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect();
            }
            "style" => n.inline = value.map(css::parse_decls).unwrap_or_default(),
            _ => {}
        }
        let i = n.attrs.iter().position(|(k, _)| k == name);
        match (i, value) {
            (Some(i), Some(v)) => n.attrs[i].1 = v.to_owned(),
            (None, Some(v)) => n.attrs.push((name.to_owned(), v.to_owned())),
            (Some(i), None) => {
                n.attrs.remove(i);
            }
            (None, None) => {}
        }
        n.style_dirty = true;
        self.mark(id);
        let n = self.n(id);
        if n.native.created && matches!(name, "src" | "value" | "placeholder") {
            let v = value.unwrap_or("").to_owned();
            self.ops.attr(id, name, &v);
        }
    }

    pub fn listen(&mut self, id: Id, event: &str) {
        let n = self.n(id);
        if !n.listeners.iter().any(|e| e == event) {
            n.listeners.push(event.to_owned());
            if n.native.created {
                self.ops.listen(id, event);
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Styling

    fn attr(&self, n: &Node, k: &str) -> Option<String> {
        n.attrs.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone())
    }

    fn compound_matches(&self, c: &Compound, n: &Node, sheet: u32) -> bool {
        if c.host && n.sheet != sheet {
            return false;
        }
        if let Some(t) = &c.tag {
            if *t != n.tag {
                return false;
            }
        }
        if let Some(id) = &c.id {
            if self.attr(n, "id").as_deref() != Some(id) {
                return false;
            }
        }
        if !c.classes.iter().all(|k| n.classes.contains(k)) {
            return false;
        }
        c.attrs.iter().all(|(k, v)| match (self.attr(n, k), v) {
            (Some(_), None) => true,
            (Some(a), Some(v)) => a == *v,
            _ => false,
        })
    }

    fn selector_matches(&self, parts: &[(Comb, Compound)], id: Id, sheet: u32) -> bool {
        let Some(((comb, last), rest)) = parts.split_last() else {
            return true;
        };
        let Some(n) = self.node(id) else { return false };
        if !self.compound_matches(last, n, sheet) {
            return false;
        }
        if rest.is_empty() {
            return true;
        }
        let mut p = n.parent;
        while p != 0 {
            let pn = self.node(p).expect("live parent");
            // Only the shadow tree of `sheet` and its host take part.
            if pn.scope == sheet || pn.sheet == sheet {
                if self.selector_matches(rest, p, sheet) {
                    return true;
                }
            }
            if *comb == Comb::Child {
                return false;
            }
            p = pn.parent;
        }
        false
    }

    fn compute(&self, id: Id, parent: &Computed) -> Computed {
        let n = self.node(id).expect("live node");
        let mut c = Computed::inherit(parent, &n.tag);
        if id == ROOT {
            c = Computed::root();
            c.layout.size = Size {
                width: length(self.viewport.0),
                height: length(self.viewport.1),
            };
            return c;
        }
        let mut matched: Vec<(u32, u32, &Rc<Vec<(String, String)>>)> = Vec::new();
        if n.sheet != 0 {
            for r in &self.sheets[n.sheet as usize].host_rules {
                matched.push((r.sel.spec, r.order, &r.decls));
            }
            matched.sort_by_key(|m| (m.0, m.1));
            for m in matched.drain(..) {
                c.apply(m.2);
            }
        }
        if n.scope != 0 {
            for r in &self.sheets[n.scope as usize].rules {
                if self.selector_matches(&r.sel.parts, id, n.scope) {
                    matched.push((r.sel.spec, r.order, &r.decls));
                }
            }
            matched.sort_by_key(|m| (m.0, m.1));
            for m in matched.drain(..) {
                c.apply(m.2);
            }
        }
        if !n.inline.is_empty() {
            c.apply(&n.inline);
        }
        c
    }

    // -----------------------------------------------------------------------------------------
    // Commit

    /// Restyles, lays out and writes the mount ops for everything that changed since the last commit.
    pub fn commit(&mut self, measure: &mut dyn TextMeasure) -> Vec<u8> {
        self.stats = CommitStats::default();
        let t0 = std::time::Instant::now();
        let root_parent = Computed::root();
        self.commit_node(ROOT, 0, &root_parent, false);

        let t1 = std::time::Instant::now();
        if !std::mem::take(&mut self.layout_dirty) {
            self.stats.style_us = (t1 - t0).as_micros() as u64;
            self.stats.ops = self.ops.count;
            return self.ops.take();
        }
        let root = self.n(ROOT).taffy.expect("root taffy");
        let (vw, vh) = self.viewport;
        let nodes = &self.nodes;
        let cache = &mut self.measure_cache;
        let _ = self.taffy.compute_layout_with_measure(
            root,
            Size {
                width: AvailableSpace::Definite(vw),
                height: AvailableSpace::Definite(vh),
            },
            |known, avail, _tid, ctx, _style| {
                let Some(&mut id) = ctx else {
                    return Size::ZERO;
                };
                let Some(n) = nodes[id as usize].as_ref() else {
                    return Size::ZERO;
                };
                let Some(run) = &n.run else { return Size::ZERO };
                let parent = nodes[n.parent as usize]
                    .as_ref()
                    .and_then(|p| p.computed.as_ref());
                let paint = parent.map(|c| c.paint.clone()).unwrap_or_default();
                let max = known.width.or(match avail.width {
                    AvailableSpace::Definite(w) => Some(w),
                    AvailableSpace::MinContent => Some(0.0),
                    AvailableSpace::MaxContent => None,
                });
                let key = (
                    run.clone(),
                    paint.font_size.to_bits(),
                    paint.font_weight,
                    max.map_or(u32::MAX, f32::to_bits),
                );
                let (w, h) = *cache
                    .entry(key)
                    .or_insert_with(|| measure.measure(run, &paint, max));
                Size {
                    width: known.width.unwrap_or(w),
                    height: known.height.unwrap_or(h),
                }
            },
        );
        let t2 = std::time::Instant::now();
        self.frames(ROOT);
        let t3 = std::time::Instant::now();
        self.stats.style_us = (t1 - t0).as_micros() as u64;
        self.stats.layout_us = (t2 - t1).as_micros() as u64;
        self.stats.frames_us = (t3 - t2).as_micros() as u64;
        self.stats.ops = self.ops.count;
        self.ops.take()
    }

    fn native_kind(n: &Node) -> NKind {
        match n.kind {
            Kind::Text => NKind::Text,
            _ => match n.tag.as_str() {
                "img" => NKind::Image,
                "input" | "textarea" => NKind::Input,
                _ if n.computed.as_ref().is_some_and(|c| c.scroll) => NKind::Scroll,
                _ => NKind::View,
            },
        }
    }

    fn commit_node(&mut self, id: Id, native_parent: Id, parent_style: &Computed, restyle: bool) {
        {
            let n = self.n(id);
            if !restyle && !n.dirty_below && n.native.created && n.native.attached == native_parent
            {
                return;
            }
            n.dirty_below = false;
        }
        self.stats.visited += 1;
        let mut restyle_children = false;
        let dirty = self.n(id).style_dirty || restyle;
        if dirty {
            let c = self.compute(id, parent_style);
            self.stats.restyled += 1;
            let n = self.n(id);
            n.style_dirty = false;
            let layout_changed = n.computed.as_ref().is_none_or(|old| old.layout != c.layout);
            // Text runs measure with the element's font: a font change measures them again.
            if n.computed.as_ref().is_some_and(|old| {
                (
                    old.paint.font_size,
                    old.paint.font_weight,
                    old.paint.line_height,
                ) != (c.paint.font_size, c.paint.font_weight, c.paint.line_height)
            }) {
                n.children_dirty = true;
            }
            let layout = c.layout.clone();
            n.computed = Some(c);
            let t = n.taffy.expect("element taffy");
            if layout_changed {
                let _ = self.taffy.set_style(t, layout);
                self.layout_dirty = true;
            }
            restyle_children = true;
        }
        // Create, attach, paint.
        let n = self.n(id);
        if !n.native.created {
            n.native.created = true;
            let kind = Self::native_kind(n);
            n.native.kind = kind as u8;
            let listeners = n.listeners.clone();
            let attrs: Vec<(String, String)> = n
                .attrs
                .iter()
                .filter(|(k, _)| matches!(k.as_str(), "src" | "value" | "placeholder"))
                .cloned()
                .collect();
            self.ops.create(id, kind);
            for (k, v) in attrs {
                self.ops.attr(id, &k, &v);
            }
            for l in listeners {
                self.ops.listen(id, &l);
            }
        }
        let n = self.n(id);
        if n.native.attached != native_parent {
            n.native.attached = native_parent;
            self.ops.attach(native_parent, id);
        }
        let n = self.n(id);
        let paint = n
            .computed
            .as_ref()
            .map(|c| c.paint.clone())
            .unwrap_or_default();
        if n.native.paint.as_ref() != Some(&paint) {
            n.native.paint = Some(paint.clone());
            self.ops.paint(id, &paint);
        }

        // Children: elements, and text runs.
        if self.n(id).children_dirty {
            self.n(id).children_dirty = false;
            let children = self.n(id).children.clone();
            let mut layout_children = Vec::with_capacity(children.len());
            let mut head: Option<Id> = None;
            let mut runs: Vec<(Id, String)> = Vec::new();
            for &c in &children {
                let cn = self.node(c).expect("live child");
                match cn.kind {
                    Kind::Element => {
                        head = None;
                        layout_children.push(cn.taffy.expect("taffy"));
                    }
                    Kind::Text => match head {
                        Some(_) => runs.last_mut().expect("run").1.push_str(&cn.text),
                        None => {
                            head = Some(c);
                            runs.push((c, cn.text.clone()));
                            layout_children.push(cn.taffy.expect("taffy"));
                        }
                    },
                    Kind::Marker => {}
                }
            }
            // Mark heads; any other text child is not a head.
            for &c in &children {
                if self.n(c).kind == Kind::Text {
                    self.n(c).run = None;
                }
            }
            for (h, text) in runs {
                let t = self.n(h).taffy.expect("taffy");
                self.n(h).run = Some(text);
                let _ = self.taffy.mark_dirty(t);
            }
            let t = self.n(id).taffy.expect("taffy");
            let _ = self.taffy.set_children(t, &layout_children);
            self.layout_dirty = true;
        }
        let children = self.n(id).children.clone();
        let style = self.n(id).computed.clone().expect("computed");
        for c in children {
            match self.n(c).kind {
                Kind::Element => self.commit_node(c, id, &style, restyle_children),
                Kind::Text => self.commit_text(c, id, &style, restyle_children),
                Kind::Marker => {}
            }
        }
    }

    fn commit_text(&mut self, id: Id, parent: Id, style: &Computed, restyle: bool) {
        self.stats.visited += 1;
        let n = self.n(id);
        let Some(run) = n.run.clone() else {
            if n.native.attached != 0 {
                n.native.attached = 0;
                self.ops.detach(id);
            }
            return;
        };
        if !n.native.created {
            n.native.created = true;
            n.native.kind = NKind::Text as u8;
            self.ops.create(id, NKind::Text);
        }
        let n = self.n(id);
        if n.native.attached != parent {
            n.native.attached = parent;
            self.ops.attach(parent, id);
        }
        let n = self.n(id);
        if n.native.text.as_deref() != Some(run.as_str()) {
            n.native.text = Some(run.clone());
            self.ops.text(id, &run);
        }
        let n = self.n(id);
        if restyle || n.native.paint.is_none() {
            // A text view takes the text properties of its element; the box paint stays there.
            let p = &style.paint;
            let paint = Paint {
                color: p.color,
                font_size: p.font_size,
                font_weight: p.font_weight,
                line_height: p.line_height,
                text_align: p.text_align,
                ..Paint::default()
            };
            if n.native.paint.as_ref() != Some(&paint) {
                n.native.paint = Some(paint.clone());
                self.ops.paint(id, &paint);
            }
        }
    }

    fn frames(&mut self, id: Id) {
        let n = self.n(id);
        let Some(t) = n.taffy else { return };
        if n.native.attached == 0 && id != ROOT {
            return;
        }
        let l = *self.taffy.layout(t).expect("layout");
        let frame = [l.location.x, l.location.y, l.size.width, l.size.height];
        let content = [l.content_size.width, l.content_size.height];
        let n = self.n(id);
        let frame_changed = n.native.frame != frame;
        n.native.frame = frame;
        let content_changed = n.native.kind == NKind::Scroll as u8 && n.native.content != content;
        if content_changed {
            n.native.content = content;
        }
        if frame_changed {
            self.ops.frame(id, frame);
        }
        if content_changed {
            self.ops.content(id, content);
        }
        let children = self.n(id).children.clone();
        for c in children {
            self.frames(c);
        }
    }

    /// Elements in tree order with this tag (`""`: any) and class (`""`: any), for tests and benchmarks.
    pub fn query(&self, tag: &str, class: &str) -> Vec<Id> {
        let mut out = Vec::new();
        let mut stack = vec![ROOT];
        while let Some(id) = stack.pop() {
            let Some(n) = self.node(id) else { continue };
            if n.kind == Kind::Element
                && (tag.is_empty() || n.tag == tag)
                && (class.is_empty() || n.classes.iter().any(|c| c == class))
            {
                out.push(id);
            }
            stack.extend(n.children.iter().rev());
        }
        out
    }

    /// The frame of a node as last committed, for tests: `[x, y, w, h]`.
    pub fn frame(&self, id: Id) -> [f32; 4] {
        self.node(id).map_or([0.0; 4], |n| n.native.frame)
    }

    /// A text dump of the tree, for tests and debugging.
    pub fn dump(&self, id: Id, depth: usize, out: &mut String) {
        let Some(n) = self.node(id) else { return };
        let pad = "  ".repeat(depth);
        let f = n.native.frame;
        match n.kind {
            Kind::Element => {
                out.push_str(&format!(
                    "{pad}<{}{}> {}x{} @{},{}\n",
                    n.tag,
                    if n.classes.is_empty() {
                        String::new()
                    } else {
                        format!(" .{}", n.classes.join("."))
                    },
                    f[2],
                    f[3],
                    f[0],
                    f[1]
                ));
                for &c in &n.children {
                    self.dump(c, depth + 1, out);
                }
            }
            Kind::Text => {
                if let Some(r) = &n.run {
                    out.push_str(&format!(
                        "{pad}\"{r}\" {}x{} @{},{}\n",
                        f[2], f[3], f[0], f[1]
                    ));
                }
            }
            Kind::Marker => {}
        }
    }
}
