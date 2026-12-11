//! Experimental output (`componentExport: 'stencilrs'`): components for the stencilrs runtime
//! (`runtime.js`) instead of Stencil's. Each JSX tree becomes a static template, hoisted to the
//! module, and a call `__rs_t(template, [values])` holding only the dynamic parts, so an update
//! touches what changed and never diffs a virtual DOM. The class becomes
//! `class X extends __rs_Base` registered with `__rs_define(X, meta)`.

use oxc::ast::ast::*;
use oxc::ast_visit::Visit;
use oxc::span::{GetSpan, Span};

use crate::codegen::{
    CodegenOptions2, DECORATE_HELPER, Generated, MEMBER_DECORATORS_TO_REMOVE, custom_class_call,
    custom_member_calls, decorator_name, has_decorator, is_custom_decorator, json, strip_types_and_jsx, style_import_path, styles_of,
};
use crate::edits::Edits;
use crate::eval::property_key_name;
use crate::meta::{ComponentMeta, Encapsulation, PropType};

pub const RUNTIME_MODULE: &str = "@popcorn245/stencilrs/runtime";

/// `@stencil/core` values the stencilrs runtime provides under the same name.
const RUNTIME_VALUES: [&str; 6] = ["forceUpdate", "getElement", "Build", "writeTask", "readTask", "getAssetPath"];
/// `@stencil/core` names compiled away.
const COMPILED_AWAY: [&str; 1] = ["Component"];

const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];
/// Elements that only live inside `<svg>`: a template rooted at one is parsed inside an `<svg>`.
const SVG_CHILDREN: [&str; 24] = [
    "path", "g", "circle", "rect", "line", "polyline", "polygon", "ellipse", "text", "tspan",
    "use", "defs", "symbol", "clipPath", "mask", "pattern", "linearGradient", "radialGradient",
    "stop", "filter", "foreignObject", "image", "marker", "title",
];

// Part types, as `runtime.js` reads them.
const NODE: u8 = 0;
const ATTR: u8 = 1;
const EVENT: u8 = 2;
const CLASS: u8 = 3;
const STYLE: u8 = 4;
const REF: u8 = 5;
const SPREAD: u8 = 6;
const SLOT: u8 = 7;
/// The text of an element that can only hold text (`<textarea>`, `<title>`, `<style>`).
const TEXT: u8 = 8;
/// Elements whose content the HTML parser reads as text: no comment marker fits in them, so a child
/// expression becomes a `TEXT` part on the element itself.
const TEXT_ONLY: [&str; 3] = ["textarea", "title", "style"];

