//! `@Page` and `<Dynamic>` (docs/pages.md): what the compiler reads of a page, and what it checks.
//!
//! A page is a `@Component` class with `@Page({ route, ... })` from `@popcorn245/stencilrs/page`. The compiler consumes the decorator (it is
//! never applied through `__rs_decorate`), reads the route and the shape of the page into [`PageMeta`] (returned beside the component metadata,
//! which stays what Stencil's is), and checks what it can: that the route is well formed, that a `<Dynamic>` is in the page's own `render()`
//! and its body has nothing a part with no host could not run, that a hole reads only `this.data` and `this.params`, and that the static
//! parts of the page do not ask for the request.

use oxc::ast::ast::*;
use oxc::ast_visit::Visit;
use oxc::span::{GetSpan, Span};
use oxc::syntax::scope::ScopeFlags;
use serde::Serialize;

use crate::codegen::{ComponentExport, decorator_name};
use crate::eval::property_key_name;
use crate::meta::{ComponentMeta, Diagnostic, Level};

pub const PAGE_MODULE: &str = "@popcorn245/stencilrs/page";

/// The static members of a page that only the server runs: a browser build leaves them out.
pub const SERVER_STATICS: [&str; 4] = ["load", "head", "guard", "dynamicHead"];
/// What `load({ ... })` is given at build time: `params`, and nothing of a request.
const REQUEST_NAMES: [&str; 9] = ["rq", "req", "request", "cookies", "headers", "url", "locals", "signal", "res"];

