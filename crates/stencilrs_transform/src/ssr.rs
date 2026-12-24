//! Full-component-tree SSR compiler (`ssr_render` option for `componentExport: 'stencilrs'`).
//!
//! Emits `static __ssr(__p, __sp, __rn, __a)` on eligible components so `runtime-string.js`
//! (in `singlePass` mode) can render entire component trees — leaf components, parent components
//! with static child custom elements, and `.map()` / `Array.from({ length })` lists of child
//! custom elements — directly into HTML strings and JSON state without `new Component()`, `Base`,
//! prototype setters, `t()`, array allocations, event closures, or `JSON.stringify`.
//!
//! Any runtime value or shape not modelled here returns `null`, causing `runtime-string.js` to
//! cleanly fall back to its general renderer with 100% byte-identical HTML.
//!
//! Note: generated code uses ZERO new ESM imports from the runtime module; all helpers live on
//! the `__sp` context object passed by `runtime-string.js`, so compiled bundles remain 100%
//! compatible with older versions of `runtime-string.js`.

use std::collections::HashMap;

use oxc::allocator::Allocator;
use oxc::ast::ast::*;
use oxc::ast_visit::{Visit, walk};
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::{GetSpan, SourceType, Span};

use crate::codegen::{json, styles_of};
use crate::edits::Edits;
use crate::eval::property_key_name;
use crate::meta::{ComponentMeta, Encapsulation, PropType};

/// Plain HTML elements whose parsing and serialization match `runtime-string.js` with no quirks.
const TAGS: [&str; 55] = [
    "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "button", "a",
    "label", "section", "header", "footer", "main", "nav", "article", "aside", "strong", "em",
    "b", "i", "small", "code", "br", "hr", "img", "blockquote", "figure", "figcaption", "dl",
    "dt", "dd", "abbr", "address", "cite", "data", "del", "dfn", "ins", "kbd", "mark", "q", "s",
    "samp", "sub", "sup", "time", "u", "var", "wbr",
];
const VOID: [&str; 4] = ["br", "hr", "img", "wbr"];

/// Opening one of these closes an open `<p>` in the HTML parser.
const CLOSES_P: [&str; 30] = [
    "address", "article", "aside", "blockquote", "details", "dialog", "div", "dl", "fieldset",
    "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header",
    "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "ul",
];

/// Lifecycle hooks that disqualify static `__ssr` compilation.
const HOOKS: [&str; 6] = [
    "connectedCallback",
    "disconnectedCallback",
    "componentWillLoad",
    "componentWillRender",
    "componentDidRender",
    "componentDidLoad",
];

/// Runtime helpers that rely on `RENDERING`, host instance identity, or event emission.
const FORBIDDEN_CALLS: [&str; 6] = [
    "getRenderingRef",
    "getMode",
    "forceUpdate",
    "writeTask",
    "readTask",
    "createEvent",
];

/// Supported `on<Name>` events: `(jsx_name, dom_type, delegated)`.
/// All delegated types are in `runtime-string.js`'s `DELEGATED` set; `scroll` is in `ELEMENT_ON`.
const EVENTS: [(&str, &str, bool); 20] = [
    ("onClick", "click", true),
    ("onDblClick", "dblclick", true),
    ("onInput", "input", true),
    ("onChange", "change", true),
    ("onSubmit", "submit", true),
    ("onFocus", "focus", true),
    ("onBlur", "blur", true),
    ("onKeyDown", "keydown", true),
    ("onKeyUp", "keyup", true),
    ("onKeyPress", "keypress", true),
    ("onMouseDown", "mousedown", true),
    ("onMouseUp", "mouseup", true),
    ("onMouseEnter", "mouseenter", true),
    ("onMouseLeave", "mouseleave", true),
    ("onMouseOver", "mouseover", true),
    ("onMouseOut", "mouseout", true),
    ("onPointerDown", "pointerdown", true),
    ("onPointerUp", "pointerup", true),
    ("onReset", "reset", true),
    ("onScroll", "scroll", false),
];

fn lookup_event(name: &str) -> Option<(&'static str, bool)> {
    EVENTS.iter().find(|(n, _, _)| *n == name).map(|(_, t, d)| (*t, *d))
}

#[derive(Clone, Debug)]
enum LiteralVal {
    Undefined,
    Null,
    Bool(bool),
    Num(String),
    Str(String),
}

impl LiteralVal {
    fn js_expr(&self) -> String {
        match self {
            LiteralVal::Undefined => "undefined".to_owned(),
            LiteralVal::Null => "null".to_owned(),
            LiteralVal::Bool(true) => "true".to_owned(),
            LiteralVal::Bool(false) => "false".to_owned(),
            LiteralVal::Num(s) => s.clone(),
            LiteralVal::Str(s) => json(s),
        }
    }
    fn is_string(&self) -> bool {
        matches!(self, LiteralVal::Str(_))
    }
}

struct MemberInfo {
    name: String,
    var: String,
    is_prop: bool,
    prop_type: PropType,
    default: LiteralVal,
}

#[derive(Clone)]
struct DynAttr {
    name: String,
    expr: String,
}

#[derive(Clone)]
struct ChildProp {
    name: String,
    expr: String,
}

#[derive(Clone)]
struct ChildSpec {
    tag: String,
    static_class: Option<String>,
    props: Vec<ChildProp>,
}

enum ListKind {
    Map {
        arr_expr: String,
        item_param: String,
        idx_param: Option<String>,
    },
    ArrayFrom {
        len_expr: String,
        item_param: String,
        idx_param: Option<String>,
    },
}

enum SsrNode {
    Text(String),
    TextExpr(String),
    Elem {
        tag: String,
        attrs: Vec<(String, Option<String>)>,
        dyn_attrs: Vec<DynAttr>,
        events: Vec<(&'static str, bool)>,
        kids: Vec<SsrNode>,
    },
    ChildElem(ChildSpec),
    ChildList {
        kind: ListKind,
        child: ChildSpec,
    },
}

/// Generates `static __ssr(__p, __sp, __rn, __a) { ... }` for an eligible component class,
/// or `None` when the component is left to the general runtime path.
pub fn compile_component(
    class: &Class,
    class_name: &str,
    cmp: &ComponentMeta,
    source: &str,
    scope_class: Option<&str>,
    host_name: &str,
    fragment_name: &str,
    module_bindings: &dyn Fn(&str) -> bool,
) -> Option<String> {
    // 1. Static component-level eligibility.
    if cmp.encapsulation == Encapsulation::Shadow
        || !cmp.listeners.is_empty()
        || !cmp.watchers.is_empty()
        || !cmp.serializers.is_empty()
        || !cmp.deserializers.is_empty()
        || !cmp.events.is_empty()
        || cmp.attach_internals_member_name.is_some()
        || cmp.properties.iter().any(|p| p.reflect)
        || class.heritage.is_some()
    {
        return None;
    }

    let styles = styles_of(cmp);
    if styles.len() > 1 || styles.first().is_some_and(|s| s.mode != "$") {
        return None;
    }
    let has_style = !styles.is_empty();

    // 2. Build member table in exact `define()` order (props then states) and check class body.
    let mut members: Vec<MemberInfo> = Vec::with_capacity(cmp.properties.len() + cmp.states.len());
    let mut member_index: HashMap<String, usize> = HashMap::new();
    for p in &cmp.properties {
        if !is_ident(&p.name) {
            return None;
        }
        let idx = members.len();
        member_index.insert(p.name.clone(), idx);
        members.push(MemberInfo {
            name: p.name.clone(),
            var: format!("__m{idx}"),
            is_prop: true,
            prop_type: p.prop_type,
            default: LiteralVal::Undefined,
        });
    }
    for s in &cmp.states {
        if !is_ident(&s.name) || member_index.contains_key(&s.name) {
            return None;
        }
        let idx = members.len();
        member_index.insert(s.name.clone(), idx);
        members.push(MemberInfo {
            name: s.name.clone(),
            var: format!("__m{idx}"),
            is_prop: false,
            prop_type: PropType::Unknown,
            default: LiteralVal::Undefined,
        });
    }

    let mut render_method: Option<&MethodDefinition> = None;
    for el in &class.body.body {
        match el {
            ClassElement::PropertyDefinition(p) if !p.r#static => {
                if p.computed {
                    return None;
                }
                let key = property_key_name(&p.key)?;
                if cmp.element_ref.as_deref() == Some(key.as_str()) {
                    continue;
                }
                let &idx = member_index.get(&key)?;
                let lit = match &p.value {
                    None => LiteralVal::Undefined,
                    Some(v) => parse_literal(v)?,
                };
                // Validate literal compatibility with `parseProp` coercion on constructor default.
                if members[idx].is_prop && !default_matches_prop_type(&lit, members[idx].prop_type) {
                    return None;
                }
                members[idx].default = lit;
            }
            ClassElement::MethodDefinition(m) if !m.r#static => {
                if matches!(m.kind, MethodDefinitionKind::Constructor | MethodDefinitionKind::Get | MethodDefinitionKind::Set) {
                    return None;
                }
                let name = property_key_name(&m.key);
                if name.as_deref().is_some_and(|n| HOOKS.contains(&n)) {
                    return None;
                }
                if name.as_deref() == Some("render") {
                    if m.kind != MethodDefinitionKind::Method
                        || m.value.r#async
                        || m.value.generator
                        || !m.value.params.items.is_empty()
                        || m.value.params.rest.is_some()
                        || !m.decorators.is_empty()
                    {
                        return None;
                    }
                    render_method = Some(m);
                }
            }
            ClassElement::AccessorProperty(a) if !a.r#static => return None,
            _ => {}
        }
    }

    let render = render_method?;
    let body = render.value.body.as_ref()?;
    let (last, rest) = body.statements.split_last()?;

    let member_vars: HashMap<&str, &str> = members
        .iter()
        .map(|m| (m.name.as_str(), m.var.as_str()))
        .collect();

    // 3. Leading variable declarations (no JSX, valid `this.<member>` reads only).
    let mut lead_stmts = Vec::with_capacity(rest.len());
    for stmt in rest {
        let Statement::VariableDeclaration(decl) = stmt else {
            return None;
        };
        if has_jsx_stmt(stmt) {
            return None;
        }
        lead_stmts.push(rewrite_stmt(stmt, source, &member_vars)?);
        let _ = decl;
    }

    // 4. Final `return <jsx>` root.
    let Statement::ReturnStatement(ret) = last else {
        return None;
    };
    let ret_expr = unwrap_parens(ret.argument.as_ref()?);

    let mut parser = TreeBuilder {
        source,
        member_vars: &member_vars,
        scope_class,
        host_name,
        fragment_name,
    };
    let root_nodes = match ret_expr {
        Expression::JSXElement(el) => parser.build_root_element(el)?,
        Expression::JSXFragment(frag) => parser.build_children(&frag.children, false, false, false, true)?,
        _ => return None,
    };

    // 5. Lower the SsrNode tree into linear pieces with exact claim numbers.
    let mut info = TreeInfo::default();
    analyze_tree(&root_nodes, &mut info);

    let t_count = root_nodes.len();
    let m_count = info.marked;
    let claims_after_static = 1 + t_count + m_count;

    let mut lower = Lowerer {
        t_count,
        marked: 0,
        pieces: Vec::new(),
        events: Vec::new(),
    };
    lower.emit_nodes(&root_nodes, true);

    // 6. Emit the `static __ssr(__p, __sp, __rn, __a)` JS method body.
    let is_parent = info.has_children || info.has_lists;
    let host_class = if cmp.encapsulation == Encapsulation::Scoped {
        format!(" class=\"sc-{}-h hydrated\"", cmp.tag_name)
    } else {
        " class=\"hydrated\"".to_owned()
    };

    let mut code = emit_method(
        class_name,
        &cmp.tag_name,
        &host_class,
        has_style,
        &members,
        &lead_stmts,
        &lower.pieces,
        &lower.events,
        claims_after_static,
        is_parent,
    );
    // A method that can only reach its own bindings and plain built-ins cannot observe a DOM global, so the
    // runtime need not install its traps to run it. The value lists the child tags, which must be sealed too.
    if let Some(children) = sealed_children(&code, class_name, module_bindings) {
        code.push_str(&format!(" static __ssrSealed = {}; ", json(&children.join(","))));
    }
    Some(code)
}