pub fn generate(
    program: &Program,
    source: &str,
    components: &[ComponentMeta],
    opts: &CodegenOptions2,
) -> Result<Generated, String> {
    let mut ed = Edits::new(source);
    let text = |s: Span| s.source_text(source);

    // Imports: `@stencil/core` values the runtime has keep their names; decorators and JSX
    // factories go. Types are stripped later.
    let mut aliases = std::collections::HashMap::new();
    let mut last_import_end = 0;
    let mut host_name = "Host".to_owned();
    let mut fragment_name = "Fragment".to_owned();
    for stmt in &program.body {
        let Statement::ImportDeclaration(imp) = stmt else { continue };
        last_import_end = imp.span.end;
        if imp.source.value.as_str() != "@stencil/core" {
            continue;
        }
        let mut keep = Vec::new();
        for spec in imp.specifiers.iter().flatten() {
            let ImportDeclarationSpecifier::ImportSpecifier(s) = spec else {
                return Err("stencilrs runtime: only named imports from @stencil/core are supported".into());
            };
            let imported = s.imported.name();
            let local = s.local.name.to_string();
            match imported.as_str() {
                // Kept for `h()` called directly; elided when only JSX used them.
                "Host" => {
                    host_name = local;
                    keep.push(text(s.span).to_owned());
                }
                "Fragment" => {
                    fragment_name = local;
                    keep.push(text(s.span).to_owned());
                }
                n if MEMBER_DECORATORS_TO_REMOVE.contains(&n) || COMPILED_AWAY.contains(&n) => {
                    aliases.insert(n.to_owned(), local);
                }
                n if RUNTIME_VALUES.contains(&n) => keep.push(text(s.span).to_owned()),
                // Types (`EventEmitter`, `ComponentInterface`...) are removed with the import
                // when only used as types; a value the runtime lacks fails at bundle time.
                _ => keep.push(text(s.span).to_owned()),
            }
        }
        ed.replace(
            imp.span.start,
            imp.span.end,
            if keep.is_empty() {
                String::new()
            } else {
                format!("import {{ {} }} from {};", keep.join(", "), json(RUNTIME_MODULE))
            },
        );
    }
    let dec = |n: &str| aliases.get(n).cloned().unwrap_or_else(|| n.to_owned());
    let component_dec = dec("Component");
    let stencil_decs: Vec<String> = MEMBER_DECORATORS_TO_REMOVE.iter().map(|d| dec(d)).collect();
    let page_names = crate::page::names(program);
    let page_dec = page_names.page.clone().unwrap_or_default();
    // `@Page` is consumed here (docs/pages.md), not applied.
    let is_custom = |d: &Decorator| decorator_name(d) != Some(page_dec.as_str()) && is_custom_decorator(d, &stencil_decs, &component_dec);
    let mut uses_decorate = false;
    let mut uses_ssr = false;

    let mut jsx = JsxCompiler {
        source,
        templates: Vec::new(),
        host_name,
        fragment_name,
        scope: None,
        emulate_slots: false,
        pending_class: None,
        dynamic_name: page_names.dynamic.clone(),
        page_server: opts.page_server,
        last: None,
        fn_literal: false,
    };
    let mut style_imports = Vec::new();
    let mut after_classes: Vec<(u32, String)> = Vec::new();
    let mut defines = Vec::new();
    // Field spans whose JSX was compiled with the field (skipped by the global JSX pass).
    let mut consumed: Vec<Span> = Vec::new();

    let mut contexts: Vec<JsxContext> = Vec::new();
    let mut classes = Classes(Vec::new());
    classes.visit_program(program);
    for (class, stmt_end) in classes.0 {
        let is_component = has_decorator(&class.decorators, &component_dec);
        let has_members = class.body.body.iter().any(|el| {
            let decs = match el {
                ClassElement::PropertyDefinition(p) => &p.decorators,
                ClassElement::MethodDefinition(m) => &m.decorators,
                _ => return false,
            };
            decs.iter().any(|d| decorator_name(d).is_some_and(|n| stencil_decs.iter().any(|s| s == n)))
        });
        if !is_component && !has_members && !opts.transform_as_base_class {
            continue;
        }
        let name = class.id.as_ref().map(|id| id.name.to_string());
        let cmp = if is_component {
            let n = name.as_deref().ok_or("stencilrs runtime: a component class needs a name")?;
            Some(components.iter().find(|c| c.component_class_name == n).ok_or("component metadata missing")?)
        } else {
            None
        };
        if let Some(cmp) = cmp {
            contexts.push(JsxContext {
                span: class.span,
                // The scope classes only serve the component's own scoped CSS: none without styles.
                scope: (cmp.encapsulation == Encapsulation::Scoped && !styles_of(cmp).is_empty()).then(|| format!("sc-{}", cmp.tag_name)),
                emulate_slots: cmp.encapsulation != Encapsulation::Shadow,
            });
        }
        for d in &class.decorators {
            ed.remove(d.span.start, d.span.end);
        }
        // `@Page({...})`: the options stay as `Class.__page` for the server (the prerender step and `pages.js` read them); a browser build has no use for them,
        // nor for the static members only the server runs.
        let page_options = page_names.page.as_deref().and_then(|p| crate::page::page_decorator(class, p)).and_then(|d| crate::page::page_options(d));
        if page_options.is_some() && !opts.page_server {
            for el in &class.body.body {
                let (span, is_static, key) = match el {
                    ClassElement::MethodDefinition(m) => (m.span, m.r#static, property_key_name(&m.key)),
                    ClassElement::PropertyDefinition(p) => (p.span, p.r#static, property_key_name(&p.key)),
                    _ => continue,
                };
                if is_static && key.is_some_and(|k| crate::page::SERVER_STATICS.contains(&k.as_str())) {
                    ed.remove(span.start, span.end);
                    consumed.push(span);
                }
            }
        }
        // Stencil's `hasSlotRelocation`: only a class whose own JSX has a `<slot>` relocates its
        // host's children (the runtime looks up the class chain). Others leave them alone.
        let slot = has_slot_jsx(class);
        // A component's flag rides in its `__rs_define` meta (`flags`, bit 8: no `<slot>`; a class the runtime
        // finds no flag on relocates); only a base class that is never defined carries the getter.
        if cmp.is_none() {
            ed.insert(class.body.span.start + 1, format!(" static get __slot() {{ return {slot}; }} "));
        }
        if class.heritage.is_none() {
            let at = class.id.as_ref().map_or(class.span.start + 5, |id| id.span.end);
            ed.insert(at, " extends __rs_Base");
        }

        let mut assignments = Vec::new();
        if let Some(cmp) = cmp {
            for ev in &cmp.events {
                let flags = (ev.cancelable as u8) | ((ev.composed as u8) << 1) | ((ev.bubbles as u8) << 2);
                assignments.push(format!(
                    "this[{}] = __rs_createEvent(this, {}, {flags});",
                    json(&ev.method),
                    json(&ev.name)
                ));
            }
            if let Some(member) = &cmp.attach_internals_member_name {
                assignments.push(format!("this[{}] = this.attachInternals();", json(member)));
                for st in cmp.attach_internals_custom_states.iter().filter(|s| s.initial_value) {
                    assignments.push(format!("this[{}].states.add({});", json(member), json(&st.name)));
                }
            }
        }
        let mut ctor = None;
        for el in &class.body.body {
            match el {
                ClassElement::PropertyDefinition(p) if !p.r#static => {
                    let key = property_key_name(&p.key);
                    consumed.push(p.span);
                    let decs: Vec<&str> = p.decorators.iter().filter_map(|d| decorator_name(d)).collect();
                    if cmp.is_some_and(|c| key.is_some() && key == c.element_ref) || decs.contains(&dec("Element").as_str()) {
                        ed.replace(p.span.start, p.span.end, format!("get {}() {{ return this; }}", key.unwrap_or_default()));
                        continue;
                    }
                    ed.remove(p.span.start, p.span.end);
                    if decs.contains(&dec("AttachInternals").as_str()) && cmp.is_some() {
                        continue; // assigned above
                    }
                    if let Some(event) = p.decorators.iter().find(|d| decorator_name(d) == Some(dec("Event").as_str())) {
                        if cmp.is_none_or(|c| !c.events.iter().any(|e| Some(&e.method) == key.as_ref())) {
                            let k = key.clone().ok_or("stencilrs runtime: unsupported event name")?;
                            let (ev_name, flags) = event_options(event, &k, source);
                            assignments.push(format!("this[{}] = __rs_createEvent(this, {}, {flags});", json(&k), json(&ev_name)));
                        }
                        continue;
                    }
                    // All instance fields become constructor assignments, in source order, so
                    // none shadows a member accessor and each initializer sees the earlier ones.
                    if let Some(value) = &p.value {
                        jsx.enter(&contexts, value.span());
                        let target = if p.computed {
                            text(p.key.span()).to_owned()
                        } else {
                            json(&key.ok_or("stencilrs runtime: unsupported field name")?)
                        };
                        assignments.push(format!("this[{target}] = {};", jsx.compile_in(value.span(), value)?));
                    }
                }
                ClassElement::MethodDefinition(m) => {
                    for d in m.decorators.iter().filter(|d| !is_custom(d)) {
                        ed.remove(d.span.start, d.span.end);
                    }
                    if m.kind == MethodDefinitionKind::Constructor {
                        ctor = Some(m);
                    }
                }
                _ => {}
            }
        }
        // `super()` passes arguments through, so a mixin's class works in any position.
        match ctor {
            Some(c) => {
                let body = c.value.body.as_ref().ok_or("constructor without a body")?;
                if class.heritage.is_some() && body.statements.iter().any(crate::codegen::is_super_call) {
                    let sup = body.statements.iter().find(|s| crate::codegen::is_super_call(s)).unwrap();
                    ed.insert(sup.span().end, format!(" {} ", assignments.join(" ")));
                } else {
                    ed.insert(body.span.start + 1, format!(" super(); {} ", assignments.join(" ")));
                }
            }
            // Nothing to assign: the implicit constructor forwards its arguments already.
            None if assignments.is_empty() => {}
            None => ed.insert(
                class.body.span.start + 1,
                format!(" constructor(...__a) {{ super(...__a); {} }} ", assignments.join(" ")),
            ),
        }
        // Decorators that are not Stencil's own: members, then the class's, after the class and
        // before `__rs_define` registers it (`docs/decorators.md`).
        if let Some(cls) = &name {
            let mut calls = custom_member_calls(class, source, &mut ed, cls, &is_custom);

            calls.extend(custom_class_call(class, source, cls, &is_custom));
            if !calls.is_empty() {
                uses_decorate = true;
                after_classes.push((stmt_end, calls.join("\n")));
            }
            if let (Some(o), true) = (page_options, opts.page_server) {
                after_classes.push((stmt_end, format!("{cls}.__page = {};", o.span.source_text(source))));
            }
        }

        let (Some(cmp), Some(name)) = (cmp, name) else { continue };
        // The string renderer's compiled render function (`ssr.rs`): for a leaf `render()` only; the rest keeps `render()` alone.
        if opts.ssr_render {
            if let Some((lead, node)) = leaf_render(class, cmp.element_ref.as_deref()) {
                jsx.enter(&contexts, node.span());
                jsx.last = None;
                if let Ok(call) = jsx.compile_root(node) {
                    if let Some(fin) = jsx.last.take() {
                        // The outermost template is the last one finished; a functional root has none of its own.
                        if call == format!("__rs_t(__rs_tmpl{}, [{}])", fin.index, fin.values.join(", ")) {
                            let lead_src = lead.iter().map(|s| text(*s)).collect::<Vec<_>>().join(" ");
                            if let Some(method) = crate::ssr::render_method(&fin, &lead_src) {
                                ed.insert(class.body.span.end - 1, method);
                                uses_ssr = true;
                            }
                        }
                    }
                }
            }
        }
        if cmp.form_associated {
            ed.insert(class.body.span.start + 1, " static get formAssociated() { return true; } ");
        }
        // Metadata for `__rs_define`.
        let mut members = Vec::new();
        for p in &cmp.properties {
            let t = match p.prop_type {
                PropType::String => 64,
                PropType::Number => 128,
                PropType::Boolean => 256,
                PropType::Any | PropType::Unknown => 512,
            };
            let flags: u32 = 1 | t | if p.mutable { 16 } else { 0 } | if p.reflect { 32 } else { 0 };
            // A bare number means the attribute is the dashed member name (the runtime derives it).
            members.push(match &p.attribute {
                // (The runtime's rule is Stencil's for a name that starts with a lowercase letter.)
                Some(a) if p.name.starts_with(|c: char| c.is_ascii_lowercase()) && *a == crate::analyze::to_dash_case(&p.name) => format!("{}: {flags}", json(&p.name)),
                Some(a) => format!("{}: [{flags}, {}]", json(&p.name), json(a)),
                None => format!("{}: [{flags}]", json(&p.name)),
            });
        }
        for s in &cmp.states {
            members.push(format!("{}: 2", json(&s.name)));
        }
        let group = |list: &[crate::meta::WatcherMeta]| {
            let mut out: Vec<(String, Vec<String>)> = Vec::new();
            for w in list {
                match out.iter_mut().find(|(p, _)| *p == w.prop_name) {
                    Some((_, ms)) => ms.push(json(&w.method_name)),
                    None => out.push((w.prop_name.clone(), vec![json(&w.method_name)])),
                }
            }
            out.iter()
                .map(|(p, ms)| format!("{}: [{}]", json(p), ms.join(", ")))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let listeners: Vec<String> = cmp
            .listeners
            .iter()
            .map(|l| match &l.target {
                Some(t) => format!("[{}, {}, {}]", json(&l.name), json(&l.method), json(t)),
                None => format!("[{}, {}]", json(&l.name), json(&l.method)),
            })
            .collect();
        // The plugin's style modules export `() => css`; the runtime calls what it gets. One style (the
        // mode-less `$`) is a list; with modes it is `{ $, ios, md }` and the element's mode picks (runtime `styleOf`).
        let mut by_mode: Vec<(String, Vec<String>)> = Vec::new();
        for style in styles_of(cmp) {
            let mut parts = Vec::new();
            for (i, url) in style.urls.iter().enumerate() {
                let ident = format!("__rs_{}{i}", style.identifier);
                style_imports.push(format!(
                    "import {ident} from {};",
                    json(&style_import_path(&opts.file, url, cmp, &style.mode))
                ));
                parts.push(ident);
            }
            if let Some(css) = &style.inline {
                parts.push(json(css));
            }
            if !parts.is_empty() {
                by_mode.push((style.mode, parts));
            }
        }
        let style = match by_mode.as_slice() {
            [] => "null".to_owned(),
            [(mode, parts)] if mode == "$" => format!("[{}]", parts.join(", ")),
            _ => format!(
                "{{ {} }}",
                by_mode
                    .iter()
                    .map(|(mode, parts)| format!("{}: [{}]", json(mode), parts.join(", ")))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        };
        let delegates = cmp
            .options
            .pointer("/encapsulation/delegatesFocus")
            .or_else(|| cmp.options.get("delegatesFocus"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        // Only what differs from the runtime's defaults is written (`define` fills in the rest).
        let mut fields = vec![format!("tag: {}", json(&cmp.tag_name))];
        let flags = (cmp.encapsulation == Encapsulation::Scoped) as u8
            | ((cmp.encapsulation == Encapsulation::Shadow) as u8) << 1
            | (delegates as u8) << 2
            | (!slot as u8) << 3;
        if flags != 0 {
            fields.push(format!("flags: {flags}"));
        }
        if style != "null" {
            fields.push(format!("style: {style}"));
        }
        if !members.is_empty() {
            fields.push(format!("members: {{ {} }}", members.join(", ")));
        }
        for (key, list) in [("watchers", group(&cmp.watchers)), ("serializers", group(&cmp.serializers)), ("deserializers", group(&cmp.deserializers))] {
            if !list.is_empty() {
                fields.push(format!("{key}: {{ {list} }}"));
            }
        }
        if !listeners.is_empty() {
            fields.push(format!("listeners: [{}]", listeners.join(", ")));
        }
        // `@Method`s by name, only when there are some: `lazyDefine` shims them on a tag it holds back.
        if !cmp.methods.is_empty() {
            fields.push(format!("methods: [{}]", cmp.methods.iter().map(|m| json(&m.name)).collect::<Vec<_>>().join(", ")));
        }
        defines.push(format!("__rs_define({name}, {{ {} }});", fields.join(", ")));
    }

    // Every JSX tree, wherever it is (render, helper methods, functions in the module).
    let mut found = OutermostJsx::default();
    found.visit_program(program);
    for node in found.0 {
        let sp = node.span();
        if consumed.iter().any(|c| c.start <= sp.start && sp.end <= c.end) {
            continue;
        }
        jsx.enter(&contexts, sp);
        ed.replace(sp.start, sp.end, jsx.compile_root(node)?);
    }

    let header = format!(
        "\nimport {{ Base as __rs_Base, define as __rs_define, template as __rs_template, t as __rs_t, fc as __rs_fc, createEvent as __rs_createEvent{} }} from {};\n{}\n{}\n",
        if uses_ssr { ", ssrEnd as __rs_end, ssrEsc as __rs_e" } else { "" },
        json(RUNTIME_MODULE),
        style_imports.join("\n"),
        jsx.templates
            .iter()
            .enumerate()
            .map(|(i, t)| format!("const __rs_tmpl{i} = __rs_template({t});"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    ed.insert(last_import_end, header);
    for (at, calls) in after_classes {
        ed.insert(at, format!("\n{calls}\n"));
    }
    if uses_decorate {
        defines.insert(0, DECORATE_HELPER.to_owned());
    }
    ed.insert(source.len() as u32, format!("\n{}\n", defines.join("\n")));

    let (edited, _offsets) = ed.apply_mapped();
    let (code, _map, _anchors) = strip_types_and_jsx(&edited, opts)?;
    Ok(Generated {
        code,
        map: None,
        meta: Vec::new(),
        meta_inputs: Vec::new(),
    })
}

/// `@Event()` options of a base class's event: its name and the runtime's flags.
fn event_options(d: &Decorator, member: &str, source: &str) -> (String, u8) {
    let mut name = member.to_owned();
    let (mut bubbles, mut composed, mut cancelable) = (true, true, true);
    if let Expression::CallExpression(call) = &d.expression {
        if let Some(Argument::ObjectExpression(o)) = call.arguments.first() {
            for p in &o.properties {
                let ObjectPropertyKind::ObjectProperty(p) = p else { continue };
                let Some(k) = property_key_name(&p.key) else { continue };
                let v = p.value.span().source_text(source);
                match k.as_str() {
                    "eventName" => {
                        if let Expression::StringLiteral(s) = &p.value {
                            name = s.value.to_string();
                        }
                    }
                    "bubbles" => bubbles = v == "true",
                    "composed" => composed = v == "true",
                    "cancelable" => cancelable = v == "true",
                    _ => {}
                }
            }
        }
    }
    (name, (cancelable as u8) | ((composed as u8) << 1) | ((bubbles as u8) << 2))
}

/// Whether JSX inside `class` has a `<slot>` element (what Stencil collects as `htmlTagNames`).
fn has_slot_jsx(class: &Class) -> bool {
    #[derive(Default)]
    struct Find(bool);
    impl<'a> Visit<'a> for Find {
        fn visit_jsx_element(&mut self, it: &JSXElement<'a>) {
            if matches!(&it.opening_element.name, JSXElementName::Identifier(i) if i.name == "slot") {
                self.0 = true;
            }
            oxc::ast_visit::walk::walk_jsx_element(self, it);
        }
    }
    let mut f = Find::default();
    f.visit_class(class);
    f.0
}

/// `render() { <variable declarations without JSX> return <jsx>; }`: the declarations' spans and the JSX root. Anything else (another
/// statement, a second return, a decorator, a parameter, `async`, the element reference in it) is not one the string renderer's compiled
/// render function is written for.
fn leaf_render<'n, 'a>(class: &'n Class<'a>, element_ref: Option<&str>) -> Option<(Vec<Span>, JsxNode<'n, 'a>)> {
    #[derive(Default)]
    struct Jsx(bool);
    impl<'a> Visit<'a> for Jsx {
        fn visit_jsx_element(&mut self, _: &JSXElement<'a>) {
            self.0 = true;
        }
        fn visit_jsx_fragment(&mut self, _: &JSXFragment<'a>) {
            self.0 = true;
        }
    }
    let method = class.body.body.iter().find_map(|el| match el {
        ClassElement::MethodDefinition(m) if m.kind == MethodDefinitionKind::Method && !m.r#static && !m.computed && property_key_name(&m.key).as_deref() == Some("render") => Some(m),
        _ => None,
    })?;
    let f = &method.value;
    if !method.decorators.is_empty() || f.r#async || f.generator || !f.params.items.is_empty() || f.params.rest.is_some() {
        return None;
    }
    let body = f.body.as_ref()?;
    let (last, lead) = body.statements.split_last()?;
    let Statement::ReturnStatement(ret) = last else { return None };
    let node = match ret.argument.as_ref()?.without_parentheses() {
        Expression::JSXElement(el) => JsxNode::Element(el),
        Expression::JSXFragment(fr) => JsxNode::Fragment(fr),
        _ => return None,
    };
    let mut spans = Vec::new();
    for st in lead {
        let Statement::VariableDeclaration(d) = st else { return None };
        let mut v = Jsx::default();
        v.visit_variable_declaration(d);
        if v.0 {
            return None;
        }
        spans.push(d.span);
    }
    if let Some(el) = element_ref {
        let mut v = ElementRef { name: el, found: false };
        v.visit_function_body(body);
        if v.found {
            return None;
        }
    }
    Some((spans, node))
}

/// Whether a function body reads `this.<name>`.
struct ElementRef<'s> {
    name: &'s str,
    found: bool,
}

impl<'a, 's> Visit<'a> for ElementRef<'s> {
    fn visit_static_member_expression(&mut self, it: &StaticMemberExpression<'a>) {
        if it.property.name == self.name {
            self.found = true;
        }
        oxc::ast_visit::walk::walk_static_member_expression(self, it);
    }
}

/// Every class in the module with the end of the statement it is declared in.
struct Classes<'n, 'a>(Vec<(&'n Class<'a>, u32)>);

impl<'n, 'a> Visit<'a> for Classes<'n, 'a> {
    fn visit_statement(&mut self, it: &Statement<'a>) {
        let before = self.0.len();
        oxc::ast_visit::walk::walk_statement(self, it);
        // Statement-level classes: decorator calls go after the statement.
        for c in &mut self.0[before..] {
            if c.1 == u32::MAX {
                c.1 = it.span().end;
            }
        }
    }
    fn visit_class(&mut self, it: &Class<'a>) {
        let it: &'n Class<'a> = unsafe { &*(it as *const _) };
        self.0.push((it, u32::MAX));
        oxc::ast_visit::walk::walk_class(self, it);
    }
}

#[derive(Clone, Copy)]
enum JsxNode<'n, 'a> {
    Element(&'n JSXElement<'a>),
    Fragment(&'n JSXFragment<'a>),
}

impl JsxNode<'_, '_> {
    fn span(&self) -> Span {
        match self {
            JsxNode::Element(e) => e.span,
            JsxNode::Fragment(f) => f.span,
        }
    }
}

/// The JSX trees not inside another JSX tree.
#[derive(Default)]
struct OutermostJsx<'n, 'a>(Vec<JsxNode<'n, 'a>>);

impl<'n, 'a> Visit<'a> for OutermostJsx<'n, 'a> {
    fn visit_jsx_element(&mut self, it: &JSXElement<'a>) {
        // SAFETY of lifetimes: the visitor is only run over nodes that live for 'n.
        let it: &'n JSXElement<'a> = unsafe { &*(it as *const _) };
        self.0.push(JsxNode::Element(it));
    }
    fn visit_jsx_fragment(&mut self, it: &JSXFragment<'a>) {
        let it: &'n JSXFragment<'a> = unsafe { &*(it as *const _) };
        self.0.push(JsxNode::Fragment(it));
    }
}

struct JsxCompiler<'s> {
    source: &'s str,
    /// Each template's arguments: `"html", [parts], svg, host`.
    templates: Vec<String>,
    host_name: String,
    fragment_name: String,
    /// `sc-<tag>` while compiling JSX of a scoped component: added to every element.
    scope: Option<String>,
    /// Outside shadow DOM, `<slot>` becomes a slot part that relocates the host's children.
    emulate_slots: bool,
    /// Classes the current element gets besides its own (scope, slot container).
    pending_class: Option<String>,
    /// The local name of `Dynamic` from the page module, and whether the server-only parts of it are kept (`CodegenOptions2::page_server`).
    dynamic_name: Option<String>,
    page_server: bool,
    /// The template the last `finish` made, for `ssr.rs`.
    last: Option<crate::ssr::Finished>,
    /// Whether the value `classify` last returned is a function expression (an event handler written inline).
    fn_literal: bool,
}

/// The component class a JSX tree belongs to.
struct JsxContext {
    span: Span,
    scope: Option<String>,
    emulate_slots: bool,
}

/// One template being built.
struct Builder {
    html: String,
    parts: Vec<String>,
    /// `parts`, structured (what `ssr.rs` reads).
    part_info: Vec<crate::ssr::Part>,
    values: Vec<String>,
    host: Vec<String>,
    host_values: Vec<String>,
    marks: usize,
    key: Option<String>,
}

impl<'s> JsxCompiler<'s> {
    /// Take the scoping of the innermost component class around `at`.
    fn enter(&mut self, contexts: &[JsxContext], at: Span) {
        let ctx = contexts
            .iter()
            .filter(|c| c.span.start <= at.start && at.end <= c.span.end)
            .min_by_key(|c| c.span.end - c.span.start);
        self.scope = ctx.and_then(|c| c.scope.clone());
        self.emulate_slots = ctx.is_some_and(|c| c.emulate_slots);
    }

    fn new_builder() -> Builder {
        Builder {
            html: String::new(),
            parts: Vec::new(),
            part_info: Vec::new(),
            values: Vec::new(),
            host: Vec::new(),
            host_values: Vec::new(),
            marks: 0,
            key: None,
        }
    }

    fn finish(&mut self, b: Builder, svg: bool) -> String {
        // The runtime's defaults (`svg` false, no host parts) are left off the call.
        let tail = match (svg, b.host.is_empty()) {
            (false, true) => String::new(),
            (true, true) => ", true".to_owned(),
            (_, false) => format!(", {svg}, [{}]", b.host.join(", ")),
        };
        let parts = if b.parts.is_empty() && tail.is_empty() { String::new() } else { format!(", [{}]", b.parts.join(", ")) };
        // A template identical to an earlier one in the module is that one.
        let def = format!("{}{parts}{tail}", json(&b.html));
        let index = match self.templates.iter().position(|t| *t == def) {
            Some(i) => i,
            None => {
                self.templates.push(def);
                self.templates.len() - 1
            }
        };
        let mut values = b.host_values;
        values.extend(b.values);
        self.last = Some(crate::ssr::Finished {
            index,
            html: b.html,
            parts: b.part_info,
            values: values.clone(),
            has_host: !b.host.is_empty(),
            has_key: b.key.is_some(),
            svg,
        });
        match b.key {
            Some(k) => format!("__rs_t(__rs_tmpl{index}, [{}], {k})", values.join(", ")),
            None => format!("__rs_t(__rs_tmpl{index}, [{}])", values.join(", ")),
        }
    }

    /// `<Fn a={1}>kids</Fn>` → `__rs_fc(Fn, { a: 1 }, [kids])`.
    fn functional(&mut self, el: &JSXElement, tag: &str) -> Result<String, String> {
        // A `<Dynamic>` in a browser build: an empty part. The server renders it, so its loader, body and fallback leave the bundle.
        if !self.page_server && self.dynamic_name.as_deref() == Some(tag) {
            return Ok(format!("__rs_fc({tag}, {{}}, [])"));
        }
        let mut props = Vec::new();
        for a in &el.opening_element.attributes {
            match a {
                JSXAttributeItem::SpreadAttribute(sp) => props.push(format!("...{}", self.compile_in(sp.argument.span(), &sp.argument)?)),
                JSXAttributeItem::Attribute(attr) => {
                    let name = attr_name(attr);
                    let value = match &attr.value {
                        None => "true".to_owned(),
                        Some(JSXAttributeValue::StringLiteral(s)) => json(&s.value),
                        Some(JSXAttributeValue::ExpressionContainer(c)) => match c.expression.as_expression() {
                            Some(e) => self.compile_in(e.span(), e)?,
                            None => continue,
                        },
                        Some(JSXAttributeValue::Element(e)) => self.compile_root(JsxNode::Element(e))?,
                        Some(JSXAttributeValue::Fragment(f)) => self.compile_root(JsxNode::Fragment(f))?,
                    };
                    props.push(format!("{}: {value}", json(&name)));
                }
            }
        }
        // A `<Dynamic>` lists the custom elements its markup names (`$tags`): the shell hoists their scoped styles into the head (pages-build.js).
        if self.dynamic_name.as_deref() == Some(tag) {
            let text = el.span.source_text(self.source);
            let mut tags: Vec<String> = Vec::new();
            for part in text.split('<').skip(1) {
                let name: String = part.chars().take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-').collect();
                if name.contains('-') && name.chars().next().is_some_and(|c| c.is_ascii_lowercase()) && !tags.contains(&name) {
                    tags.push(name);
                }
            }
            if !tags.is_empty() {
                props.push(format!("\"$tags\": [{}]", tags.iter().map(|t| json(t)).collect::<Vec<_>>().join(", ")));
            }
        }
        let mut kids = Vec::new();
        for c in &el.children {
            match c {
                JSXChild::Text(t) => {
                    let txt = clean_jsx_text(&t.span.source_text(self.source));
                    if !txt.is_empty() {
                        kids.push(json(&txt.replace("&lt;", "<").replace("&gt;", ">")));
                    }
                }
                JSXChild::Element(e) => kids.push(self.compile_root(JsxNode::Element(e))?),
                JSXChild::Fragment(f) => kids.push(self.compile_root(JsxNode::Fragment(f))?),
                JSXChild::ExpressionContainer(c) => {
                    if let Some(e) = c.expression.as_expression() {
                        kids.push(self.compile_in(e.span(), e)?);
                    }
                }
                JSXChild::Spread(sp) => kids.push(format!("...{}", self.compile_in(sp.expression.span(), &sp.expression)?)),
            }
        }
        let tag_expr = match &el.opening_element.name {
            JSXElementName::MemberExpression(m) => m.span.source_text(self.source).to_owned(),
            _ => tag.to_owned(),
        };
        // A variable holding a tag name (`const Tag = 'a'`) renders an element: it takes the scope class.
        let scope = self.scope.as_ref().map_or(String::new(), |sc| format!(", {}", json(sc)));
        Ok(format!("__rs_fc({tag_expr}, {{ {} }}, [{}]{scope})", props.join(", "), kids.join(", ")))
    }

    fn is_functional(&self, el: &JSXElement) -> Option<String> {
        match &el.opening_element.name {
            JSXElementName::IdentifierReference(id) => {
                let n = id.name.to_string();
                (n != self.host_name && n != self.fragment_name).then_some(n)
            }
            JSXElementName::MemberExpression(m) => Some(m.span.source_text(self.source).to_owned()),
            _ => None,
        }
    }
    /// The source of an expression with the JSX inside it compiled.
    fn compile_in(&mut self, span: Span, expr: &Expression) -> Result<String, String> {
        let mut found = OutermostJsx::default();
        found.visit_expression(expr);
        let mut out = String::new();
        let mut at = span.start as usize;
        for node in found.0 {
            let s = node.span();
            out.push_str(&self.source[at..s.start as usize]);
            out.push_str(&self.compile_root(node)?);
            at = s.end as usize;
        }
        out.push_str(&self.source[at..span.end as usize]);
        Ok(out)
    }

    fn compile_root(&mut self, node: JsxNode) -> Result<String, String> {
        if let JsxNode::Element(el) = node {
            if let Some(tag) = self.is_functional(el) {
                return self.functional(el, &tag);
            }
        }
        let mut b = Self::new_builder();
        let mut svg = false;
        match node {
            JsxNode::Element(el) => {
                let tag = self.tag(el)?;
                if tag.as_deref() == Some(self.host_name.as_str()) {
                    for a in &el.opening_element.attributes {
                        self.attribute(a, &mut b, true, false)?;
                    }
                    self.children(&el.children, &mut b)?;
                } else {
                    if let Some(t) = &tag {
                        svg = SVG_CHILDREN.contains(&t.as_str());
                    }
                    self.element(el, &mut b, true)?;
                }
            }
            JsxNode::Fragment(f) => self.children(&f.children, &mut b)?,
        }
        Ok(self.finish(b, svg))
    }

    /// The tag of an element; `None` for a component reference other than Host/Fragment.
    fn tag(&self, el: &JSXElement) -> Result<Option<String>, String> {
        Ok(match &el.opening_element.name {
            JSXElementName::Identifier(id) => Some(id.name.to_string()),
            JSXElementName::IdentifierReference(id) => Some(id.name.to_string()),
            JSXElementName::NamespacedName(n) => Some(format!("{}:{}", n.namespace.name, n.name.name)),
            _ => None,
        })
    }

    fn element(&mut self, el: &JSXElement, b: &mut Builder, root: bool) -> Result<(), String> {
        let tag = self.tag(el)?.ok_or("stencilrs runtime: this JSX element name is not supported yet")?;
        if tag == self.fragment_name {
            return self.children(&el.children, b);
        }
        if tag == self.host_name {
            return Err("stencilrs runtime: <Host> must be the root of render()".into());
        }
        if self.is_functional(el).is_some() {
            let value = self.functional(el, &tag)?;
            self.hole(b, value);
            return Ok(());
        }
        if tag == "slot" && self.emulate_slots {
            let mut name = String::new();
            for a in &el.opening_element.attributes {
                if let JSXAttributeItem::Attribute(attr) = a {
                    if attr_name(attr) == "name" {
                        match &attr.value {
                            Some(JSXAttributeValue::StringLiteral(s)) => name = s.value.to_string(),
                            _ => return Err("stencilrs runtime: a <slot> name must be a string literal".into()),
                        }
                    }
                }
            }
            let fallback = if el.children.is_empty() {
                "null".to_owned()
            } else {
                let mut fb = Self::new_builder();
                self.children(&el.children, &mut fb)?;
                self.finish(fb, false)
            };
            b.html.push_str("<!--rs-->");
            b.parts.push(format!("[{}, {SLOT}, {}]", b.marks, json(&name)));
            b.part_info.push(crate::ssr::Part { mark: b.marks, ty: SLOT, name: Some(name.clone()), fn_literal: false });
            b.marks += 1;
            b.values.push(fallback);
            return Ok(());
        }
        let custom = tag.contains('-');
        // Scoped: every element gets the scope class; a slot's container also `-s`.
        let holds_slot = self.emulate_slots
            && el.children.iter().any(|c| matches!(c, JSXChild::Element(e) if matches!(&e.opening_element.name, JSXElementName::Identifier(i) if i.name == "slot")));
        self.pending_class = match (&self.scope, holds_slot) {
            (Some(sc), true) => Some(format!("{sc} {sc}-s")),
            (Some(sc), false) => Some(sc.clone()),
            (None, _) => None,
        };
        b.html.push('<');
        b.html.push_str(&tag);
        let mark = b.marks;
        let before = b.parts.len();
        for a in &el.opening_element.attributes {
            if let JSXAttributeItem::Attribute(attr) = a {
                if root && attr_name(attr) == "key" {
                    if let Some(JSXAttributeValue::ExpressionContainer(c)) = &attr.value {
                        if let Some(e) = c.expression.as_expression() {
                            b.key = Some(self.compile_in(e.span(), e)?);
                        }
                    } else if let Some(JSXAttributeValue::StringLiteral(s)) = &attr.value {
                        b.key = Some(json(&s.value));
                    }
                    continue;
                }
            }
            self.static_or_part(a, b, mark, custom)?;
        }
        if let Some(extra) = self.pending_class.take() {
            b.html.push_str(&format!(" class=\"{extra}\""));
        }
        // `<textarea>{value}</textarea>`: the children are one text part of the element.
        let text_value = if TEXT_ONLY.contains(&tag.as_str()) && el.children.iter().any(|c| !matches!(c, JSXChild::Text(_))) {
            Some(self.text_children(el, &tag)?)
        } else {
            None
        };
        if let Some(value) = &text_value {
            b.parts.push(format!("[{mark}, {TEXT}]"));
            b.part_info.push(crate::ssr::Part { mark, ty: TEXT, name: None, fn_literal: false });
            b.values.push(value.clone());
        }
        if b.parts.len() > before {
            b.html.push_str(" rs");
            b.marks += 1;
        }
        b.html.push('>');
        if VOID.contains(&tag.as_str()) {
            if !el.children.is_empty() {
                return Err(format!("<{tag}> cannot have children"));
            }
            return Ok(());
        }
        if tag == "script" && el.children.iter().any(|c| !matches!(c, JSXChild::Text(_))) {
            return Err("stencilrs runtime: expressions inside <script> are not supported".into());
        }
        if text_value.is_none() {
            self.children(&el.children, b)?;
        }
        b.html.push_str("</");
        b.html.push_str(&tag);
        b.html.push('>');
        Ok(())
    }

    /// The children of a text-only element as one value: the expression itself, or an array of
    /// the texts and expressions when they are mixed (the part joins it, as the vdom's text nodes
    /// would read).
    fn text_children(&mut self, el: &JSXElement, tag: &str) -> Result<String, String> {
        let mut items = Vec::new();
        let mut dynamic = 0;
        for c in &el.children {
            match c {
                JSXChild::Text(t) => {
                    let txt = clean_jsx_text(&t.span.source_text(self.source));
                    if !txt.is_empty() {
                        items.push(json(&txt.replace("&lt;", "<").replace("&gt;", ">")));
                    }
                }
                JSXChild::ExpressionContainer(c) => {
                    if let Some(e) = c.expression.as_expression() {
                        items.push(self.compile_in(e.span(), e)?);
                        dynamic += 1;
                    }
                }
                _ => return Err(format!("stencilrs runtime: <{tag}> can only hold text and expressions")),
            }
        }
        Ok(if items.len() == 1 && dynamic == 1 { items.remove(0) } else { format!("[{}]", items.join(", ")) })
    }

    /// Attributes of `<Host>`: all dynamic, bound to the element itself.
    fn attribute(&mut self, a: &JSXAttributeItem, b: &mut Builder, host: bool, _custom: bool) -> Result<(), String> {
        debug_assert!(host);
        let (ty, name, value) = self.classify(a, true)?;
        if let Some((ty, name, value)) = ty.map(|t| (t, name, value)) {
            b.host.push(match name {
                Some(n) => format!("[{ty}, {}]", json(&n)),
                None => format!("[{ty}]"),
            });
            b.host_values.push(value);
        }
        Ok(())
    }

    fn static_or_part(&mut self, a: &JSXAttributeItem, b: &mut Builder, mark: usize, custom: bool) -> Result<(), String> {
        if let JSXAttributeItem::Attribute(attr) = a {
            let name = html_attr_name(&attr_name(attr));
            let plain = !custom || matches!(name.as_str(), "class" | "id" | "slot" | "style" | "part");
            let simple = !name.chars().any(|c| c.is_ascii_uppercase()) && !name.starts_with("on");
            match &attr.value {
                None if plain && simple => {
                    b.html.push(' ');
                    b.html.push_str(&name);
                    return Ok(());
                }
                Some(JSXAttributeValue::StringLiteral(s)) if plain && simple => {
                    let raw = &self.source[s.span.start as usize + 1..s.span.end as usize - 1];
                    if name == "class" {
                        if let Some(extra) = self.pending_class.take() {
                            b.html.push_str(&format!(" class=\"{} {extra}\"", raw.replace('"', "&quot;")));
                            return Ok(());
                        }
                    }
                    b.html.push_str(&format!(" {name}=\"{}\"", raw.replace('"', "&quot;")));
                    return Ok(());
                }
                _ => {}
            }
        }
        let (ty, name, value) = self.classify(a, custom)?;
        if let Some(ty) = ty {
            b.part_info.push(crate::ssr::Part { mark, ty, name: name.clone(), fn_literal: self.fn_literal });
            b.parts.push(match name {
                Some(n) => format!("[{mark}, {ty}, {}]", json(&n)),
                None => format!("[{mark}, {ty}]"),
            });
            b.values.push(value);
        }
        Ok(())
    }

    /// A dynamic attribute: its part type, name and value expression.
    fn classify(&mut self, a: &JSXAttributeItem, _custom: bool) -> Result<(Option<u8>, Option<String>, String), String> {
        self.fn_literal = false;
        match a {
            JSXAttributeItem::SpreadAttribute(s) => Ok((Some(SPREAD), None, self.compile_in(s.argument.span(), &s.argument)?)),
            JSXAttributeItem::Attribute(attr) => {
                let name = attr_name(attr);
                let value = match &attr.value {
                    None => "true".to_owned(),
                    Some(JSXAttributeValue::StringLiteral(s)) => json(&s.value),
                    Some(JSXAttributeValue::ExpressionContainer(c)) => match c.expression.as_expression() {
                        Some(e) => {
                            let v = self.compile_in(e.span(), e)?;
                            // Set after the compile: a nested template's own `classify` resets it.
                            self.fn_literal = matches!(e.without_parentheses(), Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_));
                            v
                        }
                        None => return Ok((None, None, String::new())),
                    },
                    Some(JSXAttributeValue::Element(e)) => self.compile_root(JsxNode::Element(e))?,
                    Some(JSXAttributeValue::Fragment(f)) => self.compile_root(JsxNode::Fragment(f))?,
                };
                Ok(match name.as_str() {
                    "key" => (None, None, value),
                    "class" | "className" => (Some(CLASS), None, value),
                    "style" => (Some(STYLE), None, value),
                    "ref" => (Some(REF), None, value),
                    n if n.len() > 2 && n.starts_with("on") && (n.as_bytes()[2].is_ascii_uppercase() || n.as_bytes()[2] == b'-') => {
                        (Some(EVENT), Some(n.to_owned()), value)
                    }
                    n => (Some(ATTR), Some(n.to_owned()), value),
                })
            }
        }
    }

    fn children(&mut self, children: &[JSXChild], b: &mut Builder) -> Result<(), String> {
        for child in children {
            match child {
                JSXChild::Text(t) => b.html.push_str(&clean_jsx_text(&t.span.source_text(self.source))),
                JSXChild::Element(el) => {
                    let tag = self.tag(el)?;
                    if tag.as_deref() == Some(self.host_name.as_str()) {
                        return Err("stencilrs runtime: <Host> must be the root of render()".into());
                    }
                    self.element(el, b, false)?
                }
                JSXChild::Fragment(f) => self.children(&f.children, b)?,
                JSXChild::ExpressionContainer(c) => {
                    let Some(e) = c.expression.as_expression() else { continue };
                    let value = self.compile_in(e.span(), e)?;
                    self.hole(b, value);
                }
                JSXChild::Spread(s) => {
                    let value = self.compile_in(s.expression.span(), &s.expression)?;
                    self.hole(b, value);
                }
            }
        }
        Ok(())
    }

    fn hole(&mut self, b: &mut Builder, value: String) {
        b.html.push_str("<!--rs-->");
        b.parts.push(format!("[{}, {NODE}]", b.marks));
        b.part_info.push(crate::ssr::Part { mark: b.marks, ty: NODE, name: None, fn_literal: false });
        b.marks += 1;
        b.values.push(value);
    }
}

fn attr_name(attr: &JSXAttribute) -> String {
    match &attr.name {
        JSXAttributeName::Identifier(id) => id.name.to_string(),
        JSXAttributeName::NamespacedName(n) => format!("{}:{}", n.namespace.name, n.name.name),
    }
}

fn html_attr_name(name: &str) -> String {
    match name {
        "className" => "class".into(),
        "htmlFor" => "for".into(),
        n => n.to_owned(),
    }
}

/// JSX whitespace: lines trimmed (but the first line's start and the last line's end), empty
/// lines dropped, the rest joined with a space. Then escaped for HTML.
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