#[derive(Debug, Clone, Serialize)]
pub struct PageParam {
    pub name: String,
    pub optional: bool,
    #[serde(rename = "catchAll")]
    pub catch_all: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PageHole {
    pub defer: bool,
    pub fallback: bool,
    pub error: bool,
    pub cache: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PageMeta {
    #[serde(rename = "className")]
    pub class_name: String,
    #[serde(rename = "tagName")]
    pub tag_name: Option<String>,
    pub route: String,
    pub params: Vec<PageParam>,
    pub prerender: bool,
    /// `'404'` (default) or `'blocking'`.
    pub fallback: String,
    /// `'in-order'` (default) or `'out-of-order'`.
    pub streaming: String,
    #[serde(rename = "resumeData")]
    pub resume_data: bool,
    #[serde(rename = "hasLoad")]
    pub has_load: bool,
    #[serde(rename = "hasHead")]
    pub has_head: bool,
    #[serde(rename = "hasGuard")]
    pub has_guard: bool,
    #[serde(rename = "hasDynamicHead")]
    pub has_dynamic_head: bool,
    pub holes: Vec<PageHole>,
}

/// The local names of `Page` and `Dynamic` imported from the page module.
#[derive(Debug, Clone, Default)]
pub struct Names {
    pub page: Option<String>,
    pub dynamic: Option<String>,
}

pub fn names(program: &Program) -> Names {
    let mut out = Names::default();
    for stmt in &program.body {
        let Statement::ImportDeclaration(imp) = stmt else { continue };
        if imp.source.value.as_str() != PAGE_MODULE {
            continue;
        }
        for spec in imp.specifiers.iter().flatten() {
            let ImportDeclarationSpecifier::ImportSpecifier(s) = spec else { continue };
            match s.imported.name().as_str() {
                "Page" => out.page = Some(s.local.name.to_string()),
                "Dynamic" => out.dynamic = Some(s.local.name.to_string()),
                _ => {}
            }
        }
    }
    out
}

/// The decorator `@Page(...)` of a class, as written.
pub fn page_decorator<'n, 'a>(class: &'n Class<'a>, page: &str) -> Option<&'n Decorator<'a>> {
    class.decorators.iter().find(|d| decorator_name(d) == Some(page))
}

/// The object literal given to `@Page({ ... })`.
pub fn page_options<'n, 'a>(d: &'n Decorator<'a>) -> Option<&'n ObjectExpression<'a>> {
    let Expression::CallExpression(call) = &d.expression else { return None };
    match call.arguments.first() {
        Some(Argument::ObjectExpression(o)) => Some(o),
        _ => None,
    }
}

/// `/a/:id`, `/a/:id?`, `/docs/*rest`, `/`: the params of a route, or what is wrong with it.
pub fn parse_route(route: &str) -> Result<Vec<PageParam>, String> {
    if !route.starts_with('/') {
        return Err(format!("the route {route:?} must start with \"/\""));
    }
    if route == "/" {
        return Ok(Vec::new());
    }
    let segments: Vec<&str> = route[1..].split('/').collect();
    let mut params: Vec<PageParam> = Vec::new();
    for (i, seg) in segments.iter().enumerate() {
        let last = i == segments.len() - 1;
        let (name, optional, catch_all) = if let Some(rest) = seg.strip_prefix(':') {
            match rest.strip_suffix('?') {
                Some(n) => (n, true, false),
                None => (rest, false, false),
            }
        } else if let Some(rest) = seg.strip_prefix('*') {
            (rest, false, true)
        } else {
            if seg.is_empty() {
                return Err(format!("the route {route:?} has an empty segment"));
            }
            if seg.contains(':') || seg.contains('*') || seg.contains('?') {
                return Err(format!("the segment {seg:?} of the route {route:?} mixes text and a parameter: a parameter is a whole segment (\":id\", \":id?\", \"*rest\")"));
            }
            continue;
        };
        let valid = !name.is_empty()
            && name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid {
            return Err(format!("the parameter {seg:?} of the route {route:?} needs a name of letters, digits and \"_\""));
        }
        if (optional || catch_all) && !last {
            return Err(format!("{seg:?} must be the last segment of the route {route:?}"));
        }
        if params.iter().any(|p| p.name == name) {
            return Err(format!("the parameter {name:?} is twice in the route {route:?}"));
        }
        params.push(PageParam { name: name.to_owned(), optional, catch_all });
    }
    Ok(params)
}

fn err(span: Span, message: String) -> Diagnostic {
    Diagnostic { level: Level::Error, message, start: span.start, end: span.end }
}

/// Reads and checks every page in the program.
pub fn scan(
    program: &Program,
    components: &[ComponentMeta],
    component_alias: &str,
    export: ComponentExport,
) -> (Vec<PageMeta>, Vec<Diagnostic>) {
    let n = names(program);
    if n.page.is_none() && n.dynamic.is_none() {
        return (Vec::new(), Vec::new());
    }
    let mut v = Scan {
        names: n,
        components,
        component_alias,
        export,
        pages: Vec::new(),
        diags: Vec::new(),
        page: None,
        in_render: false,
        depth: 0,
        dynamic: 0,
    };
    v.visit_program(program);
    (v.pages, v.diags)
}

struct Scan<'s> {
    names: Names,
    components: &'s [ComponentMeta],
    component_alias: &'s str,
    export: ComponentExport,
    pages: Vec<PageMeta>,
    diags: Vec<Diagnostic>,
    /// The index in `pages` of the class being visited, when it is a page.
    page: Option<usize>,
    in_render: bool,
    /// Functions entered since the class body: the method itself is 1.
    depth: u32,
    /// `<Dynamic>` elements entered.
    dynamic: u32,
}

impl Scan<'_> {
    fn is_dynamic(&self, name: &JSXElementName) -> bool {
        match (&self.names.dynamic, name) {
            (Some(d), JSXElementName::IdentifierReference(id)) => id.name.as_str() == d,
            (Some(d), JSXElementName::Identifier(id)) => id.name.as_str() == d,
            _ => false,
        }
    }
    fn page_meta(&mut self, class: &Class) -> Option<usize> {
        let page_local = self.names.page.clone()?;
        let dec = page_decorator(class, &page_local)?;
        let class_name = class.id.as_ref().map(|i| i.name.to_string()).unwrap_or_default();
        if self.export != ComponentExport::Stencilrs {
            self.diags.push(err(dec.span, "RS_PAGE_RUNTIME: @Page needs runtime: 'stencilrs' (the stencilrs runtime and its string renderer); this build uses Stencil's runtime".into()));
        }
        if !class.decorators.iter().any(|d| decorator_name(d) == Some(self.component_alias)) {
            self.diags.push(err(dec.span, format!("RS_PAGE_COMPONENT: @Page goes on a @Component class; {class_name} has no @Component")));
        }
        let Some(opts) = page_options(dec) else {
            self.diags.push(err(dec.span, "RS_PAGE_ROUTE: @Page needs an object literal with a route: @Page({ route: '/products/:id' })".into()));
            return None;
        };
        let mut route = None;
        let mut meta = PageMeta {
            class_name: class_name.clone(),
            tag_name: self.components.iter().find(|c| c.component_class_name == class_name).map(|c| c.tag_name.clone()),
            route: String::new(),
            params: Vec::new(),
            prerender: false,
            fallback: "404".into(),
            streaming: "in-order".into(),
            resume_data: true,
            has_load: false,
            has_head: false,
            has_guard: false,
            has_dynamic_head: false,
            holes: Vec::new(),
        };
        for p in &opts.properties {
            let ObjectPropertyKind::ObjectProperty(p) = p else { continue };
            let Some(key) = property_key_name(&p.key) else { continue };
            let text = match &p.value {
                Expression::StringLiteral(s) => Some(s.value.to_string()),
                Expression::TemplateLiteral(t) if t.expressions.is_empty() && t.quasis.len() == 1 => t.quasis[0].value.cooked.as_ref().map(|c| c.to_string()),
                _ => None,
            };
            match key.as_str() {
                "route" => route = Some((text, p.value.span())),
                "prerender" => meta.prerender = !matches!(&p.value, Expression::BooleanLiteral(b) if !b.value),
                "fallback" => match text.as_deref() {
                    Some("404") | Some("blocking") => meta.fallback = text.unwrap(),
                    _ => self.diags.push(err(p.value.span(), "RS_PAGE_OPTION: fallback is '404' or 'blocking'".into())),
                },
                "streaming" => match text.as_deref() {
                    Some("in-order") | Some("out-of-order") => meta.streaming = text.unwrap(),
                    _ => self.diags.push(err(p.value.span(), "RS_PAGE_OPTION: streaming is 'in-order' or 'out-of-order'".into())),
                },
                "resumeData" => meta.resume_data = !matches!(&p.value, Expression::BooleanLiteral(b) if !b.value),
                _ => {}
            }
        }
        match route {
            Some((Some(r), span)) => match parse_route(&r) {
                Ok(params) => {
                    meta.route = r;
                    meta.params = params;
                }
                Err(e) => self.diags.push(err(span, format!("RS_PAGE_ROUTE: {e}"))),
            },
            Some((None, span)) => self.diags.push(err(span, "RS_PAGE_ROUTE: the route must be a string literal (the compiler reads it)".into())),
            None => self.diags.push(err(dec.span, "RS_PAGE_ROUTE: @Page needs a route: @Page({ route: '/products/:id' })".into())),
        }
        for el in &class.body.body {
            let (is_static, key) = match el {
                ClassElement::MethodDefinition(m) => (m.r#static, property_key_name(&m.key)),
                ClassElement::PropertyDefinition(p) => (p.r#static, property_key_name(&p.key)),
                _ => continue,
            };
            if !is_static {
                continue;
            }
            match key.as_deref() {
                Some("load") => meta.has_load = true,
                Some("head") => meta.has_head = true,
                Some("guard") => meta.has_guard = true,
                Some("dynamicHead") => meta.has_dynamic_head = true,
                _ => {}
            }
        }
        self.pages.push(meta);
        Some(self.pages.len() - 1)
    }
    /// `static load({ params, request })`: what a build-time load is not given.
    fn check_load_params(&mut self, params: &FormalParameters) {
        let Some(first) = params.items.first() else { return };
        if let BindingPattern::ObjectPattern(o) = &first.pattern {
            for p in &o.properties {
                if let Some(name) = property_key_name(&p.key) {
                    if REQUEST_NAMES.contains(&name.as_str()) {
                        self.diags.push(err(p.span, format!("RS_PAGE_STATIC_REQUEST: the static part of a page cannot read the request (\"{name}\"); load() runs once at build time with {{ params }}. Move what depends on the request into <Dynamic load={{(rq) => ...}}>")));
                    }
                }
            }
        }
    }
}

impl<'a> Visit<'a> for Scan<'_> {
    fn visit_class(&mut self, class: &Class<'a>) {
        let saved = (self.page, self.in_render, self.depth, self.dynamic);
        self.page = self.page_meta(class);
        self.in_render = false;
        self.depth = 0;
        self.dynamic = 0;
        oxc::ast_visit::walk::walk_class(self, class);
        (self.page, self.in_render, self.depth, self.dynamic) = saved;
    }
    fn visit_method_definition(&mut self, m: &MethodDefinition<'a>) {
        let saved = self.in_render;
        let name = property_key_name(&m.key);
        self.in_render = !m.r#static && name.as_deref() == Some("render");
        if self.page.is_some() && m.r#static && name.as_deref() == Some("load") {
            self.check_load_params(&m.value.params);
        }
        oxc::ast_visit::walk::walk_method_definition(self, m);
        self.in_render = saved;
    }
    fn visit_property_definition(&mut self, p: &PropertyDefinition<'a>) {
        let saved = self.in_render;
        self.in_render = false;
        if self.page.is_some() && p.r#static && property_key_name(&p.key).as_deref() == Some("load") {
            if let Some(Expression::ArrowFunctionExpression(f)) = &p.value {
                self.check_load_params(&f.params);
            } else if let Some(Expression::FunctionExpression(f)) = &p.value {
                self.check_load_params(&f.params);
            }
        }
        oxc::ast_visit::walk::walk_property_definition(self, p);
        self.in_render = saved;
    }
    fn visit_function(&mut self, f: &Function<'a>, flags: ScopeFlags) {
        self.depth += 1;
        oxc::ast_visit::walk::walk_function(self, f, flags);
        self.depth -= 1;
    }
    fn visit_arrow_function_expression(&mut self, f: &ArrowFunctionExpression<'a>) {
        self.depth += 1;
        oxc::ast_visit::walk::walk_arrow_function_expression(self, f);
        self.depth -= 1;
    }
    fn visit_static_member_expression(&mut self, m: &StaticMemberExpression<'a>) {
        if self.page.is_some() && matches!(m.object, Expression::ThisExpression(_)) {
            let name = m.property.name.as_str();
            if self.dynamic > 0 {
                if name != "data" && name != "params" {
                    self.diags.push(err(m.span, format!("RS_PAGE_THIS: a <Dynamic> reads this.{name}; the server runs it on a fresh instance that has the page's data and params only. Read this.data or this.params, or put it in a component")));
                }
            } else if matches!(name, "rq" | "req" | "request") {
                self.diags.push(err(m.span, format!("RS_PAGE_STATIC_REQUEST: the static part of a page cannot read the request (this.{name}); wrap what depends on it in <Dynamic load={{(rq) => ...}}>")));
            }
        }
        oxc::ast_visit::walk::walk_static_member_expression(self, m);
    }
    fn visit_jsx_element(&mut self, el: &JSXElement<'a>) {
        if !self.is_dynamic(&el.opening_element.name) {
            return oxc::ast_visit::walk::walk_jsx_element(self, el);
        }
        let span = el.opening_element.name.span();
        if self.page.is_none() || !self.in_render || self.depth != 1 || self.dynamic > 0 {
            let why = if self.page.is_none() {
                "outside a @Page component"
            } else if self.dynamic > 0 {
                "inside another <Dynamic>"
            } else if !self.in_render {
                "outside render()"
            } else {
                "inside a function or a list (a hole's identity would depend on the data)"
            };
            self.diags.push(err(span, format!("RS_PAGE_DYNAMIC_PLACEMENT: <Dynamic> is only allowed directly in the render() of the @Page component, not {why}")));
        } else if let Some(i) = self.page {
            let mut hole = PageHole::default();
            let mut has_body = false;
            for a in &el.opening_element.attributes {
                if let JSXAttributeItem::Attribute(a) = a {
                    let JSXAttributeName::Identifier(n) = &a.name else { continue };
                    match n.name.as_str() {
                        "defer" => hole.defer = !matches!(&a.value, Some(JSXAttributeValue::ExpressionContainer(c)) if matches!(&c.expression, JSXExpression::BooleanLiteral(b) if !b.value)),
                        "fallback" => hole.fallback = true,
                        "error" => hole.error = true,
                        "cache" => hole.cache = true,
                        "load" => has_body = true,
                        _ => {}
                    }
                }
            }
            if !has_body {
                self.diags.push(err(span, "RS_PAGE_DYNAMIC_LOAD: <Dynamic> needs load={(rq) => ...} and a body, {(value) => <markup />}".into()));
            }
            self.pages[i].holes.push(hole);
        }
        self.dynamic += 1;
        oxc::ast_visit::walk::walk_jsx_element(self, el);
        self.dynamic -= 1;
    }
    fn visit_jsx_opening_element(&mut self, el: &JSXOpeningElement<'a>) {
        if self.dynamic > 0 && !self.is_dynamic(&el.name) {
            let plain = matches!(&el.name, JSXElementName::Identifier(id) if !id.name.contains('-'));
            for a in &el.attributes {
                match a {
                    JSXAttributeItem::Attribute(a) => {
                        let JSXAttributeName::Identifier(n) = &a.name else { continue };
                        let name = n.name.as_str();
                        let handler = name.len() > 2 && name.starts_with("on") && name[2..].chars().next().is_some_and(|c| c.is_ascii_uppercase());
                        if handler || name == "ref" {
                            self.diags.push(err(a.span, format!("RS_PAGE_DYNAMIC_LIVE: {name} in a <Dynamic> body: a part rendered per request has no component to run it. Put the element in a component that owns the handler")));
                        }
                    }
                    JSXAttributeItem::SpreadAttribute(s) if plain => {
                        self.diags.push(err(s.span, "RS_PAGE_DYNAMIC_LIVE: a spread on an element of a <Dynamic> body can carry handlers and refs, which have no component to run them. Put the element in a component".into()));
                    }
                    _ => {}
                }
            }
        }
        oxc::ast_visit::walk::walk_jsx_opening_element(self, el);
    }
}

/// The text of the object given to `@Page(...)`, for `Class.__page = ...`.
pub fn options_source<'s>(d: &Decorator, source: &'s str) -> Option<&'s str> {
    page_options(d).map(|o| o.span.source_text(source))
}