/// Built-ins that lead to no DOM global, timer or microtask.
const PURE_GLOBALS: [&str; 18] = [
    "Array", "Boolean", "Date", "Infinity", "Intl", "JSON", "Math", "NaN", "Number", "Object",
    "String", "encodeURI", "encodeURIComponent", "isFinite", "isNaN", "parseFloat", "parseInt",
    "undefined",
];

/// The child tags `method` renders, or `None` when it could reach anything outside itself: a free
/// identifier other than a built-in (or one the module rebinds), `this`, `import()`, or a property
/// that leads to `Function`.
fn sealed_children(method: &str, class_name: &str, module_bindings: &dyn Fn(&str) -> bool) -> Option<Vec<String>> {
    #[derive(Default)]
    struct Scan {
        open: bool,
        children: Vec<String>,
    }
    impl<'a> Visit<'a> for Scan {
        fn visit_this_expression(&mut self, _: &ThisExpression) {
            self.open = true;
        }
        fn visit_import_expression(&mut self, _: &ImportExpression<'a>) {
            self.open = true;
        }
        fn visit_identifier_name(&mut self, it: &IdentifierName<'a>) {
            self.open |= matches!(it.name.as_str(), "constructor" | "__proto__");
        }
        fn visit_computed_member_expression(&mut self, it: &ComputedMemberExpression<'a>) {
            // A number, a plain literal name (an event type), or an index the generated code made itself.
            self.open |= !match &it.expression {
                Expression::NumericLiteral(_) => true,
                Expression::StringLiteral(key) => !matches!(key.value.as_str(), "constructor" | "__proto__"),
                Expression::Identifier(id) => id.name.starts_with("__"),
                _ => false,
            };
            walk::walk_computed_member_expression(self, it);
        }
        fn visit_binding_property(&mut self, it: &BindingProperty<'a>) {
            self.open |= it.computed;
            walk::walk_binding_property(self, it);
        }
        fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
            if let Expression::StaticMemberExpression(m) = &it.callee
                && m.property.name == "tag"
                && matches!(&m.object, Expression::Identifier(o) if o.name == "__sp")
                && let Some(Argument::StringLiteral(tag)) = it.arguments.first()
            {
                let tag = tag.value.to_string();
                if !self.children.contains(&tag) {
                    self.children.push(tag);
                }
            }
            walk::walk_call_expression(self, it);
        }
    }

    let allocator = Allocator::default();
    let wrapped = format!("class {class_name} {{{method}}}");
    let parsed = Parser::new(&allocator, &wrapped, SourceType::ts()).parse();
    if !parsed.diagnostics.is_empty() {
        return None;
    }
    let scoping = SemanticBuilder::new().build(&parsed.program).semantic.into_scoping();
    let pure = scoping.root_unresolved_references().keys().all(|name| {
        let name: &str = name.as_ref();
        PURE_GLOBALS.contains(&name) && !module_bindings(name)
    });
    let mut scan = Scan::default();
    scan.visit_program(&parsed.program);
    (pure && !scan.open).then_some(scan.children)
}

#[derive(Default)]
struct TreeInfo {
    marked: usize,
    has_children: bool,
    has_lists: bool,
}

fn analyze_tree(nodes: &[SsrNode], info: &mut TreeInfo) {
    for n in nodes {
        match n {
            SsrNode::Text(_) => {}
            SsrNode::TextExpr(_) => {
                info.marked += 1;
            }
            SsrNode::Elem { dyn_attrs, events, kids, .. } => {
                if !dyn_attrs.is_empty() || !events.is_empty() {
                    info.marked += 1;
                }
                analyze_tree(kids, info);
            }
            SsrNode::ChildElem(c) => {
                if !c.props.is_empty() {
                    info.marked += 1;
                }
                info.has_children = true;
            }
            SsrNode::ChildList { .. } => {
                info.marked += 1;
                info.has_lists = true;
            }
        }
    }
}

enum Piece {
    Str(String),
    Text(String),
    DynAttr(DynAttr),
    Child {
        spec: ChildSpec,
        rn: String,
    },
    List {
        kind: ListKind,
        child: ChildSpec,
    },
}

struct Lowerer {
    t_count: usize,
    marked: usize,
    pieces: Vec<Piece>,
    /// Deduplicated `(dom_event_type, delegated)` in document order, plus listener count.
    events: Vec<(&'static str, bool, usize)>,
}

impl Lowerer {
    fn push_str(&mut self, s: &str) {
        if s.is_empty() {
            return;
        }
        if let Some(Piece::Str(last)) = self.pieces.last_mut() {
            last.push_str(s);
        } else {
            self.pieces.push(Piece::Str(s.to_owned()));
        }
    }

    fn record_event(&mut self, et: &'static str, delegated: bool) {
        if let Some(entry) = self.events.iter_mut().find(|(t, _, _)| *t == et) {
            entry.2 += 1;
        } else {
            self.events.push((et, delegated, 1));
        }
    }

    fn claims(&self, top: Option<usize>, m: Option<usize>) -> String {
        let at = |x: usize| 1 + x;
        let mk = |x: usize| 1 + self.t_count + x;
        match (top, m) {
            (Some(t), Some(m)) => format!("{},{}", at(t), mk(m)),
            (Some(t), None) => at(t).to_string(),
            (None, Some(m)) => mk(m).to_string(),
            (None, None) => String::new(),
        }
    }

    fn emit_nodes(&mut self, nodes: &[SsrNode], top: bool) {
        for (ti, n) in nodes.iter().enumerate() {
            let top_at = top.then_some(ti);
            match n {
                SsrNode::Text(data) => {
                    if let Some(t) = top_at {
                        self.push_str(&format!("<!--^t{}-->", 1 + t));
                    }
                    self.push_str(data);
                }
                SsrNode::TextExpr(expr) => {
                    let m = self.marked;
                    self.marked += 1;
                    self.pieces.push(Piece::Text(expr.clone()));
                    let c = self.claims(top_at, Some(m));
                    self.push_str(&format!("<!--^{c}-->"));
                }
                SsrNode::Elem { tag, attrs, dyn_attrs, events, kids } => {
                    let marked = !dyn_attrs.is_empty() || !events.is_empty();
                    let m = marked.then(|| {
                        let cur = self.marked;
                        self.marked += 1;
                        cur
                    });
                    let mut open = format!("<{tag}");
                    for (name, val) in attrs {
                        match val {
                            None => open.push_str(&format!(" {name}")),
                            Some(v) if v.is_empty() => open.push_str(&format!(" {name}")),
                            Some(v) => open.push_str(&format!(" {name}=\"{v}\"")),
                        }
                    }
                    self.push_str(&open);
                    for da in dyn_attrs {
                        self.pieces.push(Piece::DynAttr(da.clone()));
                    }
                    let mut tail = String::new();
                    if top_at.is_some() || m.is_some() {
                        tail.push_str(&format!(" r:n=\"{}\"", self.claims(top_at, m)));
                    }
                    if !events.is_empty() {
                        let mut rse = Vec::new();
                        for &(et, del) in events {
                            self.record_event(et, del);
                            if !rse.contains(&et) {
                                rse.push(et);
                            }
                        }
                        tail.push_str(&format!(" r:e=\"{}\"", rse.join(",")));
                    }
                    tail.push('>');
                    self.push_str(&tail);
                    if !VOID.contains(&tag.as_str()) {
                        self.emit_nodes(kids, false);
                        self.push_str(&format!("</{tag}>"));
                    }
                }
                SsrNode::ChildElem(spec) => {
                    let m = (!spec.props.is_empty()).then(|| {
                        let cur = self.marked;
                        self.marked += 1;
                        cur
                    });
                    let rn = if top_at.is_some() || m.is_some() {
                        format!(" r:n=\"{}\"", self.claims(top_at, m))
                    } else {
                        String::new()
                    };
                    self.pieces.push(Piece::Child { spec: spec.clone(), rn });
                }
                SsrNode::ChildList { kind, child } => {
                    let m = self.marked;
                    self.marked += 1;
                    let kind_clone = match kind {
                        ListKind::Map { arr_expr, item_param, idx_param } => ListKind::Map {
                            arr_expr: arr_expr.clone(),
                            item_param: item_param.clone(),
                            idx_param: idx_param.clone(),
                        },
                        ListKind::ArrayFrom { len_expr, item_param, idx_param } => ListKind::ArrayFrom {
                            len_expr: len_expr.clone(),
                            item_param: item_param.clone(),
                            idx_param: idx_param.clone(),
                        },
                    };
                    self.pieces.push(Piece::List { kind: kind_clone, child: child.clone() });
                    let c = self.claims(top_at, Some(m));
                    self.push_str(&format!("<!--^{c}-->"));
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_method(
    class_name: &str,
    tag: &str,
    host_class: &str,
    has_style: bool,
    members: &[MemberInfo],
    lead_stmts: &[String],
    pieces: &[Piece],
    events: &[(&'static str, bool, usize)],
    claims_after_static: usize,
    is_parent: bool,
) -> String {
    let mut out = String::new();
    out.push_str(" static __ssr(__p, __sp, __rn, __a) { ");

    // 1. Bind members from `__p` with exact `parseProp` coercion + literal defaults.
    if !members.is_empty() {
        let decls: Vec<String> = members
            .iter()
            .map(|m| format!("{} = {}", m.var, m.default.js_expr()))
            .collect();
        out.push_str(&format!("let {}; ", decls.join(", ")));
        out.push_str("if (__p !== null && __p !== undefined) { ");
        for m in members {
            let p_get = format!("__p.{}", m.name);
            out.push_str(&format!("if ({p_get} !== undefined) {{ "));
            if m.is_prop {
                emit_prop_coercion(&mut out, m, &p_get);
            } else if m.default.is_string() {
                out.push_str(&format!("{} = {p_get} === null ? \"\" : {p_get}; ", m.var));
            } else {
                out.push_str(&format!("{} = {p_get}; ", m.var));
            }
            out.push_str("} ");
        }
        out.push_str("} ");
    }

    // 2. Leading local declarations from `render()`.
    for stmt in lead_stmts {
        out.push_str(stmt);
        out.push(' ');
    }

    // State by reference (state-refs.js): a member shown as the leaf's first text hole, whose claim is fixed (no text before
    // it can skip one), goes into the state as that claim when it holds a plain string (`__sp.R`), under `#`.
    let tx: Option<(&MemberInfo, usize)> = if is_parent {
        None
    } else {
        pieces
            .iter()
            .find_map(|p| if let Piece::Text(e) = p { Some(e.trim()) } else { None })
            .and_then(|e| members.iter().find(|m| m.var == e))
            .filter(|m| !(m.is_prop && m.prop_type == PropType::Number))
            .map(|m| (m, claims_after_static))
    };
    // Numbers by reference: a number prop a text hole shows (`{this.price.toFixed(2)}`) goes as `~claim` when the text the page
    // shows reads back as it (`Number(text) === value`), which the renderer checks as it writes the page (`__sp.N`).
    let mut txn: Vec<(&MemberInfo, usize)> = Vec::new();
    if !is_parent {
        let mut k = 0usize;
        for p in pieces {
            if let Piece::Text(e) = p {
                let e = e.trim();
                let m = members.iter().find(|m| {
                    m.is_prop
                        && m.prop_type == PropType::Number
                        && e.strip_prefix(m.var.as_str()).is_some_and(|r| r.is_empty() || r.starts_with('.'))
                });
                if let Some(m) = m {
                    if !txn.iter().any(|(x, _)| std::ptr::eq(*x, m)) {
                        txn.push((m, claims_after_static + k));
                    }
                }
                k += 1;
            }
        }
    }

    if !is_parent {
        // LEAF PATH: try ultra-fast fused path when eligible; split cold path into `static __ssrSlow`
        // so `static __ssr` stays compact enough for V8 TurboFan to inline into parent `.map()` loops.
        if lead_stmts.is_empty()
            && emit_leaf_fast_path(
                &mut out,
                class_name,
                tag,
                host_class,
                has_style,
                members,
                pieces,
                events,
                claims_after_static,
                tx,
                &txn,
            )
        {
            let m_params: Vec<String> = members.iter().map(|m| m.var.clone()).collect();
            let param_list = if m_params.is_empty() {
                "__sp, __rn, __a".to_owned()
            } else {
                format!("{}, __sp, __rn, __a", m_params.join(", "))
            };
            out.push_str(&format!("return {class_name}.__ssrSlow({param_list}); "));
            out.push_str("} ");
            out.push_str(&format!("static __ssrSlow({param_list}) {{ "));
            emit_leaf_body(
                &mut out,
                class_name,
                tag,
                host_class,
                has_style,
                members,
                pieces,
                events,
                claims_after_static,
                tx,
                &txn,
            );
        } else {
            emit_leaf_body(
                &mut out,
                class_name,
                tag,
                host_class,
                has_style,
                members,
                pieces,
                events,
                claims_after_static,
                tx,
                &txn,
            );
        }
    } else {
        // PARENT PATH: register host + state in document order, then emit children/lists.
        emit_parent_body(
            &mut out,
            class_name,
            tag,
            host_class,
            has_style,
            members,
            pieces,
            events,
            claims_after_static,
        );
    }

    out.push_str("} ");
    let mut tx_entries: Vec<String> = Vec::new();
    if let Some((m, claim)) = tx {
        tx_entries.push(format!("{}: {claim}", json(&m.name)));
    }
    for (m, claim) in &txn {
        tx_entries.push(format!("{}: {}", json(&m.name), -(*claim as i64) - 1));
    }
    if !tx_entries.is_empty() {
        out.push_str(&format!(" static __tx = {{ {} }}; ", tx_entries.join(", ")));
    }
    out
}

fn emit_prop_coercion(out: &mut String, m: &MemberInfo, p_get: &str) {
    let v = &m.var;
    match m.prop_type {
        PropType::String => {
            if m.default.is_string() {
                out.push_str(&format!(
                    "const __t = {p_get}; {v} = typeof __t === \"string\" ? __t : (__t === null ? \"\" : (typeof __t === \"object\" || typeof __t === \"function\" ? __t : String(__t))); "
                ));
            } else {
                out.push_str(&format!(
                    "const __t = {p_get}; {v} = __t == null || typeof __t === \"string\" || typeof __t === \"object\" || typeof __t === \"function\" ? __t : String(__t); "
                ));
            }
        }
        PropType::Number => {
            out.push_str(&format!(
                "const __t = {p_get}; {v} = typeof __t === \"number\" ? __t : (__t == null || typeof __t === \"object\" || typeof __t === \"function\" ? __t : parseFloat(__t)); "
            ));
        }
        PropType::Boolean => {
            out.push_str(&format!(
                "const __t = {p_get}; {v} = __t == null || typeof __t === \"object\" || typeof __t === \"function\" ? __t : (__t === \"\" || !!__t); "
            ));
        }
        PropType::Any | PropType::Unknown => {
            if m.default.is_string() {
                out.push_str(&format!("{v} = {p_get} === null ? \"\" : {p_get}; "));
            } else {
                out.push_str(&format!("{v} = {p_get}; "));
            }
        }
    }
}

fn emit_host_bookkeeping(
    out: &mut String,
    class_name: &str,
    tag: &str,
    has_style: bool,
    members: &[MemberInfo],
    events: &[(&'static str, bool, usize)],
    tx: Option<(&MemberInfo, usize)>,
    txn: &[(&MemberInfo, usize)],
) {
    let tag_q = json(tag);
    out.push_str("const __id = ++__sp.next; ");
    out.push_str(&format!(
        "if (__sp.lastTag !== {tag_q}) {{ __sp.seen.add({tag_q}); __sp.lastTag = {tag_q}; }} "
    ));
    if has_style {
        out.push_str(&format!(
            "if (!__sp.done.has({tag_q})) __sp.sty({tag_q}, {class_name}.__meta.style); "
        ));
    }
    let has_non_delegated = events.iter().any(|(_, del, _)| !*del);
    if !events.is_empty() {
        out.push_str("if (__sp.buf === null) { ");
        for &(et, _, count) in events {
            let et_q = json(et);
            out.push_str(&format!("__sp.listen[{et_q}] = (__sp.listen[{et_q}] | 0) + {count}; "));
        }
        out.push_str("} ");
    }
    out.push_str("let __now = false; ");
    out.push_str("if (__sp.resume) { ");
    for &(et, del, _) in events {
        if del {
            let et_q = json(et);
            out.push_str(&format!(
                "if (__sp.lastType !== {et_q}) {{ __sp.types.add({et_q}); __sp.lastType = {et_q}; __sp.lastNow = false; }} "
            ));
        } else {
            out.push_str("__now = true; ");
        }
    }
    if members.is_empty() {
        if has_non_delegated {
            out.push_str(&format!("if (__now) __sp.eager.add({tag_q}); "));
        }
        out.push_str("if (__sp.bare) { if (__sp.buf !== null) __sp.buf += \",0\"; else __sp.state.push(\"0\"); } ");
    } else {
        out.push_str("let __st = \"\", __np = false, __rf = \"\"; ");
        for (idx, m) in members.iter().enumerate() {
            let v = &m.var;
            let def = m.default.js_expr();
            let key_first = json(&format!("\"{}\":", m.name));
            let key_next = json(&format!(",\"{}\":", m.name));
            let cond = if idx == 0 {
                format!("{v} !== {def}")
            } else {
                format!("!__np && {v} !== {def}")
            };
            out.push_str(&format!("if ({cond}) {{ "));
            let num = txn.iter().find(|(t, _)| std::ptr::eq(*t, m)).map(|(_, c)| *c);
            let str_ref = tx.is_some_and(|(t, _)| std::ptr::eq(t, m));
            let by_ref = str_ref || num.is_some();
            if let Some(c) = num {
                let r = json(&format!("{}:{}", json(&m.name), -(c as i64) - 1));
                out.push_str(&format!("if (__sp.M(__in, {c}, {v})) __rf += (__rf ? \",\" : \"\") + {r}; else {{ "));
            } else if let Some((_, claim)) = tx.filter(|_| str_ref) {
                out.push_str(&format!("if (__sp.R({v})) __rf += (__rf ? \",\" : \"\") + {}; else {{ ", json(&format!("{}:{claim}", json(&m.name)))));
            }
            match m.prop_type {
                PropType::String => {
                    out.push_str(&format!(
                        "const __j = typeof {v} === \"string\" ? __sp.js({v}) : __sp.j({v}); "
                    ));
                }
                PropType::Number => {
                    out.push_str(&format!(
                        "const __j = typeof {v} === \"number\" ? (Number.isFinite({v}) ? \"\" + {v} : null) : __sp.j({v}); "
                    ));
                }
                PropType::Boolean => {
                    out.push_str(&format!(
                        "const __j = typeof {v} === \"boolean\" ? ({v} ? \"true\" : \"false\") : __sp.j({v}); "
                    ));
                }
                _ => {
                    out.push_str(&format!("const __j = __sp.j({v}); "));
                }
            }
            if idx == 0 {
                out.push_str(&format!("if (__j === null) __np = true; else __st = {key_first} + __j; "));
            } else {
                out.push_str(&format!(
                    "if (__j === null) __np = true; else __st += (__st ? {key_next} : {key_first}) + __j; "
                ));
            }
            if by_ref {
                out.push_str("} ");
            }
            out.push_str("} ");
        }
        if tx.is_some() || !txn.is_empty() {
            out.push_str("if (__rf) __st += (__st ? \",\\\"#\\\":{\" : \"\\\"#\\\":{\") + __rf + \"}\"; ");
        }
        out.push_str("if (__np) { __now = true; __sp.stateless++; } ");
        out.push_str(&format!("if (__now) __sp.eager.add({tag_q}); "));
        out.push_str(
            "if (__sp.buf !== null) { if (__sp.bare) __sp.buf += __np || !__st ? \",0\" : \",{\" + __st + \"}\"; else if (!__np && __st) __sp.buf += ',\"' + __id + '\":{' + __st + \"}\"; } \
             else { if (__sp.bare) __sp.state.push(__np || !__st ? \"0\" : \"{\" + __st + \"}\"); else if (!__np && __st) __sp.state[__id] = '\"' + __id + '\":{' + __st + \"}\"; } "
        );
    }
    out.push_str("} ");
}

/// Checks if a text expression in a leaf component is statically guaranteed to produce safe,
/// non-nullish HTML text when the member fast-path guards pass.
fn is_safe_leaf_text(expr: &str, members: &[MemberInfo]) -> bool {
    let e = expr.trim();
    for m in members {
        if e == m.var {
            return (m.is_prop && matches!(m.prop_type, PropType::String | PropType::Number))
                || (!m.is_prop && matches!(m.default, LiteralVal::Num(_) | LiteralVal::Str(_)));
        }
        if m.is_prop && m.prop_type == PropType::Number {
            if let Some(rest) = e.strip_prefix(&m.var) {
                for meth in [".toFixed(", ".toPrecision(", ".toExponential("] {
                    if let Some(inner) = rest.strip_prefix(meth).and_then(|r| r.strip_suffix(')')) {
                        let arg = inner.trim();
                        if arg.is_empty() || arg.bytes().all(|b| b.is_ascii_digit()) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

/// Formats a fast-path prop value directly as JSON (safe string / finite number / boolean).
fn fast_json_expr(m: &MemberInfo) -> String {
    match m.prop_type {
        PropType::String => format!("'\"' + {} + '\"'", m.var),
        PropType::Number => m.var.clone(),
        PropType::Boolean => format!("({} ? \"true\" : \"false\")", m.var),
        _ => unreachable!(),
    }
}

/// Emits a zero-regex-duplication, single-template-literal fast path for pure leaf components
/// when all props have their expected safe primitive types and all states hold their defaults.
/// Returns `true` if the fast path was emitted.
#[allow(clippy::too_many_arguments)]
fn emit_leaf_fast_path(
    out: &mut String,
    class_name: &str,
    tag: &str,
    host_class: &str,
    has_style: bool,
    members: &[MemberInfo],
    pieces: &[Piece],
    events: &[(&'static str, bool, usize)],
    claims_after_static: usize,
    tx: Option<(&MemberInfo, usize)>,
    txn: &[(&MemberInfo, usize)],
) -> bool {
    if events.iter().any(|(_, del, _)| !*del) {
        return false;
    }
    if pieces.iter().any(|p| matches!(p, Piece::DynAttr(_))) {
        return false;
    }
    // Every prop must be typed String/Number/Boolean, and every text expression must be statically safe.
    for m in members {
        if m.is_prop && !matches!(m.prop_type, PropType::String | PropType::Number | PropType::Boolean) {
            return false;
        }
    }
    for p in pieces {
        if let Piece::Text(expr) = p {
            if !is_safe_leaf_text(expr, members) {
                return false;
            }
        }
    }
    // Check if any @State has a string default containing special chars (rare; skip fast path if so).
    for m in members {
        if !m.is_prop {
            if let LiteralVal::Str(s) = &m.default {
                if !plain_text(s) || s.contains('"') || s.contains('\\') {
                    return false;
                }
            }
        }
    }

    let mut guards = vec!["__a === undefined".to_owned(), "__sp.buf !== null".to_owned()];
    let mut props: Vec<&MemberInfo> = Vec::new();
    for m in members {
        if m.is_prop {
            props.push(m);
            match m.prop_type {
                PropType::String => {
                    guards.push(format!("typeof {} === \"string\" && !__sp.S.test({})", m.var, m.var));
                }
                PropType::Number => {
                    guards.push(format!("typeof {} === \"number\" && Number.isFinite({})", m.var, m.var));
                }
                PropType::Boolean => {
                    guards.push(format!("typeof {} === \"boolean\"", m.var));
                }
                _ => return false,
            }
        } else {
            guards.push(format!("{} === {}", m.var, m.default.js_expr()));
        }
    }

    let tag_q = json(tag);
    out.push_str(&format!("if ({}) {{ ", guards.join(" && ")));
    out.push_str("const __id = ++__sp.next; ");
    out.push_str(&format!(
        "if (__sp.lastTag !== {tag_q}) {{ __sp.seen.add({tag_q}); __sp.lastTag = {tag_q}; }} "
    ));
    if has_style {
        out.push_str(&format!(
            "if (!__sp.done.has({tag_q})) __sp.sty({tag_q}, {class_name}.__meta.style); "
        ));
    }

    let rb_start = out.len();
    out.push_str("if (__sp.resume) { ");
    for &(et, _, _) in events {
        let et_q = json(et);
        out.push_str(&format!(
            "if (__sp.lastType !== {et_q}) {{ __sp.types.add({et_q}); __sp.lastType = {et_q}; __sp.lastNow = false; }} "
        ));
    }
    let tx_prop = tx.filter(|(t, _)| props.iter().any(|p| std::ptr::eq(*p, *t)));
    if tx_prop.is_some() || !txn.is_empty() {
        // A member by reference (state-refs.js): the entry as `many` writes it, that member as its claim under `#`.
        out.push_str("let __st = \"\", __rf = \"\"; ");
        for p in &props {
            let dp = p.default.js_expr();
            let vp = fast_json_expr(p);
            let kf = json(&format!("\"{}\":", p.name));
            let kn = json(&format!(",\"{}\":", p.name));
            let num = txn.iter().find(|(m, _)| std::ptr::eq(*m, *p)).map(|(_, c)| *c);
            if let Some((_, claim)) = tx_prop.filter(|(tm, _)| std::ptr::eq(*p, *tm)) {
                let r = json(&format!("{}:{claim}", json(&p.name)));
                out.push_str(&format!("if ({} !== {dp}) {{ if (__sp.R({})) __rf += (__rf ? \",\" : \"\") + {r}; else __st += (__st ? {kn} : {kf}) + {vp}; }} ", p.var, p.var));
            } else if let Some(c) = num {
                let r = json(&format!("{}:{}", json(&p.name), -(c as i64) - 1));
                out.push_str(&format!("if ({} !== {dp}) {{ if (__sp.N(__h, {c}, {})) __rf += (__rf ? \",\" : \"\") + {r}; else __st += (__st ? {kn} : {kf}) + {vp}; }} ", p.var, p.var));
            } else {
                out.push_str(&format!("if ({} !== {dp}) __st += (__st ? {kn} : {kf}) + {vp}; ", p.var));
            }
        }
        out.push_str(
            "if (__rf) __st += (__st ? \",\\\"#\\\":{\" : \"\\\"#\\\":{\") + __rf + \"}\"; \
             if (__sp.bare) __sp.buf += __st ? \",{\" + __st + \"}\" : \",0\"; \
             else if (__st) __sp.buf += ',\"' + __id + '\":{' + __st + \"}\"; "
        );
    } else {
    match props.as_slice() {
        [] => {
            out.push_str("if (__sp.bare) __sp.buf += \",0\"; ");
        }
        [p0] => {
            let d0 = p0.default.js_expr();
            let v0 = fast_json_expr(p0);
            let k0 = json(&format!(",{{\"{}\":", p0.name));
            let k0b = json(&format!("\":{{\"{}\":", p0.name));
            out.push_str(&format!(
                "if (__sp.bare) __sp.buf += {} !== {d0} ? {k0} + {v0} + \"}}\" : \",0\"; \
                 else if ({} !== {d0}) __sp.buf += ',\"' + __id + {k0b} + {v0} + \"}}\"; ",
                p0.var, p0.var
            ));
        }
        [p0, p1] => {
            let (d0, d1) = (p0.default.js_expr(), p1.default.js_expr());
            let (v0, v1) = (fast_json_expr(p0), fast_json_expr(p1));
            let k0_only = json(&format!(",{{\"{}\":", p0.name));
            let k1_only = json(&format!(",{{\"{}\":", p1.name));
            let k1_mid = json(&format!(",\"{}\":", p1.name));
            let k0_id = json(&format!("\":{{\"{}\":", p0.name));
            let k1_id = json(&format!("\":{{\"{}\":", p1.name));
            let c0 = format!("{} !== {d0}", p0.var);
            let c1 = format!("{} !== {d1}", p1.var);
            out.push_str(&format!(
                "if (__sp.bare) {{ \
                   if ({c0}) __sp.buf += {c1} ? {k0_only} + {v0} + {k1_mid} + {v1} + \"}}\" : {k0_only} + {v0} + \"}}\"; \
                   else __sp.buf += {c1} ? {k1_only} + {v1} + \"}}\" : \",0\"; \
                 }} else {{ \
                   if ({c0} && {c1}) __sp.buf += ',\"' + __id + {k0_id} + {v0} + {k1_mid} + {v1} + \"}}\"; \
                   else if ({c0}) __sp.buf += ',\"' + __id + {k0_id} + {v0} + \"}}\"; \
                   else if ({c1}) __sp.buf += ',\"' + __id + {k1_id} + {v1} + \"}}\"; \
                 }} "
            ));
        }
        many => {
            out.push_str("let __st = \"\"; ");
            for (idx, p) in many.iter().enumerate() {
                let dp = p.default.js_expr();
                let vp = fast_json_expr(p);
                let kf = json(&format!("\"{}\":", p.name));
                let kn = json(&format!(",\"{}\":", p.name));
                if idx == 0 {
                    out.push_str(&format!("if ({} !== {dp}) __st = {kf} + {vp}; ", p.var));
                } else {
                    out.push_str(&format!("if ({} !== {dp}) __st += (__st ? {kn} : {kf}) + {vp}; ", p.var));
                }
            }
            out.push_str(
                "if (__sp.bare) __sp.buf += __st ? \",{\" + __st + \"}\" : \",0\"; \
                 else if (__st) __sp.buf += ',\"' + __id + '\":{' + __st + \"}\"; "
            );
        }
    }
    }
    out.push_str("} ");
    // With numbers by reference the state is written after the markup, which it is checked against.
    let resume_block = if txn.is_empty() { None } else { Some(out.split_off(rb_start)) };

    // Fuse host open tag + leading static HTML + first claim into compact prefix, and constant-fold
    // `@State` literal defaults right into the static HTML strings!
    let mut parts: Vec<String> = Vec::new();
    let mut t_ordinal = 0usize;
    for piece in pieces {
        match piece {
            Piece::Str(s) => parts.push(json(s)),
            Piece::Text(expr) => {
                let claim = claims_after_static + t_ordinal;
                parts.push(json(&format!("<!--^t{claim}-->")));
                let trimmed = expr.trim();
                let folded = members.iter().find(|m| !m.is_prop && m.var == trimmed).and_then(|m| match &m.default {
                    LiteralVal::Num(s) => Some(json(s)),
                    LiteralVal::Str(s) => Some(json(s)),
                    _ => None,
                });
                parts.push(folded.unwrap_or_else(|| format!("({expr})")));
                t_ordinal += 1;
            }
            _ => {}
        }
    }
    parts.push(json(&format!("<!--^0--></{tag}>")));

    // Extract merged leading constant string (before the first dynamic expression) to fuse with host open tag!
    let mut merged: Vec<String> = Vec::new();
    let mut cur_str: Option<String> = None;
    for p in &parts {
        if let Ok(s) = serde_json::from_str::<String>(p) {
            match &mut cur_str {
                Some(acc) => acc.push_str(&s),
                None => cur_str = Some(s),
            }
        } else {
            if let Some(acc) = cur_str.take() {
                merged.push(json(&acc));
            }
            merged.push(p.clone());
        }
    }
    if let Some(acc) = cur_str.take() {
        merged.push(json(&acc));
    }

    let (lead_const, rest_parts) = match merged.first().and_then(|s| serde_json::from_str::<String>(s).ok()) {
        Some(s) => (s, &merged[1..]),
        None => (String::new(), &merged[..]),
    };

    let open_head = format!("<{tag}{host_class}");
    let bare_no_rn = json(&format!("{open_head} s-rs>{lead_const}"));
    let bare_head = json(&open_head);
    let bare_tail = json(&format!(" s-rs>{lead_const}"));
    let id_no_rn = json(&format!("{open_head} s-rs=\""));
    let id_tail = json(&format!("\">{lead_const}"));

    let prefix_expr = format!(
        "(__sp.bare ? (__rn === \"\" ? {bare_no_rn} : {bare_head} + __rn + {bare_tail}) : (__rn === \"\" ? {id_no_rn} + __id + {id_tail} : {bare_head} + __rn + ' s-rs=\"' + __id + {id_tail}))"
    );

    let html_expr = if rest_parts.is_empty() { prefix_expr } else { format!("{prefix_expr} + {}", rest_parts.join(" + ")) };
    match resume_block {
        Some(rb) => out.push_str(&format!("const __h = {html_expr}; {rb}return __h; }} ")),
        None => out.push_str(&format!("return {html_expr}; }} ")),
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn emit_leaf_body(
    out: &mut String,
    class_name: &str,
    tag: &str,
    host_class: &str,
    has_style: bool,
    members: &[MemberInfo],
    pieces: &[Piece],
    events: &[(&'static str, bool, usize)],
    claims_after_static: usize,
    tx: Option<(&MemberInfo, usize)>,
    txn: &[(&MemberInfo, usize)],
) {
    // Evaluate all dynamic text and attribute expressions once, in document order.
    let mut text_vars: Vec<(usize, String)> = Vec::new();
    let mut attr_vars: Vec<(usize, String, String)> = Vec::new(); // (piece_idx, var_name, attr_name)
    let mut vi = 0usize;
    for (pi, piece) in pieces.iter().enumerate() {
        match piece {
            Piece::Text(expr) => {
                let vn = format!("__v{vi}");
                out.push_str(&format!("const {vn} = {expr}, __t{vi} = typeof {vn}; "));
                text_vars.push((pi, vn));
                vi += 1;
            }
            Piece::DynAttr(da) => {
                let vn = format!("__v{vi}");
                out.push_str(&format!("const {vn} = {}, __t{vi} = typeof {vn}; ", da.expr));
                // Check bail for attr value immediately (object/function/symbol/bigint).
                out.push_str(&format!(
                    "if (({vn} !== null && __t{vi} === \"object\") || __t{vi} === \"function\" || __t{vi} === \"symbol\" || __t{vi} === \"bigint\") return null; "
                ));
                let an = format!("__da{vi}");
                let attr_space = json(&format!(" {}", da.name));
                let attr_eq = json(&format!(" {}=\"", da.name));
                out.push_str(&format!(
                    "const {an} = ({vn} == null || {vn} === false) ? \"\" : ({vn} === true || {vn} === \"\" ? {attr_space} : (__t{vi} === \"string\" ? {attr_eq} + __sp.ea({vn}) + '\"' : {attr_eq} + {vn} + '\"')); "
                ));
                attr_vars.push((pi, an, da.name.clone()));
                vi += 1;
            }
            _ => {}
        }
    }

    // Check bail for text parts BEFORE mutating `__sp`!
    // Fast path check: all text parts are string or number.
    let mut text_piece_to_idx: HashMap<usize, usize> = HashMap::new();
    let mut attr_piece_to_var: HashMap<usize, String> = HashMap::new();
    let mut ti = 0usize;
    for (pi, piece) in pieces.iter().enumerate() {
        if let Piece::Text(_) = piece {
            text_piece_to_idx.insert(pi, ti);
            ti += 1;
        }
    }
    for (pi, an, _) in &attr_vars {
        attr_piece_to_var.insert(*pi, an.clone());
    }

    // Check for any non-primitive text value before mutating `__sp`.
    let mut text_var_indices: Vec<usize> = Vec::new();
    {
        let mut idx = 0usize;
        for piece in pieces {
            match piece {
                Piece::Text(_) => {
                    text_var_indices.push(idx);
                    idx += 1;
                }
                Piece::DynAttr(_) => {
                    idx += 1;
                }
                _ => {}
            }
        }
    }

    if !text_var_indices.is_empty() {
        let fast_cond = text_var_indices
            .iter()
            .map(|&i| format!("(__t{i} === \"string\" || __t{i} === \"number\")"))
            .collect::<Vec<_>>()
            .join(" && ");
        let bail_cond = text_var_indices
            .iter()
            .map(|&i| format!("((__v{i} !== null && __t{i} === \"object\") || __t{i} === \"function\" || __t{i} === \"symbol\" || __t{i} === \"bigint\")"))
            .collect::<Vec<_>>()
            .join(" || ");
        out.push_str(&format!("const __fast = {fast_cond}; "));
        out.push_str(&format!("if (!__fast && ({bail_cond})) return null; "));

        // Now safe to mutate `__sp` (no bail possible after this point!). With numbers by reference the state is written
        // after the markup, which it is checked against.
        if txn.is_empty() {
            emit_host_bookkeeping(out, class_name, tag, has_style, members, events, tx, &[]);
        }

        // Build inner HTML string.
        let mut fast_parts: Vec<String> = Vec::new();
        let mut t_ordinal = 0usize;
        let mut v_idx = 0usize;
        for (pi, piece) in pieces.iter().enumerate() {
            match piece {
                Piece::Str(s) => fast_parts.push(json(s)),
                Piece::DynAttr(_) => {
                    fast_parts.push(attr_piece_to_var[&pi].clone());
                    v_idx += 1;
                }
                Piece::Text(_) => {
                    let claim = claims_after_static + t_ordinal;
                    let prefix = json(&format!("<!--^t{claim}-->"));
                    // Merge prefix with preceding string literal if possible.
                    fast_parts.push(prefix);
                    fast_parts.push(format!("(__t{v_idx} === \"string\" ? __sp.e(__v{v_idx}) : __v{v_idx})"));
                    t_ordinal += 1;
                    v_idx += 1;
                }
                _ => {}
            }
        }
        fast_parts.push(json("<!--^0-->"));
        let fast_expr = merge_adjacent_json_strings(&fast_parts);

        out.push_str("let __in; ");
        out.push_str(&format!("if (__fast) {{ __in = {fast_expr}; }} else {{ "));
        out.push_str(&format!("let __n = {claims_after_static}; __in = \"\"; "));
        let mut v_idx = 0usize;
        for (pi, piece) in pieces.iter().enumerate() {
            match piece {
                Piece::Str(s) => out.push_str(&format!("__in += {}; ", json(s))),
                Piece::DynAttr(_) => {
                    out.push_str(&format!("__in += {}; ", attr_piece_to_var[&pi]));
                    v_idx += 1;
                }
                Piece::Text(_) => {
                    out.push_str(&format!(
                        "if (__v{v_idx} != null && __v{v_idx} !== false && __v{v_idx} !== true) __in += \"<!--^t\" + __n++ + \"-->\" + (__t{v_idx} === \"string\" ? __sp.e(__v{v_idx}) : __v{v_idx}); "
                    ));
                    v_idx += 1;
                }
                _ => {}
            }
        }
        out.push_str("__in += \"<!--^0-->\"; } ");
        if !txn.is_empty() {
            emit_host_bookkeeping(out, class_name, tag, has_style, members, events, tx, txn);
        }
    } else {
        // Static-only or attr-only leaf (no text parts).
        emit_host_bookkeeping(out, class_name, tag, has_style, members, events, tx, &[]);
        let mut parts: Vec<String> = Vec::new();
        for (pi, piece) in pieces.iter().enumerate() {
            match piece {
                Piece::Str(s) => parts.push(json(s)),
                Piece::DynAttr(_) => parts.push(attr_piece_to_var[&pi].clone()),
                _ => {}
            }
        }
        parts.push(json("<!--^0-->"));
        let expr = merge_adjacent_json_strings(&parts);
        out.push_str(&format!("const __in = {expr}; "));
    }

    emit_host_return(out, tag, host_class);
}

#[allow(clippy::too_many_arguments)]
fn emit_parent_body(
    out: &mut String,
    class_name: &str,
    tag: &str,
    host_class: &str,
    has_style: bool,
    members: &[MemberInfo],
    pieces: &[Piece],
    events: &[(&'static str, bool, usize)],
    claims_after_static: usize,
) {
    emit_host_bookkeeping(out, class_name, tag, has_style, members, events, None, &[]);

    out.push_str(&format!("let __seq = {claims_after_static}, __in = \"\"; "));
    for (pi, piece) in pieces.iter().enumerate() {
        match piece {
            Piece::Str(s) => {
                out.push_str(&format!("__in += {}; ", json(s)));
            }
            Piece::DynAttr(da) => {
                let vn = format!("__v{pi}");
                let tn = format!("__t{pi}");
                let attr_space = json(&format!(" {}", da.name));
                let attr_eq = json(&format!(" {}=\"", da.name));
                out.push_str(&format!(
                    "{{ const {vn} = {}, {tn} = typeof {vn}; if (({vn} !== null && {tn} === \"object\") || {tn} === \"function\" || {tn} === \"symbol\" || {tn} === \"bigint\") return null; \
                     if ({vn} != null && {vn} !== false) __in += {vn} === true || {vn} === \"\" ? {attr_space} : ({tn} === \"string\" ? {attr_eq} + __sp.ea({vn}) + '\"' : {attr_eq} + {vn} + '\"'); }} ",
                    da.expr
                ));
            }
            Piece::Text(expr) => {
                let vn = format!("__v{pi}");
                let tn = format!("__t{pi}");
                out.push_str(&format!(
                    "{{ const {vn} = {expr}, {tn} = typeof {vn}; \
                     if ({tn} === \"string\") __in += \"<!--^t\" + __seq++ + \"-->\" + __sp.e({vn}); \
                     else if ({tn} === \"number\") __in += \"<!--^t\" + __seq++ + \"-->\" + {vn}; \
                     else if ({vn} != null && {vn} !== false && {vn} !== true) return null; }} "
                ));
            }
            Piece::Child { spec, rn } => {
                emit_child_elem(out, spec, rn);
            }
            Piece::List { kind, child } => {
                emit_child_list(out, kind, child);
            }
        }
    }
    out.push_str("__in += \"<!--^0-->\"; ");
    emit_host_return(out, tag, host_class);
}

fn emit_child_elem(out: &mut String, spec: &ChildSpec, rn: &str) {
    let tag_q = json(&spec.tag);
    let prop_names: String = spec
        .props
        .iter()
        .map(|p| p.name.as_str())
        .collect::<Vec<_>>()
        .join(",");
    out.push_str("{ ");
    out.push_str(&format!(
        "const __c = __sp.tag({tag_q}, {}); if (__c === null) return null; ",
        json(&prop_names)
    ));
    if let Some(cls) = &spec.static_class {
        out.push_str(&format!("const __ca = __sp.ca(__c, {}); ", json(cls)));
    }
    let cp_arg = if spec.props.is_empty() {
        "null".to_owned()
    } else {
        let mut fields = Vec::with_capacity(spec.props.len());
        for (i, p) in spec.props.iter().enumerate() {
            out.push_str(&format!("const __pv{i} = {}; ", p.expr));
            out.push_str(&format!(
                "if ((__pv{i} !== null && typeof __pv{i} === \"object\") || typeof __pv{i} === \"function\") return null; "
            ));
            fields.push(format!("{}: __pv{i}", json(&p.name)));
        }
        format!("{{ {} }}", fields.join(", "))
    };
    let rn_q = json(rn);
    if spec.static_class.is_some() {
        out.push_str(&format!("const __ch = __c.__ssr({cp_arg}, __sp, {rn_q}, __ca); "));
    } else {
        out.push_str(&format!("const __ch = __c.__ssr({cp_arg}, __sp, {rn_q}); "));
    }
    out.push_str("if (__ch === null) return null; __in += __ch; } ");
}

fn emit_child_list(out: &mut String, kind: &ListKind, child: &ChildSpec) {
    let tag_q = json(&child.tag);
    let prop_names: String = child
        .props
        .iter()
        .map(|p| p.name.as_str())
        .collect::<Vec<_>>()
        .join(",");
    let has_props = !child.props.is_empty();
    let q: usize = if has_props { 2 } else { 1 };
    let stride = 2 + q;

    out.push_str("{ ");
    match kind {
        ListKind::Map { arr_expr, .. } => {
            out.push_str(&format!("const __arr = {arr_expr}; if (!Array.isArray(__arr)) return null; const __len = __arr.length; "));
        }
        ListKind::ArrayFrom { len_expr, .. } => {
            out.push_str(&format!(
                "const __len = {len_expr}; if (typeof __len !== \"number\" || !Number.isInteger(__len) || __len < 0) return null; "
            ));
        }
    }

    out.push_str("if (__len > 0) { ");
    out.push_str(&format!(
        "const __c = __sp.tag({tag_q}, {}); if (__c === null) return null; ",
        json(&prop_names)
    ));
    let has_ca = child.static_class.is_some();
    if let Some(cls) = &child.static_class {
        out.push_str(&format!("const __ca = __sp.ca(__c, {}); ", json(cls)));
    }
    out.push_str(&format!(
        "const __a0 = __seq; __seq += __len * {stride}; const __last = __seq - 1; \
         const __elide = __sp.resume && (__sp.cid === true || __sp.cid === \"lists\") && __len >= 2; \
         const __st0 = __sp.stateless; "
    ));
    if has_props {
        let init_fields: Vec<String> = child
            .props
            .iter()
            .map(|p| format!("{}: undefined", json(&p.name)))
            .collect();
        out.push_str(&format!("const __cp = {{ {} }}; ", init_fields.join(", ")));
    }
    out.push_str(&format!("let __b = __a0 + 2 * __len + {q} * (__len - 1); "));

    let emit_iter_setup = |buf: &mut String, idx_expr: &str| {
        match kind {
            ListKind::Map { item_param, idx_param, .. } => {
                buf.push_str(&format!("if (!({idx_expr} in __arr)) return null; const {item_param} = __arr[{idx_expr}]; "));
                if let Some(ip) = idx_param {
                    buf.push_str(&format!("const {ip} = {idx_expr}; "));
                }
            }
            ListKind::ArrayFrom { item_param, idx_param, .. } => {
                buf.push_str(&format!("const {item_param} = undefined; "));
                if let Some(ip) = idx_param {
                    buf.push_str(&format!("const {ip} = {idx_expr}; "));
                }
            }
        }
        for (i, p) in child.props.iter().enumerate() {
            buf.push_str(&format!("const __pv{i} = {}; ", p.expr));
            buf.push_str(&format!(
                "if (typeof __pv{i} === \"object\" ? __pv{i} !== null : typeof __pv{i} === \"function\") return null; "
            ));
            buf.push_str(&format!("__cp.{} = __pv{i}; ", p.name));
        }
    };

    let cp_arg = if has_props { "__cp" } else { "null" };
    let ca_arg = if has_ca { ", __ca" } else { "" };
    let rn_expr = if has_props {
        "' r:n=\"' + __b + ',' + (__b + 1) + '\"'"
    } else {
        "' r:n=\"' + __b + '\"'"
    };

    // Entry 0 (always carries full `r:n`).
    out.push_str("let __e0; { ");
    emit_iter_setup(out, "0");
    out.push_str(&format!("__e0 = __c.__ssr({cp_arg}, __sp, {rn_expr}{ca_arg}); if (__e0 === null) return null; }} "));

    // Entries 1..len-1: split hot elided loop vs non-elided loop.
    out.push_str("let __rest = \"\"; ");
    out.push_str("if (__elide) { for (let __i = 1; __i < __len; __i++) { ");
    emit_iter_setup(out, "__i");
    out.push_str(&format!(
        "const __r = __c.__ssr({cp_arg}, __sp, \"\"{ca_arg}); if (__r === null) return null; __rest += __r; }} }} \
         else {{ for (let __i = 1; __i < __len; __i++) {{ __b -= {q}; "
    ));
    emit_iter_setup(out, "__i");
    out.push_str(&format!(
        "const __r = __c.__ssr({cp_arg}, __sp, {rn_expr}{ca_arg}); if (__r === null) return null; \
         __rest += \"<!--^t\" + (__a0 + 2 * __i) + \"-->\" + __r + \"<!--^\" + (__a0 + 2 * __i + 1) + \"-->\"; }} }} "
    ));

    out.push_str("if (__elide && __sp.stateless !== __st0) return null; ");
    out.push_str(
        "const __skip = __sp.resume && __sp.stateless === __st0 \
         ? (__elide ? \"~\" + __last + \":\" + (__len + 2) + \"*\" + __len : \"~\" + __last + \":\" + (3 * __len)) \
         : \"\"; "
    );
    out.push_str("__in += \"<!--^t\" + __a0 + __skip + \"-->\" + __e0 + \"<!--^\" + (__a0 + 1) + \"-->\" + __rest; ");
    out.push_str("} } ");
}

fn emit_host_return(out: &mut String, tag: &str, host_class: &str) {
    let open = json(&format!("<{tag}"));
    let cls = json(host_class);
    let close = json(&format!("</{tag}>"));
    out.push_str(&format!(
        "return {open} + (__a || {cls}) + __rn + \" s-rs\" + (__sp.bare ? \"\" : '=\"' + __id + '\"') + (__now ? \" s-rh\" : \"\") + \">\" + __in + {close}; "
    ));
}

/// Merges adjacent JSON string literals in a `+` expression into single string literals.
fn merge_adjacent_json_strings(parts: &[String]) -> String {
    let mut merged: Vec<String> = Vec::with_capacity(parts.len());
    let mut cur_str: Option<String> = None;
    for p in parts {
        if let Ok(s) = serde_json::from_str::<String>(p) {
            match &mut cur_str {
                Some(acc) => acc.push_str(&s),
                None => cur_str = Some(s),
            }
        } else {
            if let Some(acc) = cur_str.take() {
                merged.push(json(&acc));
            }
            merged.push(p.clone());
        }
    }
    if let Some(acc) = cur_str.take() {
        merged.push(json(&acc));
    }
    if merged.is_empty() {
        "\"\"".to_owned()
    } else {
        merged.join(" + ")
    }
}

struct TreeBuilder<'a> {
    source: &'a str,
    member_vars: &'a HashMap<&'a str, &'a str>,
    scope_class: Option<&'a str>,
    host_name: &'a str,
    fragment_name: &'a str,
}

impl<'a> TreeBuilder<'a> {
    fn tag_name(&self, el: &JSXElement) -> Option<String> {
        match &el.opening_element.name {
            JSXElementName::Identifier(id) => Some(id.name.to_string()),
            JSXElementName::IdentifierReference(id) => Some(id.name.to_string()),
            _ => None,
        }
    }

    fn is_functional(&self, el: &JSXElement) -> bool {
        match &el.opening_element.name {
            JSXElementName::IdentifierReference(id) => {
                let n = id.name.as_str();
                n != self.host_name && n != self.fragment_name
            }
            JSXElementName::MemberExpression(_) => true,
            _ => false,
        }
    }

    fn build_root_element(&mut self, el: &JSXElement) -> Option<Vec<SsrNode>> {
        if self.is_functional(el) {
            return None;
        }
        let tag = self.tag_name(el)?;
        if tag == self.host_name {
            return None;
        }
        if tag == self.fragment_name {
            return self.build_children(&el.children, false, false, false, true);
        }
        Some(vec![self.build_element(el, false, false, false, true)?])
    }

    fn build_element(
        &mut self,
        el: &JSXElement,
        in_p: bool,
        in_a: bool,
        in_button: bool,
        root: bool,
    ) -> Option<SsrNode> {
        if self.is_functional(el) {
            return None;
        }
        let tag = self.tag_name(el)?;
        if tag == self.host_name || tag == self.fragment_name || tag == "slot" {
            return None;
        }
        if tag.contains('-') {
            return Some(SsrNode::ChildElem(self.build_child_spec(el, &tag, root, None, None)?));
        }
        if !TAGS.contains(&tag.as_str()) {
            return None;
        }
        if in_p && CLOSES_P.contains(&tag.as_str()) {
            return None;
        }
        if (in_a && tag == "a") || (in_button && tag == "button") {
            return None;
        }
        if VOID.contains(&tag.as_str()) && !el.children.is_empty() {
            return None;
        }

        let mut attrs: Vec<(String, Option<String>)> = Vec::new();
        let mut dyn_attrs: Vec<DynAttr> = Vec::new();
        let mut events: Vec<(&'static str, bool)> = Vec::new();
        let mut pending_scope = self.scope_class.map(|s| s.to_owned());

        for item in &el.opening_element.attributes {
            let JSXAttributeItem::Attribute(attr) = item else {
                return None; // spread
            };
            let raw_name = jsx_attr_name(attr)?;
            if raw_name == "key" {
                if !root || !self.validate_pure_key(attr, None, None) {
                    return None;
                }
                continue;
            }
            let html_name = match raw_name.as_str() {
                "className" => "class".to_owned(),
                "htmlFor" => "for".to_owned(),
                _ => raw_name.clone(),
            };

            // Check static attribute first (exact match to `fine.rs::static_or_part`).
            let simple = !html_name.chars().any(|c| c.is_ascii_uppercase()) && !html_name.starts_with("on");
            match &attr.value {
                None if simple => {
                    if !plain_attr_name(&html_name) || attrs.iter().any(|(n, _)| n == &html_name) {
                        return None;
                    }
                    attrs.push((html_name, None));
                    continue;
                }
                Some(JSXAttributeValue::StringLiteral(s)) if simple => {
                    let raw = &self.source[s.span.start as usize + 1..s.span.end as usize - 1];
                    if !plain_attr_name(&html_name)
                        || !plain_attr_value(raw)
                        || attrs.iter().any(|(n, _)| n == &html_name)
                    {
                        return None;
                    }
                    if html_name == "class" {
                        if let Some(sc) = pending_scope.take() {
                            attrs.push(("class".to_owned(), Some(format!("{raw} {sc}"))));
                            continue;
                        }
                    }
                    attrs.push((html_name, Some(raw.to_owned())));
                    continue;
                }
                _ => {}
            }

            // Event handler?
            if raw_name.len() > 2
                && raw_name.starts_with("on")
                && (raw_name.as_bytes()[2].is_ascii_uppercase() || raw_name.as_bytes()[2] == b'-')
            {
                let (dom_type, delegated) = lookup_event(&raw_name)?;
                let Some(JSXAttributeValue::ExpressionContainer(c)) = &attr.value else {
                    return None;
                };
                let expr = unwrap_parens(c.expression.as_expression()?);
                // Must be an inline function literal (known truthy, zero closure allocation).
                if !matches!(expr, Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_)) {
                    return None;
                }
                events.push((dom_type, delegated));
                continue;
            }

            // Dynamic `aria-*` / `data-*` attribute?
            if (raw_name.starts_with("aria-") || raw_name.starts_with("data-"))
                && plain_attr_name(&raw_name)
                && !attrs.iter().any(|(n, _)| n == &raw_name)
                && !dyn_attrs.iter().any(|d| d.name == raw_name)
            {
                let expr_str = match &attr.value {
                    None => "true".to_owned(),
                    Some(JSXAttributeValue::StringLiteral(s)) => json(&s.value),
                    Some(JSXAttributeValue::ExpressionContainer(c)) => {
                        let e = c.expression.as_expression()?;
                        if has_jsx_expr(e) {
                            return None;
                        }
                        rewrite_expr(e, self.source, self.member_vars)?
                    }
                    _ => return None,
                };
                dyn_attrs.push(DynAttr { name: raw_name, expr: expr_str });
                continue;
            }

            // Any other dynamic attr (`class={...}`, `style={...}`, `ref`, `href={...}`, etc.): bail.
            return None;
        }

        if let Some(sc) = pending_scope.take() {
            attrs.push(("class".to_owned(), Some(sc)));
        }

        let kids = if VOID.contains(&tag.as_str()) {
            Vec::new()
        } else {
            self.build_children(
                &el.children,
                in_p || tag == "p",
                in_a || tag == "a",
                in_button || tag == "button",
                false,
            )?
        };

        Some(SsrNode::Elem { tag, attrs, dyn_attrs, events, kids })
    }

    fn build_child_spec(
        &mut self,
        el: &JSXElement,
        tag: &str,
        allow_key: bool,
        item_param: Option<&str>,
        idx_param: Option<&str>,
    ) -> Option<ChildSpec> {
        if !plain_custom_tag(tag) || !el.children.is_empty() {
            return None;
        }
        let mut static_class: Option<String> = None;
        let mut props: Vec<ChildProp> = Vec::new();
        let mut pending_scope = self.scope_class.map(|s| s.to_owned());

        for item in &el.opening_element.attributes {
            let JSXAttributeItem::Attribute(attr) = item else {
                return None;
            };
            let raw_name = jsx_attr_name(attr)?;
            if raw_name == "key" {
                if !allow_key || !self.validate_pure_key(attr, item_param, idx_param) {
                    return None;
                }
                continue;
            }

            let html_name = match raw_name.as_str() {
                "className" => "class".to_owned(),
                "htmlFor" => "for".to_owned(),
                _ => raw_name.clone(),
            };

            // On custom elements, `fine.rs` treats static `class`/`id`/`slot`/`style`/`part` as HTML attrs.
            if matches!(html_name.as_str(), "class" | "id" | "slot" | "style" | "part") {
                if html_name == "class" {
                    if let Some(JSXAttributeValue::StringLiteral(s)) = &attr.value {
                        let raw = &self.source[s.span.start as usize + 1..s.span.end as usize - 1];
                        if !plain_attr_value(raw) || static_class.is_some() {
                            return None;
                        }
                        static_class = Some(match pending_scope.take() {
                            Some(sc) => format!("{raw} {sc}"),
                            None => raw.to_owned(),
                        });
                        continue;
                    }
                }
                return None;
            }
            if matches!(raw_name.as_str(), "ref")
                || (raw_name.len() > 2
                    && raw_name.starts_with("on")
                    && (raw_name.as_bytes()[2].is_ascii_uppercase() || raw_name.as_bytes()[2] == b'-'))
            {
                return None;
            }
            if !is_ident(&raw_name) || props.iter().any(|p| p.name == raw_name) {
                return None;
            }

            let expr_str = match &attr.value {
                None => "true".to_owned(),
                Some(JSXAttributeValue::StringLiteral(s)) => json(&s.value),
                Some(JSXAttributeValue::ExpressionContainer(c)) => {
                    let e = c.expression.as_expression()?;
                    if has_jsx_expr(e) {
                        return None;
                    }
                    rewrite_expr(e, self.source, self.member_vars)?
                }
                _ => return None,
            };
            props.push(ChildProp { name: raw_name, expr: expr_str });
        }

        if let Some(sc) = pending_scope.take() {
            static_class = Some(sc);
        }

        Some(ChildSpec { tag: tag.to_owned(), static_class, props })
    }

    /// Validates a `key` attribute so omitted key evaluation cannot skip side effects or DOM reads.
    fn validate_pure_key(
        &self,
        attr: &JSXAttribute,
        item_param: Option<&str>,
        idx_param: Option<&str>,
    ) -> bool {
        match &attr.value {
            None | Some(JSXAttributeValue::StringLiteral(_)) => true,
            Some(JSXAttributeValue::ExpressionContainer(c)) => {
                let Some(e) = c.expression.as_expression() else {
                    return true;
                };
                if has_jsx_expr(e) || rewrite_expr(e, self.source, self.member_vars).is_none() {
                    return false;
                }
                is_pure_key_expr(e, item_param, idx_param)
            }
            _ => false,
        }
    }

    fn build_children(
        &mut self,
        children: &[JSXChild],
        in_p: bool,
        in_a: bool,
        in_button: bool,
        _top: bool,
    ) -> Option<Vec<SsrNode>> {
        let mut out: Vec<SsrNode> = Vec::new();
        for child in children {
            match child {
                JSXChild::Text(t) => {
                    let cleaned = clean_jsx_text(t.span.source_text(self.source));
                    if cleaned.is_empty() {
                        continue;
                    }
                    if !plain_text(&cleaned) {
                        return None;
                    }
                    if let Some(SsrNode::Text(prev)) = out.last_mut() {
                        prev.push_str(&cleaned);
                    } else {
                        out.push(SsrNode::Text(cleaned));
                    }
                }
                JSXChild::Element(el) => {
                    if self.tag_name(el).as_deref() == Some(self.fragment_name) {
                        let sub = self.build_children(&el.children, in_p, in_a, in_button, false)?;
                        merge_nodes(&mut out, sub);
                    } else {
                        out.push(self.build_element(el, in_p, in_a, in_button, false)?);
                    }
                }
                JSXChild::Fragment(f) => {
                    let sub = self.build_children(&f.children, in_p, in_a, in_button, false)?;
                    merge_nodes(&mut out, sub);
                }
                JSXChild::ExpressionContainer(c) => {
                    let Some(expr) = c.expression.as_expression() else {
                        continue; // JSX comment `{/* ... */}`
                    };
                    if let Some(list_node) = self.try_child_list(expr) {
                        out.push(list_node);
                    } else if !has_jsx_expr(expr) {
                        let rewritten = rewrite_expr(expr, self.source, self.member_vars)?;
                        out.push(SsrNode::TextExpr(rewritten));
                    } else {
                        return None;
                    }
                }
                JSXChild::Spread(_) => return None,
            }
        }
        Some(out)
    }

    /// Recognizes `arr.map((i[, idx]) => <child-tag ... />)` and
    /// `Array.from({ length: n }, (_, i) => <child-tag ... />)`.
    fn try_child_list(&mut self, expr: &Expression) -> Option<SsrNode> {
        let Expression::CallExpression(call) = unwrap_parens(expr) else {
            return None;
        };
        if call.optional {
            return None;
        }
        let Expression::StaticMemberExpression(member) = &call.callee else {
            return None;
        };
        if member.optional {
            return None;
        }
        match member.property.name.as_str() {
            "map" if call.arguments.len() == 1 => {
                if has_jsx_expr(&member.object) {
                    return None;
                }
                let arr_expr = rewrite_expr(&member.object, self.source, self.member_vars)?;
                let cb_expr = call.arguments[0].as_expression()?;
                let (item_param, idx_param, child_el) = parse_list_callback(cb_expr)?;
                if self.is_functional(child_el) {
                    return None;
                }
                let tag = self.tag_name(child_el)?;
                if !tag.contains('-') {
                    return None;
                }
                let child = self.build_child_spec(child_el, &tag, true, Some(&item_param), idx_param.as_deref())?;
                Some(SsrNode::ChildList {
                    kind: ListKind::Map { arr_expr, item_param, idx_param },
                    child,
                })
            }
            "from" if call.arguments.len() == 2 => {
                let Expression::Identifier(arr_id) = &member.object else {
                    return None;
                };
                if arr_id.name != "Array" {
                    return None;
                }
                let Expression::ObjectExpression(obj) = unwrap_parens(call.arguments[0].as_expression()?) else {
                    return None;
                };
                if obj.properties.len() != 1 {
                    return None;
                }
                let ObjectPropertyKind::ObjectProperty(prop) = &obj.properties[0] else {
                    return None;
                };
                if prop.computed || prop.method || property_key_name(&prop.key).as_deref() != Some("length") {
                    return None;
                }
                if has_jsx_expr(&prop.value) {
                    return None;
                }
                let len_expr = rewrite_expr(&prop.value, self.source, self.member_vars)?;
                let cb_expr = call.arguments[1].as_expression()?;
                let (item_param, idx_param, child_el) = parse_list_callback(cb_expr)?;
                if self.is_functional(child_el) {
                    return None;
                }
                let tag = self.tag_name(child_el)?;
                if !tag.contains('-') {
                    return None;
                }
                let child = self.build_child_spec(child_el, &tag, true, Some(&item_param), idx_param.as_deref())?;
                Some(SsrNode::ChildList {
                    kind: ListKind::ArrayFrom { len_expr, item_param, idx_param },
                    child,
                })
            }
            _ => None,
        }
    }
}

fn parse_list_callback<'a>(expr: &'a Expression<'a>) -> Option<(String, Option<String>, &'a JSXElement<'a>)> {
    let Expression::ArrowFunctionExpression(arrow) = unwrap_parens(expr) else {
        return None;
    };
    if arrow.r#async || arrow.params.rest.is_some() || arrow.params.items.is_empty() || arrow.params.items.len() > 2 {
        return None;
    }
    let param_name = |p: &FormalParameter| -> Option<String> {
        let BindingPattern::BindingIdentifier(id) = &p.pattern else {
            return None;
        };
        let name = id.name.to_string();
        if name.starts_with("__") {
            return None;
        }
        Some(name)
    };
    let item_param = param_name(&arrow.params.items[0])?;
    let idx_param = if arrow.params.items.len() == 2 {
        let n = param_name(&arrow.params.items[1])?;
        if n == item_param {
            return None;
        }
        Some(n)
    } else {
        None
    };

    let body_expr = match &arrow.body {
        ArrowFunctionBody::FunctionBody(body) => {
            if body.statements.len() != 1 {
                return None;
            }
            let Statement::ReturnStatement(ret) = &body.statements[0] else {
                return None;
            };
            ret.argument.as_ref()?
        }
        other => other.as_expression()?,
    };

    let Expression::JSXElement(el) = unwrap_parens(body_expr) else {
        return None;
    };
    Some((item_param, idx_param, el))
}

fn merge_nodes(dst: &mut Vec<SsrNode>, src: Vec<SsrNode>) {
    for n in src {
        if let SsrNode::Text(s) = n {
            if let Some(SsrNode::Text(prev)) = dst.last_mut() {
                prev.push_str(&s);
            } else {
                dst.push(SsrNode::Text(s));
            }
        } else {
            dst.push(n);
        }
    }
}

fn is_pure_key_expr(expr: &Expression, item_param: Option<&str>, idx_param: Option<&str>) -> bool {
    match unwrap_parens(expr) {
        Expression::StringLiteral(_)
        | Expression::NumericLiteral(_)
        | Expression::BooleanLiteral(_)
        | Expression::NullLiteral(_) => true,
        Expression::Identifier(id) => {
            let n = id.name.as_str();
            item_param == Some(n) || idx_param == Some(n)
        }
        Expression::StaticMemberExpression(m) => match unwrap_parens(&m.object) {
            Expression::ThisExpression(_) => true,
            Expression::Identifier(id) => item_param == Some(id.name.as_str()),
            _ => false,
        },
        Expression::TemplateLiteral(t) => {
            t.expressions.iter().all(|e| is_pure_key_expr(e, item_param, idx_param))
        }
        Expression::BinaryExpression(b) => {
            is_pure_key_expr(&b.left, item_param, idx_param)
                && is_pure_key_expr(&b.right, item_param, idx_param)
        }
        _ => false,
    }
}

fn unwrap_parens<'a>(mut expr: &'a Expression<'a>) -> &'a Expression<'a> {
    while let Expression::ParenthesizedExpression(p) = expr {
        expr = &p.expression;
    }
    expr
}

fn parse_literal(expr: &Expression) -> Option<LiteralVal> {
    let mut e = expr;
    loop {
        match e {
            Expression::ParenthesizedExpression(p) => e = &p.expression,
            Expression::TSAsExpression(a) => e = &a.expression,
            Expression::TSSatisfiesExpression(s) => e = &s.expression,
            _ => break,
        }
    }
    match e {
        Expression::StringLiteral(s) => Some(LiteralVal::Str(s.value.to_string())),
        Expression::BooleanLiteral(b) => Some(LiteralVal::Bool(b.value)),
        Expression::NullLiteral(_) => Some(LiteralVal::Null),
        Expression::Identifier(id) if id.name == "undefined" => Some(LiteralVal::Undefined),
        Expression::NumericLiteral(n) if n.value.is_finite() => {
            Some(LiteralVal::Num(format_js_num(n.value)))
        }
        Expression::UnaryExpression(u) => {
            let Expression::NumericLiteral(n) = &u.argument else {
                return None;
            };
            if !n.value.is_finite() {
                return None;
            }
            match u.operator {
                UnaryOperator::UnaryNegation => {
                    Some(LiteralVal::Num(format_js_num(-n.value)))
                }
                UnaryOperator::UnaryPlus => Some(LiteralVal::Num(format_js_num(n.value))),
                _ => None,
            }
        }
        _ => None,
    }
}

fn format_js_num(v: f64) -> String {
    if v == 0.0 {
        "0".to_owned()
    } else if v.fract() == 0.0 && v.abs() < 9_007_199_254_740_992.0 {
        format!("{:.0}", v)
    } else {
        v.to_string()
    }
}

fn default_matches_prop_type(lit: &LiteralVal, ty: PropType) -> bool {
    match (ty, lit) {
        (_, LiteralVal::Undefined | LiteralVal::Null) => true,
        (PropType::String, LiteralVal::Str(_)) => true,
        (PropType::Number, LiteralVal::Num(_)) => true,
        (PropType::Boolean, LiteralVal::Bool(_)) => true,
        (PropType::Any | PropType::Unknown, _) => true,
        _ => false,
    }
}

fn is_ident(s: &str) -> bool {
    let mut cs = s.chars();
    cs.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
        && cs.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
        && !s.starts_with("__")
}

fn plain_custom_tag(s: &str) -> bool {
    let mut cs = s.chars();
    s.contains('-')
        && cs.next().is_some_and(|c| c.is_ascii_lowercase())
        && cs.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn plain_attr_name(s: &str) -> bool {
    let mut cs = s.chars();
    cs.next().is_some_and(|c| c.is_ascii_lowercase())
        && cs.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && s != "rs"
}

fn plain_attr_value(s: &str) -> bool {
    s.chars().all(|c| c as u32 > 8 && !matches!(c, '&' | '"' | '\'' | '<' | '>'))
}

fn plain_text(s: &str) -> bool {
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

fn jsx_attr_name(attr: &JSXAttribute) -> Option<String> {
    match &attr.name {
        JSXAttributeName::Identifier(id) => Some(id.name.to_string()),
        JSXAttributeName::NamespacedName(_) => None,
    }
}

/// Same JSX text normalization as `fine.rs::clean_jsx_text`.
fn clean_jsx_text(raw: &str) -> String {
    let lines: Vec<&str> = raw.split('\n').collect();
    let last_non_empty = lines.iter().rposition(|l| !l.trim().is_empty());
    let mut out = String::new();
    for (i, line) in lines.iter().enumerate() {
        let line = line.replace('\t', " ").replace('\r', "");
        let mut s: &str = &line;
        if i != 0 {
            s = s.trim_start();
        }
        if i != lines.len() - 1 {
            s = s.trim_end();
        }
        if !s.is_empty() {
            out.push_str(s);
            if Some(i) != last_non_empty {
                out.push(' ');
            }
        }
    }
    out.replace('<', "&lt;").replace('>', "&gt;")
}

fn has_jsx_expr(expr: &Expression) -> bool {
    #[derive(Default)]
    struct Find(bool);
    impl<'a> Visit<'a> for Find {
        fn visit_jsx_element(&mut self, _: &JSXElement<'a>) {
            self.0 = true;
        }
        fn visit_jsx_fragment(&mut self, _: &JSXFragment<'a>) {
            self.0 = true;
        }
    }
    let mut f = Find::default();
    f.visit_expression(expr);
    f.0
}

fn has_jsx_stmt(stmt: &Statement) -> bool {
    #[derive(Default)]
    struct Find(bool);
    impl<'a> Visit<'a> for Find {
        fn visit_jsx_element(&mut self, _: &JSXElement<'a>) {
            self.0 = true;
        }
        fn visit_jsx_fragment(&mut self, _: &JSXFragment<'a>) {
            self.0 = true;
        }
    }
    let mut f = Find::default();
    f.visit_statement(stmt);
    f.0
}

/// Rewrites `this.<member>` reads to local `__m<idx>` variables and rejects any other `this` usage,
/// mutations of `this.*`, non-arrow functions, forbidden runtime calls, or `__` identifier collisions.
struct ThisRewriter<'a> {
    member_vars: &'a HashMap<&'a str, &'a str>,
    base: u32,
    edits: Vec<(u32, u32, String)>,
    valid: bool,
}

impl<'a> ThisRewriter<'a> {
    fn new(member_vars: &'a HashMap<&'a str, &'a str>, base: u32) -> Self {
        Self { member_vars, base, edits: Vec::new(), valid: true }
    }

    fn apply(self, span: Span, source: &str) -> Option<String> {
        if !self.valid {
            return None;
        }
        let slice = span.source_text(source);
        if self.edits.is_empty() {
            return Some(slice.to_owned());
        }
        let mut ed = Edits::new(slice);
        for (start, end, repl) in self.edits {
            ed.replace(start - self.base, end - self.base, repl);
        }
        Some(ed.apply_mapped().0)
    }
}

impl<'a, 'b> Visit<'b> for ThisRewriter<'a> {
    fn visit_this_expression(&mut self, _: &ThisExpression) {
        self.valid = false;
    }

    fn visit_function(&mut self, _: &Function<'b>, _: oxc::syntax::scope::ScopeFlags) {
        self.valid = false;
    }

    fn visit_class(&mut self, _: &Class<'b>) {
        self.valid = false;
    }

    fn visit_binding_identifier(&mut self, it: &BindingIdentifier<'b>) {
        if it.name.starts_with("__") {
            self.valid = false;
        }
    }

    fn visit_identifier_reference(&mut self, it: &IdentifierReference<'b>) {
        let name = it.name.as_str();
        if name.starts_with("__") || FORBIDDEN_CALLS.contains(&name) {
            self.valid = false;
        }
    }

    fn visit_unary_expression(&mut self, it: &UnaryExpression<'b>) {
        if it.operator == UnaryOperator::Delete {
            self.valid = false;
            return;
        }
        walk::walk_unary_expression(self, it);
    }

    fn visit_simple_assignment_target(&mut self, it: &SimpleAssignmentTarget<'b>) {
        if contains_this_target(it) {
            self.valid = false;
            return;
        }
        walk::walk_simple_assignment_target(self, it);
    }

    fn visit_call_expression(&mut self, it: &CallExpression<'b>) {
        // Reject direct method calls on `this` (`this.foo()`), while allowing `this.price.toFixed(2)`.
        if let Expression::StaticMemberExpression(m) = &it.callee {
            if matches!(unwrap_parens(&m.object), Expression::ThisExpression(_)) {
                self.valid = false;
                return;
            }
        }
        if let Expression::ComputedMemberExpression(m) = &it.callee {
            if matches!(unwrap_parens(&m.object), Expression::ThisExpression(_)) {
                self.valid = false;
                return;
            }
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_static_member_expression(&mut self, it: &StaticMemberExpression<'b>) {
        if matches!(&it.object, Expression::ThisExpression(_)) {
            if let Some(&var) = self.member_vars.get(it.property.name.as_str()) {
                self.edits.push((it.span.start, it.span.end, var.to_owned()));
                return;
            }
            self.valid = false;
            return;
        }
        walk::walk_static_member_expression(self, it);
    }
}

fn contains_this_target(target: &SimpleAssignmentTarget) -> bool {
    match target {
        SimpleAssignmentTarget::StaticMemberExpression(m) => contains_this_expr(&m.object),
        SimpleAssignmentTarget::ComputedMemberExpression(m) => contains_this_expr(&m.object),
        SimpleAssignmentTarget::PrivateFieldExpression(m) => contains_this_expr(&m.object),
        _ => false,
    }
}

fn contains_this_expr(expr: &Expression) -> bool {
    match unwrap_parens(expr) {
        Expression::ThisExpression(_) => true,
        Expression::StaticMemberExpression(m) => contains_this_expr(&m.object),
        Expression::ComputedMemberExpression(m) => contains_this_expr(&m.object),
        _ => false,
    }
}

fn rewrite_expr(expr: &Expression, source: &str, member_vars: &HashMap<&str, &str>) -> Option<String> {
    let sp = expr.span();
    let mut r = ThisRewriter::new(member_vars, sp.start);
    r.visit_expression(expr);
    r.apply(sp, source)
}

fn rewrite_stmt(stmt: &Statement, source: &str, member_vars: &HashMap<&str, &str>) -> Option<String> {
    let sp = stmt.span();
    let mut r = ThisRewriter::new(member_vars, sp.start);
    r.visit_statement(stmt);
    r.apply(sp, source)
}

#[cfg(test)]
mod tests {
    use crate::{ComponentExport, DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, transpile};

    fn compile(src: &str) -> String {
        let opts = TranspileOptions {
            file: "cmp.tsx".into(),
            core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
            jsx: Jsx::Classic,
            resolve_imports: false,
            complex_types: false,
            source_map: false,
            transform_as_base_class: false,
            use_define_for_class_fields: true,
            page_server: true,
            ssr_render: true,
            component_export: ComponentExport::Stencilrs,
            component_metadata: Default::default(),
            emit_styles: true,
        };
        let out = transpile(src, &opts);
        assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
        out.code
    }

    #[test]
    fn compiles_load_card_leaf() {
        let code = compile(
            r#"
            import { Component, Prop, State, h } from '@stencil/core';
            @Component({ tag: 'load-card', encapsulation: { type: 'scoped' } })
            export class LoadCard {
              @Prop() name = '';
              @Prop() price = 0;
              @State() likes = 0;
              render() {
                return (
                  <div class="card">
                    <h3>{this.name}</h3>
                    <p class="price">${this.price.toFixed(2)}</p>
                    <button class="like" onClick={() => this.likes++}>♥ {this.likes}</button>
                  </div>
                );
              }
            }
            "#,
        );
        assert!(code.contains("static __ssr("), "{code}");
        assert!(code.contains("<div class=\\\"card\\\" r:n=\\\"1\\\"><h3><!--^t6-->"), "{code}");
        assert!(code.contains("<!--^2--></h3><p class=\\\"price\\\">$<!--^t7-->"), "{code}");
        assert!(code.contains("r:n=\\\"4\\\" r:e=\\\"click\\\""), "{code}");
        assert!(code.contains("__m1.toFixed(2)"), "{code}");
    }

    #[test]
    fn compiles_load_app_parent_with_map() {
        let code = compile(
            r#"
            import { Component, State, h } from '@stencil/core';
            declare const ITEMS: any[];
            @Component({ tag: 'load-app', encapsulation: { type: 'scoped' } })
            export class LoadApp {
              @State() count = 0;
              render() {
                return (
                  <main>
                    <header>
                      <h1>Shop</h1>
                      <button id="count" onClick={() => this.count++}>Clicked {this.count}</button>
                    </header>
                    <section>
                      {ITEMS.map((i) => <load-card key={i.id} name={i.name} price={i.price} />)}
                    </section>
                  </main>
                );
              }
            }
            "#,
        );
        assert!(code.contains("static __ssr("), "{code}");
        assert!(code.contains("__sp.tag(\"load-card\", \"name,price\")"), "{code}");
        assert!(code.contains("__c.__ssr(__cp, __sp"), "{code}");
        assert!(code.contains("let __seq = 5"), "{code}");
    }

    #[test]
    fn compiles_bxs_tree_with_styles_attrs_and_array_from() {
        let toggle = compile(
            r#"
            import { Component, Prop, h } from '@stencil/core';
            @Component({ tag: 'bxs-toggle', encapsulation: { type: 'scoped' }, styles: 'button{color:red}' })
            export class BxsToggle {
              @Prop({ mutable: true }) checked = false;
              render() {
                return <button role="switch" aria-checked={this.checked ? 'true' : 'false'} onClick={() => (this.checked = !this.checked)}></button>;
              }
            }
            "#,
        );
        assert!(toggle.contains("static __ssr("), "{toggle}");
        assert!(toggle.contains("__sp.sty(\"bxs-toggle\""), "{toggle}");
        assert!(toggle.contains("aria-checked"), "{toggle}");

        let list = compile(
            r#"
            import { Component, Prop, h } from '@stencil/core';
            @Component({ tag: 'bxs-list', encapsulation: { type: 'scoped' }, styles: '.list{background:#fff}' })
            export class BxsList {
              @Prop() rows = 50;
              render() {
                return (
                  <div class="list">
                    {Array.from({ length: this.rows }, (_, i) => (
                      <bxs-item key={i} label={`Item ${i + 1}`} count={i + 1} checked={i % 3 === 0}></bxs-item>
                    ))}
                  </div>
                );
              }
            }
            "#,
        );
        assert!(list.contains("static __ssr("), "{list}");
        assert!(list.contains("__sp.tag(\"bxs-item\", \"label,count,checked\")"), "{list}");
        assert!(list.contains("__sp.ca(__c, \"sc-bxs-list\")"), "{list}");
    }

    #[test]
    fn seals_only_components_that_reach_nothing_outside_themselves() {
        let sealed = |module: &str, body: &str| {
            compile(&format!(
                "import {{ Component, Prop, h }} from '@stencil/core';\n{module}\n@Component({{ tag: 'x-s' }}) export class XS {{ @Prop() n = 1; render() {{ {body} }} }}"
            ))
            .contains("static __ssrSealed = ")
        };
        assert!(sealed("", "return <div>{Math.max(this.n, 2).toFixed(1)}</div>;"));
        assert!(sealed("", "return <button onClick={() => window.alert(1)}>{this.n}</button>;"), "handlers are not run");
        assert!(!sealed("", "return <div>{String([]['constructor'])}</div>;"));
        assert!(sealed("", "const a = [this.n]; return <div>{a.map((x) => String(x))}</div>;"));
        assert!(!sealed("", "return <div>{typeof window}</div>;"));
        assert!(!sealed("", "return <div>{(globalThis as any).document?.title}</div>;"));
        assert!(!sealed("const f = () => 1;", "return <div>{f()}</div>;"));
        assert!(!sealed("import { Math } from './m';", "return <div>{Math.max(1, 2)}</div>;"));
        assert!(!sealed("", "return <div>{(1).constructor.constructor('return 1')()}</div>;"));
        assert!(!sealed("", "const k = 'con' + 'structor'; return <div>{String([][k])}</div>;"));
    }

    #[test]
    fn skips_ineligible_components() {
        let shadow = compile(
            r#"
            import { Component, h } from '@stencil/core';
            @Component({ tag: 'x-sh', encapsulation: { type: 'shadow' } })
            export class XSh { render() { return <div>hi</div>; } }
            "#,
        );
        assert!(!shadow.contains("static __ssr"), "{shadow}");

        let hook = compile(
            r#"
            import { Component, h } from '@stencil/core';
            @Component({ tag: 'x-hk' })
            export class XHk { componentWillLoad() {} render() { return <div>hi</div>; } }
            "#,
        );
        assert!(!hook.contains("static __ssr"), "{hook}");

        let method_call = compile(
            r#"
            import { Component, h } from '@stencil/core';
            @Component({ tag: 'x-mc' })
            export class XMc { fmt() { return 'a'; } render() { return <div>{this.fmt()}</div>; } }
            "#,
        );
        assert!(!method_call.contains("static __ssr"), "{method_call}");

        let elem_ref = compile(
            r#"
            import { Component, Element, h } from '@stencil/core';
            @Component({ tag: 'x-el' })
            export class XEl { @Element() el: any; render() { return <div>{this.el.tagName}</div>; } }
            "#,
        );
        assert!(!elem_ref.contains("static __ssr"), "{elem_ref}");

        let field = compile(
            r#"
            import { Component, h } from '@stencil/core';
            @Component({ tag: 'x-f' })
            export class XF { n = 1; render() { return <div>{this.n}</div>; } }
            "#,
        );
        assert!(!field.contains("static __ssr"), "{field}");

        let getter_prop = compile(
            r#"
            import { Component, Prop, h } from '@stencil/core';
            @Component({ tag: 'x-gp' })
            export class XGp { @Prop() get label(): string { return 'computed'; } render() { return <div>{this.label}</div>; } }
            "#,
        );
        assert!(!getter_prop.contains("static __ssr"), "{getter_prop}");

        let impure_key = compile(
            r#"
            import { Component, h } from '@stencil/core';
            @Component({ tag: 'x-ik' })
            export class XIk { render() { return <div key={(globalThis as any).document.title}>hi</div>; } }
            "#,
        );
        assert!(!impure_key.contains("static __ssr"), "{impure_key}");

        let doc_key = compile(
            r#"
            import { Component, h } from '@stencil/core';
            declare const document: any;
            @Component({ tag: 'x-dk' })
            export class XDk { render() { return <div key={document.title}>hi</div>; } }
            "#,
        );
        assert!(!doc_key.contains("static __ssr"), "{doc_key}");
    }
}
