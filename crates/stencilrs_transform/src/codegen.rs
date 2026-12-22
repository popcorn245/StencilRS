//! Code generation for Stencil's component outputs, selected by `componentExport`:
//!
//! - `customelement`: what `transpileSync` emits by default, the path `@stencil/unplugin` uses and
//!   the shape of the `standalone` output target.
//! - `module`: the same classes, kept exported and registered with `proxyCustomElement` instead
//!   of defined (`addModuleMetadataProxies`).
//! - `lazy`: the lazy-loading (`loader-bundle`) shape, a class that takes over a bootstrapped host
//!   (`registerInstance`) instead of being the element.
//! - `ssr`: the same takeover for Stencil's hydrate (server-side rendering) runtime: the class
//!   stays a class, with its style and runtime metadata as static getters (`cmpMeta`).
//!
//! Ports `nativeComponentTransform`, `lazyComponentTransform` and `ssrComponentTransform` and
//! their friends (`transformers/component-native/*`, `component-lazy/*`, `component-ssr/*`,
//! `define-custom-element.ts`,
//! `update-stencil-core-import.ts`, `style-imports.ts`, `automatic-key-insertion/`,
//! `utils/format-component-runtime-meta.ts`).
//!
//! The Stencil-specific rewrites are applied as text edits on the original TypeScript, then
//! oxc strips the types and compiles the JSX, the way TypeScript's own emit does in Stencil.

use rustc_hash::FxHashMap;
use std::cell::OnceCell;
use std::path::{Path, PathBuf};

use oxc::allocator::{Allocator, TakeIn};
use oxc::ast::ast::{
    AccessorProperty, Argument, CallExpression, Class, ClassElement, ConditionalExpression,
    Declaration, Decorator, Expression, ImportDeclarationSpecifier, JSXAttributeItem,
    JSXAttributeName, JSXElementName, JSXFragment, JSXOpeningElement, MethodDefinition,
    MethodDefinitionKind, ObjectExpression, ObjectPropertyKind, Program, PropertyDefinition,
    ReturnStatement, Statement, StringLiteral, TSEnumDeclaration,
};
use oxc::ast::builder::AstBuilder;
use oxc::ast_visit::{Visit, VisitMut, walk, walk_mut};
use oxc::codegen::{Codegen, CodegenOptions, CommentOptions};
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::{GetSpan, SourceType, Span};
use oxc::transformer::{JsxOptions, JsxRuntime, TransformOptions, Transformer, TypeScriptOptions};
use serde_json::Value;

use crate::analyze::{Members, foreign_class_members, import_aliases, style_url_modes};
use crate::compiler_meta::{self, MetaInput, VdomMeta, decorator_getters, scan_vdom_program};
use crate::consts::{Lit, enum_values, order_like_object_keys};
use crate::edits::Edits;
use crate::eval::property_key_name;
use crate::locals::Locals;
use crate::meta::{ComponentMeta, Encapsulation, PropType, WatcherMeta};
use crate::resolve::Resolver;
use crate::scope_css::{scope_css, scope_id};

pub const DEFAULT_CORE_IMPORT_PATH: &str = "@stencil/core/runtime/client/standalone";
/// What `ComponentExport::Ssr` imports the runtime from (`STENCIL_INTERNAL_SSR_PLATFORM_ID`).
pub const SSR_CORE_IMPORT_PATH: &str = "@stencil/core/runtime/server";

#[derive(Debug, Clone)]
pub enum Jsx {
    /// `h()` calls (TypeScript `jsx: react`, factory `h`, fragment `Fragment`).
    Classic,
    /// `_jsx()` calls from `<import_source>/jsx-runtime` (TypeScript `jsx: react-jsx`).
    Automatic { import_source: String },
}

/// Which output a component compiles to: Stencil's `componentExport`. `transpileSync` reaches
/// `Lazy` with `componentExport: null`; `Ssr` only exists in Stencil's hydrate build, which runs
/// the same `componentExport: null` with the server runtime as the core import.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ComponentExport {
    /// `const X = class extends HTMLElement`, defined with `defineCustomElement`.
    #[default]
    CustomElement,
    /// `export const X = class extends HTMLElement`, registered with `proxyCustomElement`.
    Module,
    /// `export const X = class` taking over a host: `registerInstance(this, hostRef)`.
    Lazy,
    /// `export class X` taking over a host like `Lazy`, with `static get cmpMeta()` and `style`.
    Ssr,
    /// Experimental: for the stencilrs runtime (`runtime.js`), compiled templates, no vdom.
    Stencilrs,
}

/// Stencil's `componentMetadata`: what the compiler's metadata is added to the class as.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ComponentMetadata {
    #[default]
    None,
    /// `static get COMPILER_META()`: the metadata `newSpecPage` registers components with.
    CompilerStatic,
    /// The same metadata, but beside the code instead of in it: the code is what `None` generates, and `Generated::meta` has each
    /// component's `static get COMPILER_META()` member text. One analysis and one generation, for a caller (the Vite plugin's flag scan)
    /// that needs the metadata of the very module it compiles.
    Result,
}

#[derive(Debug, Clone)]
pub struct CodegenOptions2 {
    pub file: String,
    /// Add the compiler's metadata to each component class. Default `None`.
    pub component_metadata: ComponentMetadata,
    /// Import and attach the component's styles. Stencil's `style: 'static'` (default); `null`
    /// (`false` here) leaves the styles out, as `@stencil/unplugin`'s spec-page mode does.
    pub emit_styles: bool,
    /// The output to generate. Default `CustomElement`.
    pub component_export: ComponentExport,
    /// Build-accurate metadata: follow relative imports and know lib types, as a full
    /// `stencil build` does. Off: exactly what single-file `transpileSync` produces.
    pub resolve_imports: bool,
    /// Report a prop, event or method whose `complexType` cannot be computed as not ported
    /// (an error starting with `stencilrs:`), so Stencil's compiler handles the file.
    pub complex_types: bool,
    pub core_import_path: String,
    pub jsx: Jsx,
    /// Also return a source map from the generated module to the original source.
    pub source_map: bool,
    /// Compile every class in the file as a base class a component can extend (Stencil's
    /// `transformAsBaseClass`, which @stencil/unplugin uses for the files ancestors live in):
    /// `extends HTMLElement` where a class extends nothing, and a constructor calling `super()`.
    pub transform_as_base_class: bool,
    /// TypeScript's `useDefineForClassFields`, which is on at an ES2022 target. Off (a Stencil
    /// project's `tsconfig` usually says so): a field's initializer is an assignment in the
    /// constructor after the host is registered, as in Stencil's output, and fields without an
    /// initializer are dropped, so nothing shadows the property accessors the runtime defines on
    /// the prototype, and a tool that lowers class fields later cannot move the initializers ahead
    /// of `__registerHost()`.
    pub use_define_for_class_fields: bool,
    /// Keep what only a server runs in a `@Page` component and its `<Dynamic>`s (`static load`, `head`, `guard`, `dynamicHead`, a hole's `load` and body):
    /// a browser build sets this to false and they leave the bundle. Default true.
    pub page_server: bool,
    /// Emit `static __ssr(__p, __sp, __rn, __a)` compiled string-renderer methods on eligible `stencilrs` components. Default false.
    pub ssr_render: bool,
}

/// A generated module and, when asked for, its source map (v3 JSON).
pub struct Generated {
    pub code: String,
    pub map: Option<String>,
    /// `ComponentMetadata::Result`: the `COMPILER_META` getter of each component, in class order.
    pub meta: Vec<String>,
    /// What `meta` is built from, per component class: its name, `has_modern_property_decls`, `has_heritage`.
    pub(crate) meta_inputs: Vec<(String, bool, bool)>,
    /// Scanned vdom metadata per component class, collected directly from the transformed AST.
    pub(crate) vdom: FxHashMap<String, VdomMeta>,
}

const KEEP_IMPORTS: [&str; 24] = [
    "Build",
    "Env",
    "Fragment",
    "Host",
    "Mixin",
    "ReactiveControllerHost",
    "forceUpdate",
    "forceModeUpdate",
    "getAssetPath",
    "getElement",
    "getMode",
    "getRenderingRef",
    "getShadowRoot",
    "h",
    "jsx",
    "jsxs",
    "readTask",
    "render",
    "setErrorHandler",
    "setMode",
    "setPlatformHelpers",
    "setTagTransformer",
    "transformTag",
    "writeTask",
];

pub(crate) const MEMBER_DECORATORS_TO_REMOVE: [&str; 10] = [
    "AttachInternals",
    "AttrDeserialize",
    "PropSerialize",
    "Element",
    "Event",
    "Listen",
    "Method",
    "Prop",
    "State",
    "Watch",
];

const STATIC_GETTERS_TO_REMOVE: [&str; 18] = [
    "attachInternalsMemberName",
    "deserializers",
    "elementRef",
    "encapsulation",
    "events",
    "is",
    "listeners",
    "methods",
    "originalStyleUrls",
    "properties",
    "serializers",
    "states",
    "style",
    "styleMode",
    "styleUrl",
    "styleUrls",
    "styles",
    "watchers",
];

const LIFECYCLE_METHODS: [&str; 9] = [
    "componentWillLoad",
    "componentDidLoad",
    "componentShouldUpdate",
    "componentWillUpdate",
    "componentDidUpdate",
    "componentWillRender",
    "componentDidRender",
    "connectedCallback",
    "disconnectedCallback",
];

/// Generate the customelement module for an already analysed program. `components` are the
/// valid components `analyze_program` found, in source order.
pub fn generate(
    program: &Program,
    source: &str,
    components: &[ComponentMeta],
    opts: &CodegenOptions2,
) -> Result<Generated, String> {
    generate_with_resolver(program, source, components, opts, None)
}

pub(crate) fn generate_with_resolver(
    program: &Program,
    source: &str,
    components: &[ComponentMeta],
    opts: &CodegenOptions2,
    existing_resolver: Option<&Resolver>,
) -> Result<Generated, String> {
    if opts.component_export == ComponentExport::Stencilrs {
        return crate::fine::generate(program, source, components, opts);
    }
    if opts.component_metadata == ComponentMetadata::None {
        return generate_pass(
            program,
            source,
            components,
            opts,
            None,
            existing_resolver,
            false,
            false,
        );
    }
    if opts.component_metadata == ComponentMetadata::Result {
        // The code is the plain pass; the facts about its `h()` calls are read directly off the
        // transformed AST before printing, and the getters made from them.
        let mut generated = generate_pass(
            program,
            source,
            components,
            opts,
            None,
            existing_resolver,
            true,
            false,
        )?;
        let vdom_map = std::mem::take(&mut generated.vdom);
        for (name, has_modern_property_decls, has_heritage) in
            std::mem::take(&mut generated.meta_inputs)
        {
            let Some(cmp) = components.iter().find(|c| c.component_class_name == name) else {
                continue;
            };
            let vdom = vdom_map.get(&name).cloned().unwrap_or_default();
            generated.meta.push(compiler_meta::getter(&MetaInput {
                cmp,
                vdom: &vdom,
                file: &opts.file,
                has_modern_property_decls,
                has_heritage,
            }));
        }
        return Ok(generated);
    }
    // The metadata holds facts about the vdom calls, which Stencil reads off the `h()` calls its
    // JSX transform wrote. So: transform once (skipping JS printing), read those calls directly
    // from the transformed AST, then generate again with the metadata in the class.
    let first = generate_pass(
        program,
        source,
        components,
        &CodegenOptions2 {
            source_map: false,
            ..opts.clone()
        },
        None,
        existing_resolver,
        true,
        true,
    )?;
    generate_pass(
        program,
        source,
        components,
        opts,
        Some(&first.vdom),
        existing_resolver,
        false,
        false,
    )
}

/// One run of the generator; `vdom` is the facts for `COMPILER_META` when it is added.
#[allow(clippy::too_many_arguments)]
fn generate_pass(
    program: &Program,
    source: &str,
    components: &[ComponentMeta],
    opts: &CodegenOptions2,
    vdom: Option<&FxHashMap<String, VdomMeta>>,
    existing_resolver: Option<&Resolver>,
    scan_vdom: bool,
    skip_codegen: bool,
) -> Result<Generated, String> {
    let mut ed = Edits::new(source);
    let ssr = opts.component_export == ComponentExport::Ssr;
    // Both take over a host (`registerInstance`) instead of being the element.
    let lazy = ssr || opts.component_export == ComponentExport::Lazy;
    let customelement = opts.component_export == ComponentExport::CustomElement;
    let text = |s: Span| s.source_text(source);
    let aliases = import_aliases(program);
    let remove_decorators: Vec<String> = MEMBER_DECORATORS_TO_REMOVE
        .iter()
        .map(|d| aliases.get(d).cloned().unwrap_or_else(|| (*d).to_owned()))
        .collect();
    let component_decorator = aliases
        .get("Component")
        .cloned()
        .unwrap_or_else(|| "Component".into());
    let is_custom = |d: &Decorator| is_custom_decorator(d, &remove_decorators, &component_decorator);
    let mut uses_decorate = false;
    let mut meta_inputs: Vec<(String, bool, bool)> = Vec::new();

    // `updateStencilCoreImports`
    let mut last_import_end = None;
    for stmt in &program.body {
        let Statement::ImportDeclaration(imp) = stmt else {
            continue;
        };
        last_import_end = Some(imp.span.end);
        let src = imp.source.value.as_str();
        if src == "@stencil/core/jsx-runtime" || src == "@stencil/core/jsx-dev-runtime" {
            ed.replace(
                imp.source.span.start,
                imp.source.span.end,
                json(&opts.core_import_path),
            );
        } else if src == "@stencil/core" {
            let keep: Vec<&str> = imp
                .specifiers
                .iter()
                .flatten()
                .filter_map(|s| match s {
                    ImportDeclarationSpecifier::ImportSpecifier(s) => Some(text(s.span)),
                    _ => None,
                })
                .filter(|t| KEEP_IMPORTS.contains(t))
                .collect();
            let has_named = imp
                .specifiers
                .iter()
                .flatten()
                .any(|s| matches!(s, ImportDeclarationSpecifier::ImportSpecifier(_)));
            if has_named && !keep.is_empty() {
                ed.replace(
                    imp.span.start,
                    imp.span.end,
                    format!(
                        "import {{ {} }} from {};",
                        keep.join(", "),
                        json(&opts.core_import_path)
                    ),
                );
            } else {
                ed.remove(imp.span.start, imp.span.end);
            }
        }
    }

    // Enums, emitted the way TypeScript does.
    let has_enum = program.body.iter().any(|stmt| match stmt {
        Statement::TSEnumDeclaration(e) => !e.declare && !e.r#const,
        Statement::ExportDeclaration(x) => {
            matches!(&x.declaration, Declaration::TSEnumDeclaration(e) if !e.declare && !e.r#const)
        }
        _ => false,
    });
    if has_enum {
        let locals = Locals::collect(program);
        for stmt in &program.body {
            match stmt {
                Statement::TSEnumDeclaration(e) => {
                    if let Some(lowered) = lower_enum(e, false, &locals) {
                        ed.replace(e.span.start, e.span.end, lowered);
                    }
                }
                Statement::ExportDeclaration(x) => {
                    if let Declaration::TSEnumDeclaration(e) = &x.declaration {
                        if let Some(lowered) = lower_enum(e, true, &locals) {
                            ed.replace(x.span.start, x.span.end, lowered);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    let mut runtime_apis: Vec<&'static str> = Vec::new();
    let mut target_apis: Vec<&'static str> = Vec::new();
    let add = |list: &mut Vec<&'static str>, api: &'static str| {
        if !list.contains(&api) {
            list.push(api);
        }
    };
    let mut style_imports = Vec::new();
    // What follows the module's statements: `defineCustomElement` / `proxyCustomElement` calls,
    // or the lazy classes' `X.style = ...` assignments.
    let mut define_calls = Vec::new();

    // Every other class: base classes and mixins.
    let meta_decorators: Vec<String> = META_DECORATORS
        .iter()
        .map(|d| aliases.get(d).cloned().unwrap_or_else(|| (*d).to_owned()))
        .collect();
    let lazy_resolver: OnceCell<Resolver> = OnceCell::new();
    let members_of = |class: &Class| {
        let r = if !opts.resolve_imports {
            None
        } else if let Some(r) = existing_resolver.filter(|r| r.has_defs()) {
            Some(r)
        } else {
            Some(lazy_resolver.get_or_init(|| Resolver::new(&opts.file, true)))
        };
        foreign_class_members(class, program, source, &opts.file, r, true)
    };
    let mut bases = BaseClasses {
        ed: &mut ed,
        component: &component_decorator,
        remove: &remove_decorators,
        meta: &meta_decorators,
        as_base: opts.transform_as_base_class && !lazy,
        lazy,
        watch: aliases
            .get("Watch")
            .cloned()
            .unwrap_or_else(|| "Watch".into()),
        element: aliases
            .get("Element")
            .cloned()
            .unwrap_or_else(|| "Element".into()),
        members_of: &members_of,
        complex_types: opts.complex_types,
        html_element: false,
        unported: None,
    };
    bases.visit_program(program);
    if let Some(message) = bases.unported {
        return Err(message);
    }
    if bases.html_element {
        add(&mut target_apis, "HTMLElement");
    }

    for stmt in &program.body {
        let (class, stmt_span) = match stmt {
            Statement::ClassDeclaration(c) => (&**c, c.span),
            Statement::ExportDeclaration(e) => match &e.declaration {
                Declaration::ClassDeclaration(c) => (&**c, e.span),
                _ => continue,
            },
            _ => continue,
        };
        let Some(name) = class.id.as_ref().map(|id| id.name.as_str()) else {
            continue;
        };
        if !has_decorator(&class.decorators, &component_decorator) {
            continue;
        }
        let Some(cmp) = components.iter().find(|c| c.component_class_name == name) else {
            continue;
        };

        let info = ClassInfo::collect(class, cmp);
        // Lazy classes aren't elements, so nothing is plain (`isPlain` only drives native output).
        let plain = !lazy && info.is_plain(cmp);

        // Class → `const X = class extends HTMLElement { ... };`; `ssr` keeps the class as it is.
        let header_start = class
            .decorators
            .iter()
            .map(|d| d.span.start)
            .min()
            .unwrap_or(stmt_span.start)
            .min(stmt_span.start);
        let extends = match &class.heritage {
            Some(h) => {
                let end = h
                    .type_arguments
                    .as_ref()
                    .map_or(h.expression.span().end, |t| t.span.end);
                format!(
                    " extends {}",
                    &source[h.expression.span().start as usize..end as usize]
                )
            }
            None if lazy => String::new(),
            None => {
                add(&mut target_apis, "HTMLElement");
                " extends HTMLElement".to_owned()
            }
        };
        // `createConstClass` keeps the `export` unless the output is `customelement`.
        let export = if !customelement && matches!(stmt, Statement::ExportDeclaration(_)) {
            "export "
        } else {
            ""
        };
        if ssr {
            for d in &class.decorators {
                ed.remove(d.span.start, d.span.end);
            }
        } else {
            ed.replace(
                header_start,
                class.body.span.start,
                format!(
                    "{export}{} {name} = class{extends} ",
                    // A class decorator may replace the class.
                    if class.decorators.iter().any(|d| is_custom(d)) { "let" } else { "const" }
                ),
            );
            ed.insert(class.body.span.end, ";");
        }

        let mut element_replaced = false;
        // `useDefineForClassFields: false`: instance field initializers, to run in the constructor.
        let mut field_assignments: Vec<String> = Vec::new();
        let mut ctor: Option<&MethodDefinition> = None;
        let mut connected: Option<&MethodDefinition> = None;
        for el in &class.body.body {
            let (decorators, is_static, key_name, span) = match el {
                ClassElement::PropertyDefinition(p) => {
                    (&p.decorators, p.r#static, property_key_name(&p.key), p.span)
                }
                ClassElement::MethodDefinition(m) => {
                    (&m.decorators, m.r#static, property_key_name(&m.key), m.span)
                }
                ClassElement::AccessorProperty(a) => {
                    (&a.decorators, a.r#static, property_key_name(&a.key), a.span)
                }
                _ => continue,
            };
            // A decorator of its own on an instance field: the field becomes a constructor
            // assignment whatever `useDefineForClassFields` says (a class field would shadow an
            // accessor the decorator defines on the prototype), and the decorator is called after
            // the class (below).
            if let ClassElement::PropertyDefinition(p) = el {
                let any_custom = decorators.iter().any(|d| is_custom(d));
                if any_custom && !p.r#static && !p.declare {
                    let all_custom = decorators.iter().all(|d| is_custom(d));
                    if all_custom {
                        if let Some(target) = decorated_key(&p.key, p.computed, source) {
                            ed.remove(p.span.start, p.span.end);
                            if let Some(value) = &p.value {
                                field_assignments
                                    .push(format!("this[{target}] = {};", text(value.span())));
                            }
                            continue;
                        }
                    }
                    for d in decorators.iter().filter(|d| is_custom(d)) {
                        ed.remove(d.span.start, d.span.end);
                    }
                }
            }
            for d in decorators.iter().filter(|d| {
                decorator_name(d).is_some_and(|n| remove_decorators.iter().any(|r| r == n))
            }) {
                ed.remove(d.span.start, d.span.end);
            }
            if is_static
                && key_name
                    .as_deref()
                    .is_some_and(|n| STATIC_GETTERS_TO_REMOVE.contains(&n))
            {
                ed.remove(span.start, span.end);
                continue;
            }
            match el {
                ClassElement::PropertyDefinition(p)
                    if !opts.use_define_for_class_fields
                        && !p.r#static
                        && !p.declare
                        && !p.computed
                        && !(key_name.is_some() && key_name == cmp.element_ref) =>
                {
                    if let (Some(name), Some(value)) = (&key_name, &p.value) {
                        let (start, end) = (value.span().start as usize, value.span().end);
                        if let Some(eq) = source[..start].rfind('=') {
                            ed.remove(eq as u32, end);
                            let target = if name
                                .chars()
                                .all(|c| c.is_alphanumeric() || c == '_' || c == '$')
                                && !name.starts_with(|c: char| c.is_ascii_digit())
                            {
                                format!("this.{name}")
                            } else {
                                format!("this[{}]", json(name))
                            };
                            field_assignments.push(format!("{target} = {};", text(value.span())));
                        }
                    }
                }
                ClassElement::PropertyDefinition(p)
                    if !p.r#static && key_name.is_some() && key_name == cmp.element_ref =>
                {
                    ed.replace(
                        p.span.start,
                        p.span.end,
                        element_getter(key_name.as_deref().unwrap_or_default(), lazy),
                    );
                    element_replaced = true;
                }
                ClassElement::MethodDefinition(m)
                    if m.kind == MethodDefinitionKind::Constructor && m.value.body.is_some() =>
                {
                    ctor = Some(m)
                }
                ClassElement::MethodDefinition(m)
                    if m.kind == MethodDefinitionKind::Method
                        && key_name.as_deref() == Some("connectedCallback") =>
                {
                    connected = Some(m)
                }
                _ => {}
            }
        }

        // Decorators that are not Stencil's own, after the class and before anything registers
        // it: members first, then the class's (`docs/decorators.md`).
        let mut custom_calls = custom_member_calls(class, source, &mut ed, name, &is_custom);
        let class_call = custom_class_call(class, source, name, &is_custom);
        custom_calls.extend(class_call.clone());
        if !custom_calls.is_empty() {
            uses_decorate = true;
            ed.insert(stmt_span.end, format!("\n{}", custom_calls.join("\n")));
        }

        // `updateLazyComponentConstructor`
        if lazy {
            add(
                &mut runtime_apis,
                "registerInstance as __stencil_registerInstance",
            );
            // `registerInstanceStatement`: only the most-derived class registers, so a base component's
            // `super()` doesn't wire up props before the derived class applies its defaults.
            let mut stmts = vec![format!(
                "if (new.target === {name}) __stencil_registerInstance(this, hostRef);"
            )];
            for ev in &cmp.events {
                add(&mut runtime_apis, "createEvent as __stencil_createEvent");
                stmts.push(event_creation(ev));
            }
            // `createLazyAttachInternalsBinding`
            if let Some(member) = &cmp.attach_internals_member_name {
                stmts.push(format!(
                    "if (hostRef.$hostElement$[\"s-ei\"]) {{ this.{member} = hostRef.$hostElement$[\"s-ei\"]; }} \
                     else {{ this.{member} = hostRef.$hostElement$.attachInternals(); hostRef.$hostElement$[\"s-ei\"] = this.{member}; }}"
                ));
                for state in cmp
                    .attach_internals_custom_states
                    .iter()
                    .filter(|s| s.initial_value)
                {
                    stmts.push(format!("this.{member}.states.add({});", json(&state.name)));
                }
            }
            stmts.append(&mut field_assignments.clone());
            // `updateConstructor`: the `hostRef` parameter first, `super()` only where the class extends.
            match ctor {
                Some(c) => {
                    let params = &c.value.params;
                    let open = params.span.start
                        + if source.as_bytes()[params.span.start as usize] == b'(' {
                            1
                        } else {
                            0
                        };
                    let empty = params.items.is_empty() && params.rest.is_none();
                    ed.insert(open, if empty { "hostRef" } else { "hostRef, " });
                    let body = c.value.body.as_ref().expect("constructor body");
                    let first = match body.statements.iter().find(|s| is_super_call(s)) {
                        Some(s) => {
                            ed.remove(s.span().start, s.span().end);
                            text(s.span()).to_owned()
                        }
                        // `convertDecoratorsToStatic` already added `super(...arguments)`.
                        None if class.heritage.is_some() => FORWARD_SUPER.to_owned(),
                        None => String::new(),
                    };
                    ed.insert(
                        body.span.start + 1,
                        format!(" {first} {} ", stmts.join(" ")),
                    );
                }
                None => {
                    let super_call = if class.heritage.is_some() {
                        FORWARD_SUPER
                    } else {
                        ""
                    };
                    ed.insert(
                        class.body.span.start + 1,
                        format!(
                            " constructor(hostRef) {{ {super_call} {} }} ",
                            stmts.join(" ")
                        ),
                    );
                }
            }
        }

        // `updateNativeConstructor`
        if !lazy && !plain {
            let mut stmts =
                vec!["if (registerHost !== false) { this.__registerHost(); }".to_owned()];
            if cmp.encapsulation == Encapsulation::Shadow {
                stmts.push("this.__attachShadow();".into());
            }
            for ev in &cmp.events {
                add(&mut runtime_apis, "createEvent as __stencil_createEvent");
                stmts.push(event_creation(ev));
            }
            // `createNativeAttachInternalsBinding`
            if let Some(member) = &cmp.attach_internals_member_name {
                stmts.push(format!("this.{member} = this.attachInternals();"));
                for state in cmp
                    .attach_internals_custom_states
                    .iter()
                    .filter(|s| s.initial_value)
                {
                    stmts.push(format!("this.{member}.states.add({});", json(&state.name)));
                }
            }
            stmts.append(&mut field_assignments);
            // `super(false)` when an ancestor was found (`cmp.doesExtend`), not merely when the class has an `extends`.
            // Otherwise the `super(...arguments)` `convertDecoratorsToStatic` wrote for a class that
            // extends something stays, and a class extending nothing gets `extends HTMLElement`
            // and `super()`.
            let super_call = if cmp.does_extend {
                "super(false);"
            } else if class.heritage.is_some() {
                FORWARD_SUPER
            } else {
                "super();"
            };
            match ctor {
                Some(c) => {
                    let params = &c.value.params;
                    let open = params.span.start
                        + if source.as_bytes()[params.span.start as usize] == b'(' {
                            1
                        } else {
                            0
                        };
                    let empty = params.items.is_empty() && params.rest.is_none();
                    ed.insert(
                        open,
                        if empty {
                            "registerHost"
                        } else {
                            "registerHost, "
                        },
                    );
                    let body = c.value.body.as_ref().expect("constructor body");
                    let found = body.statements.iter().find(|s| is_super_call(s));
                    let first = match found {
                        Some(s) => {
                            ed.remove(s.span().start, s.span().end);
                            if cmp.does_extend {
                                super_call.to_owned()
                            } else {
                                text(s.span()).to_owned()
                            }
                        }
                        None => super_call.to_owned(),
                    };
                    ed.insert(
                        body.span.start + 1,
                        format!(" {first} {} ", stmts.join(" ")),
                    );
                }
                None => ed.insert(
                    class.body.span.start + 1,
                    format!(
                        " constructor(registerHost) {{ {super_call} {} }} ",
                        stmts.join(" ")
                    ),
                ),
            }
        }

        // Members appended at the end of the class, in Stencil's order.
        let mut tail: Vec<String> = Vec::new();
        tail.extend(surviving_static_getters(cmp));
        // `styleToStatic`: the global style getters survive; they sit ahead of the rest.
        if let Some(url) = cmp
            .options
            .get("globalStyleUrl")
            .and_then(Value::as_str)
            .filter(|u| !u.is_empty())
        {
            tail.push(format!(
                "static get originalGlobalStyleUrl() {{ return {}; }}",
                json(url)
            ));
        }
        if let Some(css) = cmp
            .options
            .get("globalStyle")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            tail.push(format!(
                "static get globalStyle() {{ return {}; }}",
                json(css)
            ));
        }
        // Left behind by `attachInternalsDecoratorsToStatic`, after the component's own getters.
        if !cmp.attach_internals_custom_states.is_empty() {
            tail.push(format!(
                "static get attachInternalsCustomStates() {{ return {}; }}",
                js_value(&custom_states_value(cmp))
            ));
        }
        if cmp.form_associated {
            tail.push("static get formAssociated() { return true; }".into());
        }
        // `addComponentMetaStatic` appends the metadata to the static getters of
        // `convertDecoratorsToStatic`; the lazy and native transforms then remove some of those
        // and write them again (below), after it.
        if opts.component_metadata == ComponentMetadata::Result {
            meta_inputs.push((name.to_owned(), info.has_modern_property_decls, info.has_heritage));
        }
        if let Some(vdom) = vdom.and_then(|v| v.get(name)) {
            let input = MetaInput {
                cmp,
                vdom,
                file: &opts.file,
                has_modern_property_decls: info.has_modern_property_decls,
                has_heritage: info.has_heritage,
            };
            tail.push(compiler_meta::getter(&input));
        }
        if plain && info.has_render_fn {
            match connected {
                Some(m) => {
                    if let Some(body) = &m.value.body {
                        ed.insert(body.span.start + 1, " this.textContent = this.render(); ");
                    }
                }
                None => {
                    tail.push("connectedCallback() { this.textContent = this.render(); }".into())
                }
            }
        }
        if lazy && cmp.element_ref.is_some() {
            add(&mut runtime_apis, "getElement as __stencil_getElement");
        }
        if let (Some(el), false) = (&cmp.element_ref, element_replaced) {
            tail.push(element_getter(el, lazy));
        }
        if !cmp.watchers.is_empty() {
            tail.push(format!(
                "static get watchers() {{ return {}; }}",
                js_value(&handlers_value(&cmp.watchers))
            ));
        }
        if !cmp.serializers.is_empty() {
            tail.push(format!(
                "static get serializers() {{ return {}; }}",
                js_value(&handlers_value(&cmp.serializers))
            ));
        }
        if !cmp.deserializers.is_empty() {
            tail.push(format!(
                "static get deserializers() {{ return {}; }}",
                js_value(&handlers_value(&cmp.deserializers))
            ));
        }
        if plain {
            tail.push(format!(
                "static get is() {{ return {}; }}",
                json(&cmp.tag_name)
            ));
        }
        let styles = if opts.emit_styles {
            styles_of(cmp)
        } else {
            Vec::new()
        };
        if let Some(expr) = style_expression(cmp, &styles) {
            if lazy && !ssr {
                // `addStaticStylePropertyToClass`: an assignment after the class.
                define_calls.push(format!("{name}.style = {expr};"));
            } else {
                tail.push(format!("static get style() {{ return {expr}; }}"));
            }
        }
        if ssr {
            // `addHydrateRuntimeCmpMeta`
            tail.push(ssr_cmp_meta(cmp, &info, &styles));
        }
        for style in &styles {
            for (i, url) in style.urls.iter().enumerate() {
                let path = style_import_path(&opts.file, url, cmp, &style.mode);
                style_imports.push(format!(
                    "import {}{i} from {};",
                    style.identifier,
                    json(&path)
                ));
            }
        }
        if !tail.is_empty() {
            ed.insert(class.body.span.end - 1, format!(" {} ", tail.join(" ")));
        }

        // `performAutomaticKeyInsertion`
        if let Some(render) = class.body.body.iter().find_map(|el| match el {
            ClassElement::MethodDefinition(m)
                if m.kind == MethodDefinitionKind::Method
                    && property_key_name(&m.key).as_deref() == Some("render") =>
            {
                Some(m)
            }
            _ => None,
        }) {
            let mut count = ReturnCounter(0);
            count.visit_function(&render.value, oxc::syntax::scope::ScopeFlags::Function);
            if count.0 == 1 {
                let mut keys = KeyInserter {
                    counter: 0,
                    edits: &mut ed,
                };
                if let Some(body) = &render.value.body {
                    keys.visit_function_body(body);
                }
            }
        }

        // `defineCustomElement`, `addModuleMetadataProxies`; lazy classes are registered by the loader.
        match opts.component_export {
            ComponentExport::Lazy | ComponentExport::Ssr | ComponentExport::Stencilrs => {}
            ComponentExport::Module => {
                add(
                    &mut runtime_apis,
                    "proxyCustomElement as __stencil_proxyCustomElement",
                );
                define_calls.push(format!(
                    "__stencil_proxyCustomElement({name}, {});",
                    runtime_meta(cmp, &info, &styles)
                ));
            }
            ComponentExport::CustomElement if plain => {
                // `addDefineCustomElement` adds the import for plain components too.
                add(&mut runtime_apis, "transformTag as __stencil_transformTag");
                define_calls.push(format!(
                    "customElements.define(__stencil_transformTag({}), {name});",
                    json(&cmp.tag_name)
                ));
            }
            ComponentExport::CustomElement => {
                add(&mut runtime_apis, "transformTag as __stencil_transformTag");
                add(
                    &mut runtime_apis,
                    "defineCustomElement as __stencil_defineCustomElement",
                );
                define_calls.push(format!(
                    "__stencil_defineCustomElement({name}, {});",
                    runtime_meta(cmp, &info, &styles)
                ));
            }
        }
    }

    if !style_imports.is_empty() {
        ed.insert(
            last_import_end.unwrap_or(0),
            format!("\n{}\n", style_imports.join("\n")),
        );
    }
    if uses_decorate {
        define_calls.insert(0, DECORATE_HELPER.to_owned());
    }
    if !define_calls.is_empty() {
        ed.insert(
            source.len() as u32,
            format!("\n{}\n", define_calls.join("\n")),
        );
    }

    let (edited, offsets) = ed.apply_mapped();
    let scan_names: Vec<&str> = if scan_vdom {
        components
            .iter()
            .map(|c| c.component_class_name.as_str())
            .collect()
    } else {
        Vec::new()
    };
    let (js, printed_map, anchors, scanned_vdom) =
        strip_types_and_jsx(&edited, opts, &scan_names, skip_codegen)?;
    if skip_codegen {
        return Ok(Generated {
            code: String::new(),
            map: None,
            meta: Vec::new(),
            meta_inputs,
            vdom: scanned_vdom,
        });
    }

    let apis: Vec<&str> = runtime_apis
        .iter()
        .chain(target_apis.iter())
        .copied()
        .collect();
    let (code, prefix_lines) = if apis.is_empty() {
        (js, 0)
    } else {
        (
            format!(
                "import {{ {} }} from {};\n{js}",
                apis.join(", "),
                json(&opts.core_import_path)
            ),
            1,
        )
    };
    let map = printed_map.map(|printed| {
        crate::sourcemap::compose(
            &printed,
            &edited,
            &offsets,
            &anchors,
            source,
            &opts.file,
            prefix_lines,
        )
    });
    Ok(Generated {
        code,
        map,
        meta: Vec::new(),
        meta_inputs,
        vdom: scanned_vdom,
    })
}

pub(crate) fn has_decorator(decorators: &[Decorator], name: &str) -> bool {
    decorators.iter().any(|d| decorator_name(d) == Some(name))
}

/// `__decorate` as TypeScript's `experimentalDecorators` emit has it (decorators run last to
/// first; a returned value replaces the descriptor, or the class), emitted once per module that
/// has a decorator of its own, so output without one is unchanged.
pub(crate) const DECORATE_HELPER: &str = "function __rs_decorate(decorators, target, key, desc) { var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d; for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r; return c > 3 && r && Object.defineProperty(target, key, r), r; }";

/// A decorator that is not Stencil's own (`MEMBER_DECORATORS_TO_REMOVE`, `Component`): it stays
/// in the output, applied as TypeScript's legacy decorators are. `stencil` holds the local names.
pub(crate) fn is_custom_decorator(d: &Decorator, stencil: &[String], component: &str) -> bool {
    decorator_name(d).is_none_or(|n| n != component && !stencil.iter().any(|s| s == n))
}

/// The expression naming a member in a decorator call: its name as a string, or a computed key as written.
pub(crate) fn decorated_key(
    key: &oxc::ast::ast::PropertyKey,
    computed: bool,
    source: &str,
) -> Option<String> {
    if computed {
        return Some(key.span().source_text(source).to_owned());
    }
    property_key_name(key).map(|n| json(&n))
}

/// `__rs_decorate([A(), B()], Cls.prototype, "x", void 0);` for each member with decorators of
/// its own, in member order (`null` instead of `void 0` for methods and accessors, which makes
/// the helper start from the property descriptor). Static members take the constructor. The
/// decorators of methods, accessors and static fields are removed from the source; an instance
/// field is the caller's, which turns it into a constructor assignment.
pub(crate) fn custom_member_calls(
    class: &Class,
    source: &str,
    ed: &mut Edits,
    cls: &str,
    is_custom: &dyn Fn(&Decorator) -> bool,
) -> Vec<String> {
    let mut calls = Vec::new();
    let mut seen: Vec<(String, bool)> = Vec::new();
    for el in &class.body.body {
        let (decorators, is_static, key, computed, method, declare) = match el {
            ClassElement::PropertyDefinition(p) => {
                (&p.decorators, p.r#static, &p.key, p.computed, false, p.declare)
            }
            ClassElement::MethodDefinition(m) if m.kind != MethodDefinitionKind::Constructor => {
                (&m.decorators, m.r#static, &m.key, m.computed, true, false)
            }
            _ => continue,
        };
        if declare || !decorators.iter().any(|d| is_custom(d)) {
            continue;
        }
        let Some(key_text) = decorated_key(key, computed, source) else {
            continue;
        };
        if method || is_static {
            for d in decorators.iter().filter(|d| is_custom(d)) {
                ed.remove(d.span.start, d.span.end);
            }
        }
        // A getter and its setter are one property: its decorators, from either, apply once.
        if seen.contains(&(key_text.clone(), is_static)) {
            continue;
        }
        seen.push((key_text.clone(), is_static));
        let mut exprs: Vec<&str> = Vec::new();
        for other in &class.body.body {
            let (decs, st, k, c) = match other {
                ClassElement::PropertyDefinition(p) if !method => {
                    (&p.decorators, p.r#static, &p.key, p.computed)
                }
                ClassElement::MethodDefinition(m)
                    if method && m.kind != MethodDefinitionKind::Constructor =>
                {
                    if m.r#static != is_static
                        || decorated_key(&m.key, m.computed, source).as_deref() != Some(&key_text)
                    {
                        continue;
                    }
                    (&m.decorators, m.r#static, &m.key, m.computed)
                }
                _ => continue,
            };
            if st != is_static || decorated_key(k, c, source).as_deref() != Some(&key_text) {
                continue;
            }
            exprs.extend(
                decs.iter()
                    .filter(|d| is_custom(d))
                    .map(|d| d.expression.span().source_text(source)),
            );
            if !method {
                break;
            }
        }
        let target = if is_static {
            cls.to_owned()
        } else {
            format!("{cls}.prototype")
        };
        calls.push(format!(
            "__rs_decorate([{}], {target}, {key_text}, {});",
            exprs.join(", "),
            if method { "null" } else { "void 0" }
        ));
    }
    calls
}

/// `Cls = __rs_decorate([A(), B()], Cls);` for the class decorators that are not `@Component`.
pub(crate) fn custom_class_call(
    class: &Class,
    source: &str,
    cls: &str,
    is_custom: &dyn Fn(&Decorator) -> bool,
) -> Option<String> {
    let exprs: Vec<&str> = class
        .decorators
        .iter()
        .filter(|d| is_custom(d))
        .map(|d| d.expression.span().source_text(source))
        .collect();
    (!exprs.is_empty()).then(|| format!("{cls} = __rs_decorate([{}], {cls});", exprs.join(", ")))
}

pub(crate) fn decorator_name<'a>(d: &'a Decorator) -> Option<&'a str> {
    match &d.expression {
        Expression::CallExpression(call) => match &call.callee {
            Expression::Identifier(id) => Some(id.name.as_str()),
            _ => None,
        },
        _ => None,
    }
}

/// The member decorators that leave static meta getters behind, which is how Stencil tells a
/// base class (`isStencilBaseClass`).
const META_DECORATORS: [&str; 6] = ["Prop", "State", "Event", "Listen", "Watch", "Method"];

/// Classes that are not components, at any depth. Their Stencil member decorators go. A class
/// declaration is a base class when the file is compiled as one (`transformAsBaseClass`) or it
/// has meta decorators: it then extends `HTMLElement` unless it already extends something
/// (`updateNativeBaseClass`). A base class, or any class with a decorated member,
/// that extends something gets a constructor calling `super()` (`updateConstructor`, from
/// `convertDecoratorsToStatic` and `updateNativeBaseClass`). Class expressions (mixin factories'
/// `(Base) => class extends Base {}`) only lose their decorators.
struct BaseClasses<'e, 's, 'n> {
    ed: &'e mut Edits<'s>,
    component: &'n str,
    remove: &'n [String],
    meta: &'n [String],
    as_base: bool,
    /// Lazy output (`lazyComponentTransform`) leaves other classes alone, except that the
    /// decorated ones keep the static getters `convertDecoratorsToStatic` wrote (`members_of`).
    lazy: bool,
    watch: String,
    /// The local name of `Element`.
    element: String,
    members_of: &'n dyn Fn(&Class) -> Members,
    complex_types: bool,
    html_element: bool,
    /// The first reason a decorated class's getters cannot be written (a `stencilrs:` error).
    unported: Option<String>,
}

impl<'a> Visit<'a> for BaseClasses<'_, '_, '_> {
    fn visit_class(&mut self, class: &Class<'a>) {
        if has_decorator(&class.decorators, self.component) {
            return; // components are compiled on their own
        }
        let mut decorated = false;
        let mut meta = false;
        let mut has_stencil_decorator = false;
        let mut ctor = None;
        for el in &class.body.body {
            let decorators = match el {
                // A base class's `@Element()` field would be an own property of every instance,
                // shadowing the getter the extending component defines for it: it goes
                // (`convertDecoratorsToStatic`'s `removeFields`).
                ClassElement::PropertyDefinition(p)
                    if !p.r#static
                        && p.decorators.iter().any(|d| decorator_name(d) == Some(self.element.as_str())) =>
                {
                    decorated = true;
                    has_stencil_decorator = true;
                    self.ed.remove(p.span.start, p.span.end);
                    continue;
                }
                ClassElement::PropertyDefinition(p) => &p.decorators,
                ClassElement::MethodDefinition(m) => {
                    if m.kind == MethodDefinitionKind::Constructor && m.value.body.is_some() {
                        ctor = Some(m);
                    }
                    &m.decorators
                }
                ClassElement::AccessorProperty(a) => &a.decorators,
                _ => continue,
            };
            decorated |= !decorators.is_empty();
            for d in decorators {
                let Some(name) = decorator_name(d) else {
                    continue;
                };
                meta |= self.meta.iter().any(|m| m == name);
                if self.remove.iter().any(|r| r == name) {
                    has_stencil_decorator = true;
                    self.ed.remove(d.span.start, d.span.end);
                }
            }
        }
        if self.lazy {
            // Lazy output leaves every other class alone, except that a decorated class
            // declaration gets a `super()` constructor and keeps the static getters that
            // `convertDecoratorsToStatic` wrote (class expressions only lose their decorators).
            if class.is_declaration() && decorated {
                if class.heritage.is_some() {
                    self.ensure_super(class, ctor.map(|m| &**m), FORWARD_SUPER);
                }
                if has_stencil_decorator {
                    self.keep_getters(class);
                }
            }
        } else if class.is_declaration() {
            let base = self.as_base || meta;
            let source_extends = class.heritage.is_some();
            let mut extends = source_extends;
            // `implements` doesn't count: TypeScript has erased it by the time Stencil looks.
            if base && !extends {
                // After the name and type parameters: `extends` has to come before `implements`.
                match class
                    .type_parameters
                    .as_ref()
                    .map(|t| t.span.end)
                    .or(class.id.as_ref().map(|id| id.span.end))
                {
                    Some(at) => self.ed.insert(at, " extends HTMLElement"),
                    None => self
                        .ed
                        .insert(class.body.span.start, "extends HTMLElement "),
                }
                self.html_element = true;
                extends = true;
            }
            // `convertDecoratorsToStatic` runs first and forwards the constructor's arguments
            // (`super(...arguments)`) for a decorated class that already extended something; the
            // native base-class pass after it writes a plain `super()`.
            if decorated && source_extends {
                self.ensure_super(class, ctor.map(|m| &**m), FORWARD_SUPER);
            } else if (decorated || base) && extends {
                self.ensure_super(class, ctor.map(|m| &**m), "super();");
            }
        }
        walk::walk_class(self, class);
    }
}

/// `createConstructorBodyWithSuper("forward")`.
const FORWARD_SUPER: &str = "super(...arguments);";

impl BaseClasses<'_, '_, '_> {
    /// `updateConstructor`: a constructor calling `call`, or `call` added to one without a `super()`.
    fn ensure_super(&mut self, class: &Class, ctor: Option<&MethodDefinition>, call: &str) {
        match ctor.and_then(|m| m.value.body.as_ref()) {
            None => self.ed.insert(
                class.body.span.start + 1,
                format!(" constructor() {{ {call} }} "),
            ),
            Some(body) if !body.statements.iter().any(is_super_call) => {
                self.ed.insert(body.span.start + 1, format!(" {call} "))
            }
            Some(_) => {}
        }
    }

    /// Append the static getters of a lazy class declaration with Stencil decorators.
    fn keep_getters(&mut self, class: &Class) {
        // What the member metadata does not carry: a computed `@Prop` / `@State` name
        // (`ogPropName`) and `@Watch` options (`handlerOptions`).
        let unsupported = class.body.body.iter().any(|el| {
            let (decorators, computed) = match el {
                ClassElement::PropertyDefinition(p) => (&p.decorators, p.computed),
                ClassElement::MethodDefinition(m) => (&m.decorators, m.computed),
                _ => return false,
            };
            decorators
                .iter()
                .any(|d| match (decorator_name(d), &d.expression) {
                    (Some(name), Expression::CallExpression(call)) => {
                        (name == self.watch && call.arguments.len() > 1)
                            || (computed && (name == "Prop" || name == "State"))
                    }
                    _ => false,
                })
        });
        let members = (self.members_of)(class);
        let message = if unsupported {
            Some("stencilrs: computed @Prop and @State names and @Watch options are not ported yet for decorated base classes in lazy and ssr output.".to_owned())
        } else if self.complex_types {
            members.unported.first().map(|d| d.message.clone())
        } else {
            None
        };
        if message.is_some() {
            self.unported = self.unported.take().or(message);
            return;
        }
        let getters = decorator_getters(&members);
        if !getters.is_empty() {
            // On its own line: the last member may lack a semicolon.
            self.ed.insert(
                class.body.span.end - 1,
                format!("\n{}\n", getters.join("\n")),
            );
        }
    }
}

pub(crate) fn is_super_call(s: &Statement) -> bool {
    matches!(s, Statement::ExpressionStatement(e) if matches!(&e.expression, Expression::CallExpression(c) if matches!(c.callee, Expression::Super(_))))
}

pub(crate) fn json(s: &str) -> String {
    serde_json::to_string(s).expect("string")
}

/// Facts about the component class that only code generation needs.
struct ClassInfo {
    methods: Vec<String>,
    has_render_fn: bool,
    has_vdom_render: bool,
    tag_names: Vec<String>,
    has_modern_property_decls: bool,
    /// The class has an `extends` clause, resolvable or not.
    has_heritage: bool,
}

impl ClassInfo {
    fn collect(class: &Class, cmp: &ComponentMeta) -> Self {
        let methods: Vec<String> = class
            .body
            .body
            .iter()
            .filter_map(|el| match el {
                ClassElement::MethodDefinition(m) if m.kind == MethodDefinitionKind::Method => {
                    property_key_name(&m.key)
                }
                _ => None,
            })
            .collect();
        let mut vdom = VdomScan::default();
        vdom.visit_class(class);
        let names: Vec<&str> = cmp
            .properties
            .iter()
            .filter(|p| !p.getter)
            .map(|p| p.name.as_str())
            .chain(cmp.states.iter().map(|s| s.name.as_str()))
            .collect();
        // `detectModernPropDeclarations`: a field named like a prop or state, or a computed
        // `@Prop`/`@State` field (its `ogPropName` is the field's own expression).
        let has_modern_property_decls = class.body.body.iter().any(|el| match el {
            ClassElement::PropertyDefinition(p) if p.computed => {
                has_decorator(&p.decorators, "Prop") || has_decorator(&p.decorators, "State")
            }
            ClassElement::PropertyDefinition(p) => {
                property_key_name(&p.key).is_some_and(|n| names.contains(&n.as_str()))
            }
            _ => false,
        }) || cmp.does_extend;
        let mut tag_names = Vec::new();
        for t in vdom.tags {
            if !tag_names.contains(&t) {
                tag_names.push(t);
            }
        }
        ClassInfo {
            has_render_fn: methods.iter().any(|m| m == "render"),
            methods,
            has_vdom_render: vdom.render,
            tag_names,
            has_modern_property_decls,
            has_heritage: class.heritage.is_some(),
        }
    }

    /// `setComponentBuildConditionals` → `isPlain`.
    fn is_plain(&self, cmp: &ComponentMeta) -> bool {
        let has_member =
            !cmp.properties.is_empty() || !cmp.states.is_empty() || !cmp.methods.is_empty();
        let has_lifecycle = self
            .methods
            .iter()
            .any(|m| LIFECYCLE_METHODS.contains(&m.as_str()));
        !has_member
            && !has_style(cmp)
            && !has_lifecycle
            && cmp.listeners.is_empty()
            && !self.has_vdom_render
            && !self.has_heritage
    }

    fn has_slot(&self) -> bool {
        self.tag_names.iter().any(|t| t == "slot")
    }
}

/// `parseCallExpression` / `gatherVdomMeta` over the class, seen through TypeScript's JSX
/// emit: every JSX element or fragment is an `h()` call.
#[derive(Default)]
struct VdomScan {
    render: bool,
    tags: Vec<String>,
}

impl<'a> Visit<'a> for VdomScan {
    fn visit_jsx_opening_element(&mut self, it: &JSXOpeningElement<'a>) {
        self.render = true;
        match &it.name {
            JSXElementName::Identifier(id) => self.tags.push(id.name.to_lowercase()),
            JSXElementName::NamespacedName(n) => self
                .tags
                .push(format!("{}:{}", n.namespace.name, n.name.name).to_lowercase()),
            _ => {}
        }
        walk::walk_jsx_opening_element(self, it);
    }

    fn visit_jsx_fragment(&mut self, it: &JSXFragment<'a>) {
        self.render = true;
        walk::walk_jsx_fragment(self, it);
    }

    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        if let Expression::Identifier(id) = &it.callee {
            if matches!(
                id.name.as_str(),
                "h" | "__stencil_h" | "createElement" | "jsx" | "jsxs" | "_jsx" | "_jsxs"
            ) && !it.arguments.is_empty()
            {
                if let Some(Expression::StringLiteral(s)) = it.arguments[0].as_expression() {
                    self.tags.push(s.value.to_lowercase());
                }
                if id.name != "createElement" {
                    self.render = true;
                }
            }
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_string_literal(&mut self, it: &StringLiteral<'a>) {
        if it.value.contains("</") {
            if it.value.contains("<slot") {
                self.tags.push("slot".into());
            }
            if it.value.contains("<svg") {
                self.tags.push("svg".into());
            }
        }
    }
}

/// TypeScript's `numReturnStatements` walker: returns nested inside a return don't count.
struct ReturnCounter(usize);

impl<'a> Visit<'a> for ReturnCounter {
    fn visit_return_statement(&mut self, _: &ReturnStatement<'a>) {
        self.0 += 1;
    }
}

/// Adds `key="<base36 counter>"` to JSX opening elements, skipping calls and conditionals and
/// never descending into an element's own attributes.
struct KeyInserter<'e, 's> {
    counter: u32,
    edits: &'e mut Edits<'s>,
}

impl<'a> Visit<'a> for KeyInserter<'_, '_> {
    fn visit_call_expression(&mut self, _: &CallExpression<'a>) {}
    fn visit_conditional_expression(&mut self, _: &ConditionalExpression<'a>) {}
    fn visit_jsx_opening_element(&mut self, it: &JSXOpeningElement<'a>) {
        let has_key = it.attributes.iter().any(|a| match a {
            JSXAttributeItem::Attribute(attr) => match &attr.name {
                JSXAttributeName::Identifier(id) => id.name == "key",
                JSXAttributeName::NamespacedName(_) => false,
            },
            JSXAttributeItem::SpreadAttribute(_) => false,
        });
        if has_key {
            return;
        }
        let at = it
            .type_arguments
            .as_ref()
            .map_or(it.name.span().end, |t| t.span.end);
        self.edits
            .insert(at, format!(" key=\"{}\"", to_base36(self.counter)));
        self.counter += 1;
    }
}

fn to_base36(mut n: u32) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).expect("ascii")
}

/// Static getters `convertDecoratorsToStatic` adds that `removeStaticMetaProperties` keeps.
fn surviving_static_getters(cmp: &ComponentMeta) -> Vec<String> {
    let o = &cmp.options;
    let enc = o.get("encapsulation");
    let enc_type = enc.and_then(|e| e.get("type")).and_then(Value::as_str);
    let mut out = Vec::new();
    let getter =
        |name: &str, v: &Value| format!("static get {name}() {{ return {}; }}", js_value(v));
    if enc_type == Some("shadow") {
        let e = enc.expect("encapsulation");
        if e.get("mode").and_then(Value::as_str) == Some("closed") {
            out.push(getter("shadowMode", &Value::String("closed".into())));
        }
        if e.get("delegatesFocus") == Some(&Value::Bool(true)) {
            out.push(getter("delegatesFocus", &Value::Bool(true)));
        }
        if e.get("slotAssignment").and_then(Value::as_str) == Some("manual") {
            out.push(getter("slotAssignment", &Value::String("manual".into())));
        }
        if e.get("clonable") == Some(&Value::Bool(true)) {
            out.push(getter("clonable", &Value::Bool(true)));
        }
        if e.get("serializable") == Some(&Value::Bool(true)) {
            out.push(getter("serializable", &Value::Bool(true)));
        }
        if let Some(target) = shadow_reference_target(cmp) {
            out.push(getter("referenceTarget", &Value::String(target)));
        }
    } else if matches!(enc_type, Some("scoped") | Some("none")) {
        if let Some(Value::Array(p)) = enc.and_then(|e| e.get("patches")) {
            if !p.is_empty() {
                out.push(getter("patches", &Value::Array(p.clone())));
            }
        }
    }
    if let Some(Value::Array(dirs)) = o.get("assetsDirs") {
        if !dirs.is_empty() {
            out.push(getter("assetsDirs", &Value::Array(dirs.clone())));
        }
    }
    out
}

/// Watchers, serializers or deserializers as `{ prop: [{ method: 0 }] }`.
fn handlers_value(handlers: &[WatcherMeta]) -> Value {
    let mut obj = serde_json::Map::new();
    for w in handlers {
        let list = obj
            .entry(w.prop_name.clone())
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Value::Array(items) = list {
            let mut handler = serde_json::Map::new();
            handler.insert(w.method_name.clone(), Value::from(0));
            items.push(Value::Object(handler));
        }
    }
    let mut entries: Vec<(String, Value)> = obj.into_iter().collect();
    order_like_object_keys(&mut entries, |(k, _)| k.as_str());
    Value::Object(entries.into_iter().collect())
}

/// `attachInternalsCustomStates`: `[{ name, initialValue, docs }]`.
fn custom_states_value(cmp: &ComponentMeta) -> Value {
    Value::Array(
        cmp.attach_internals_custom_states
            .iter()
            .map(|s| serde_json::json!({ "name": s.name, "initialValue": s.initial_value, "docs": s.docs }))
            .collect(),
    )
}

/// A component style mode: its import identifier and external URLs, or an inline string.
pub(crate) struct StyleMode {
    pub(crate) mode: String,
    pub(crate) identifier: String,
    pub(crate) urls: Vec<String>,
    pub(crate) inline: Option<String>,
}

const DEFAULT_STYLE_MODE: &str = "$";

pub(crate) fn styles_of(cmp: &ComponentMeta) -> Vec<StyleMode> {
    let base = dash_to_pascal_case(&cmp.tag_name);
    let mut modes: Vec<StyleMode> = style_url_modes(&cmp.options)
        .into_iter()
        .map(|(mode, urls)| {
            // `createStyleIdentifier`: the mode name is part of the identifier.
            let identifier = if mode == DEFAULT_STYLE_MODE {
                format!("{base}Style")
            } else {
                format!("{base}{}Style", dash_to_pascal_case(&mode))
            };
            StyleMode {
                mode,
                identifier,
                urls,
                inline: None,
            }
        })
        .collect();
    if modes.is_empty() {
        if let Some(Value::String(s)) = cmp.options.get("styles") {
            modes.push(StyleMode {
                mode: DEFAULT_STYLE_MODE.into(),
                identifier: format!("{base}Style"),
                urls: Vec::new(),
                inline: Some(s.clone()),
            });
        }
    }
    modes
}

fn has_style(cmp: &ComponentMeta) -> bool {
    !styles_of(cmp).is_empty()
}

/// The component's `style`: its imported stylesheets called and joined, or the inline CSS; per
/// mode, an object keyed by mode (`addMultipleModeStyleGetter`).
fn style_expression(cmp: &ComponentMeta, styles: &[StyleMode]) -> Option<String> {
    let expr_of = |style: &StyleMode| -> Option<String> {
        if !style.urls.is_empty() {
            Some(
                (0..style.urls.len())
                    .map(|i| format!("{}{i}()", style.identifier))
                    .collect::<Vec<_>>()
                    .join(" + "),
            )
        } else {
            let css = style.inline.as_deref()?;
            // `createStyleLiteral`: a scoped component's inline styles are scoped at compile time.
            let scoped;
            let css = if cmp.encapsulation == Encapsulation::Scoped {
                scoped = scope_css(css, &scope_id(&cmp.tag_name, Some(&style.mode)), false).ok()?;
                scoped.as_str()
            } else {
                css
            };
            Some(format!(
                "`{}`",
                css.replace('\\', "\\\\")
                    .replace('`', "\\`")
                    .replace("${", "\\${")
            ))
        }
    };
    match styles {
        [] => None,
        [style] if style.mode == DEFAULT_STYLE_MODE => expr_of(style),
        _ => {
            let props: Vec<String> = styles
                .iter()
                .map(|s| Some(format!("        {}: {}", s.mode, expr_of(s)?)))
                .collect::<Option<_>>()?;
            Some(format!("{{\n{}\n    }}", props.join(",\n")))
        }
    }
}

/// `@Element()`'s getter: the element itself natively, the host looked up through `getElement` lazily.
fn element_getter(name: &str, lazy: bool) -> String {
    if lazy {
        format!("get {name}() {{ return __stencil_getElement(this); }}")
    } else {
        format!("get {name}() {{ return this; }}")
    }
}

/// `addCreateEvents`: `this.<method> = createEvent(this, "<name>", <flags>);`
fn event_creation(ev: &crate::meta::EventMeta) -> String {
    let flags = (if ev.bubbles { 4 } else { 0 })
        | (if ev.composed { 2 } else { 0 })
        | (if ev.cancelable { 1 } else { 0 });
    format!(
        "this.{} = __stencil_createEvent(this, {}, {flags});",
        ev.method,
        json(&ev.name)
    )
}

/// `normalizePath(join(dirname(file), url))` then `serializeImportPath` with query params.
pub(crate) fn style_import_path(file: &str, url: &str, cmp: &ComponentMeta, mode: &str) -> String {
    let file = file.replace('\\', "/");
    let absolute = file.starts_with('/') || file.as_bytes().get(1) == Some(&b':');
    let mut p = if absolute {
        // `serializeImportPath`: an absolute style path is made relative to the importer.
        relative_url(url)
    } else {
        let dir = file.rsplit_once('/').map_or("", |(d, _)| d);
        normalize_path(&if dir.is_empty() {
            url.to_owned()
        } else {
            format!("{dir}/{url}")
        })
    };
    if !p.starts_with('.') {
        p = format!("./{p}");
    }
    let mut params = vec![format!("tag={}", url_encode(&cmp.tag_name))];
    if mode != DEFAULT_STYLE_MODE {
        params.push(format!("mode={}", url_encode(mode)));
    }
    match cmp.encapsulation {
        Encapsulation::Shadow => params.push("encapsulation=shadow".into()),
        Encapsulation::Scoped => params.push("encapsulation=scoped".into()),
        Encapsulation::None => {}
    }
    format!("{p}?{}", params.join("&"))
}

/// `url` resolved against a directory and made relative to it again: `./a/../b.css` → `b.css`.
fn relative_url(url: &str) -> String {
    let url = url.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in url.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

pub(crate) fn normalize_path(path: &str) -> String {
    let path = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let joined = parts.join("/");
    if parts.len() > 1 && !parts[0].starts_with('.') && !parts[0].starts_with('@') {
        format!("./{joined}")
    } else {
        joined
    }
}

fn url_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => {
                (b as char).to_string()
            }
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn dash_to_pascal_case(s: &str) -> String {
    s.to_lowercase()
        .split('-')
        .map(|seg| {
            let mut c = seg.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect()
}

/// `formatComponentRuntimeMeta(cmp, true)`, printed the way `convertValueToLiteral` does.
fn runtime_meta(cmp: &ComponentMeta, info: &ClassInfo, styles: &[StyleMode]) -> String {
    format!(
        "[{}]",
        runtime_meta_items(cmp, info, styles)
            .into_iter()
            .map(|i| i.unwrap_or_else(|| "undefined".into()))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

/// `addHydrateRuntimeCmpMeta`: the hydrate runtime reads the same compact metadata from a static
/// `cmpMeta` getter, with no bundle to load (`$lazyBundleId$` is `"-"`).
fn ssr_cmp_meta(cmp: &ComponentMeta, info: &ClassInfo, styles: &[StyleMode]) -> String {
    let items = runtime_meta_items(cmp, info, styles);
    let item = |i: usize| {
        items
            .get(i)
            .cloned()
            .flatten()
            .unwrap_or_else(|| "undefined".into())
    };
    let reflected: Vec<String> = cmp
        .properties
        .iter()
        .filter(|p| p.reflect)
        .map(|p| {
            format!(
                "[{}, {}]",
                json(&p.name),
                p.attribute
                    .as_deref()
                    .map_or_else(|| "undefined".to_owned(), json)
            )
        })
        .collect();
    // `if (compactMeta[7]) cmpMeta.$referenceTarget$ = compactMeta[7]`
    let reference_target = shadow_reference_target(cmp)
        .map(|t| format!(", \"$referenceTarget$\": {}", json(&t)))
        .unwrap_or_default();
    format!(
        "static get cmpMeta() {{ return {{ \"$flags$\": {}, \"$tagName$\": {}, \"$members$\": {}, \"$listeners$\": {}, \"$lazyBundleId$\": \"-\", \"$attrsToReflect$\": [{}]{reference_target} }}; }}",
        item(0),
        item(1),
        item(2),
        item(3),
        reflected.join(", ")
    )
}

/// `parseStaticShadowReferenceTarget`: a shadow component's `referenceTarget`, trimmed, when set.
pub(crate) fn shadow_reference_target(cmp: &ComponentMeta) -> Option<String> {
    if cmp.encapsulation != Encapsulation::Shadow {
        return None;
    }
    cmp.options
        .pointer("/encapsulation/referenceTarget")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
}

/// The array `formatComponentRuntimeMeta` returns, one printed item per slot (`None` where it
/// holds `undefined`), trailing gaps trimmed.
fn runtime_meta_items(
    cmp: &ComponentMeta,
    info: &ClassInfo,
    styles: &[StyleMode],
) -> Vec<Option<String>> {
    let o = &cmp.options;
    let enc = o.get("encapsulation");
    let mut flags = 0u32;
    match cmp.encapsulation {
        Encapsulation::Shadow => {
            flags |= 1;
            let e = enc.expect("encapsulation");
            if e.get("delegatesFocus") == Some(&Value::Bool(true)) {
                flags |= 1 << 4;
            }
            if e.get("slotAssignment").and_then(Value::as_str) == Some("manual") {
                flags |= 1 << 10;
            }
            if e.get("mode").and_then(Value::as_str) == Some("closed") {
                flags |= 1 << 11;
            }
            if e.get("clonable") == Some(&Value::Bool(true)) {
                flags |= 1 << 16;
            }
            if e.get("serializable") == Some(&Value::Bool(true)) {
                flags |= 1 << 17;
            }
        }
        Encapsulation::Scoped => flags |= 1 << 1,
        Encapsulation::None => {}
    }
    if cmp.encapsulation != Encapsulation::Shadow && info.has_slot() {
        flags |= 1 << 2;
    }
    if info.has_slot() {
        flags |= 1 << 8;
    }
    if styles.iter().any(|s| s.mode != DEFAULT_STYLE_MODE) {
        flags |= 1 << 5;
    }
    if cmp.form_associated {
        flags |= 1 << 6;
    }
    if info.has_modern_property_decls {
        flags |= 1 << 9;
    }
    if let Some(Value::Array(p)) = enc.and_then(|e| e.get("patches")) {
        for patch in p.iter().filter_map(Value::as_str) {
            flags |= match patch {
                "all" => 1 << 15,
                "children" => 1 << 12,
                "clone" => 1 << 13,
                "insert" => 1 << 14,
                _ => 0,
            };
        }
    }

    let mut members: Vec<(String, String)> = Vec::new();
    for p in &cmp.properties {
        let mut f = match p.prop_type {
            PropType::String => 1,
            PropType::Number => 2,
            PropType::Boolean => 4,
            PropType::Any => 8,
            PropType::Unknown => 16,
        };
        if p.mutable {
            f |= 1 << 10;
        }
        if p.reflect {
            f |= 1 << 9;
        }
        if p.getter {
            f |= 1 << 11;
        }
        if p.setter {
            f |= 1 << 12;
        }
        let attr = p.attribute.as_ref().filter(|a| **a != p.name);
        members.push((
            p.name.clone(),
            match attr {
                Some(a) => format!("[{f}, {}]", json(a)),
                None => format!("[{f}]"),
            },
        ));
    }
    for s in &cmp.states {
        members.push((s.name.clone(), "[32]".into()));
    }
    for m in &cmp.methods {
        members.push((m.name.clone(), "[64]".into()));
    }
    // Later keys overwrite earlier ones but keep their position, as in an object spread.
    let mut dedup: Vec<(String, String)> = Vec::new();
    for (k, v) in members {
        match dedup.iter_mut().find(|(dk, _)| *dk == k) {
            Some(slot) => slot.1 = v,
            None => dedup.push((k, v)),
        }
    }
    order_like_object_keys(&mut dedup, |(k, _)| k.as_str());

    let listeners: Vec<String> = cmp
        .listeners
        .iter()
        .map(|l| {
            let mut f = 0;
            if l.capture {
                f |= 1 << 1;
            }
            if l.passive {
                f |= 1;
            }
            f |= match l.target.as_deref() {
                Some("document") => 1 << 2,
                Some("window") => 1 << 3,
                Some("body") => 1 << 4,
                _ => 0,
            };
            format!("[{f}, {}, {}]", json(&l.name), json(&l.method))
        })
        .collect();

    let mut items: Vec<Option<String>> = vec![
        Some(flags.to_string()),
        Some(json(&cmp.tag_name)),
        (!dedup.is_empty()).then(|| {
            format!(
                "{{ {} }}",
                dedup
                    .iter()
                    // `objectToObjectLiteral` drops only the compiler's own `_astNode`; `_`-prefixed
                // member names (`@State() _filters`) are kept.
                .filter(|(k, _)| k.as_str() != "_astNode")
                    .map(|(k, v)| format!("{}: {v}", json(k)))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        }),
        (!listeners.is_empty()).then(|| format!("[{}]", listeners.join(", "))),
        (!cmp.watchers.is_empty()).then(|| js_value(&handlers_value(&cmp.watchers))),
        (!cmp.serializers.is_empty()).then(|| js_value(&handlers_value(&cmp.serializers))),
        (!cmp.deserializers.is_empty()).then(|| js_value(&handlers_value(&cmp.deserializers))),
        shadow_reference_target(cmp).map(|t| json(&t)),
    ];
    // `trimFalsy`; `flags` 0 is falsy too, but the tag name always follows it.
    while matches!(items.last(), Some(None)) {
        items.pop();
    }
    items
}

/// A JSON value as a JS literal with quoted keys (`convertValueToLiteral`).
fn js_value(v: &Value) -> String {
    match v {
        Value::Object(map) => format!(
            "{{ {} }}",
            map.iter()
                // `objectToObjectLiteral` drops only the compiler's own `_astNode`; `_`-prefixed
                // member names (`@State() _filters`) are kept.
                .filter(|(k, _)| k.as_str() != "_astNode")
                .map(|(k, v)| format!("{}: {}", json(k), js_value(v)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Value::Array(a) => format!(
            "[{}]",
            a.iter().map(js_value).collect::<Vec<_>>().join(", ")
        ),
        other => other.to_string(),
    }
}

/// TypeScript's enum emit: `var E; (function (E) { E[E["A"] = 0] = "A"; })(E || (E = {}));`.
/// Only literal and auto-increment members; anything else is left to oxc.
/// TypeScript's enum emit, with each member's constant value folded in. `None` (oxc's
/// transform then lowers it) when a member isn't constant.
fn lower_enum(e: &TSEnumDeclaration, exported: bool, locals: &Locals) -> Option<String> {
    if e.declare || e.r#const {
        return None;
    }
    let name = e.id.name.as_str();
    let mut lines = Vec::new();
    for (key, value) in enum_values(e, locals) {
        let key_json = json(&key);
        lines.push(match value? {
            Lit::Str(s) => format!("{name}[{key_json}] = {};", json(&s)),
            Lit::Num(n) => format!("{name}[{name}[{key_json}] = {}] = {key_json};", fmt_num(n)),
        });
    }
    let export = if exported { "export " } else { "" };
    Some(format!(
        "{export}var {name};\n(function ({name}) {{\n{}\n}})({name} || ({name} = {{}}));",
        lines.join("\n")
    ))
}

fn fmt_num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e21 {
        format!("{}", v as i64)
    } else {
        v.to_string()
    }
}

/// Strip TypeScript and compile JSX with oxc, as TypeScript's emit does for Stencil.
/// With `opts.source_map`, also oxc's map from the output back to `edited`, and where its
/// class member positions should point instead (`MemberAnchors`).
/// When `scan_vdom_for` is non-empty, scans each named component class on the transformed AST
/// right before printing (eliminating a 3rd parse). When `skip_codegen` is true, skips printing.
pub(crate) fn strip_types_and_jsx(
    edited: &str,
    opts: &CodegenOptions2,
    scan_vdom_for: &[&str],
    skip_codegen: bool,
) -> Result<
    (
        String,
        Option<oxc_sourcemap::SourceMap<'static>>,
        rustc_hash::FxHashMap<u32, u32>,
        FxHashMap<String, VdomMeta>,
    ),
    String,
> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(&opts.file)
        .unwrap_or_else(|_| SourceType::tsx())
        .with_module(true);
    let parsed = Parser::new(&allocator, edited, source_type).parse();
    if parsed.diagnostics.has_errors() {
        let msgs: Vec<String> = parsed
            .diagnostics
            .errors()
            .map(|e| e.message.to_string())
            .collect();
        return Err(format!(
            "stencilrs produced unparsable code: {}\n---\n{edited}",
            msgs.join("; ")
        ));
    }
    let mut program = parsed.program;
    let mut anchors = MemberAnchors {
        text: edited,
        map: Default::default(),
    };
    if opts.source_map {
        anchors.visit_program(&program);
    }
    let scoping = SemanticBuilder::new()
        .build(&program)
        .semantic
        .into_scoping();
    let mut lone_spreads = LoneSpreads(Vec::new());
    if matches!(opts.jsx, Jsx::Classic) {
        lone_spreads.visit_program(&program);
    }

    let mut options = TransformOptions::default();
    options.typescript = TypeScriptOptions {
        jsx_pragma: "h".into(),
        jsx_pragma_frag: "Fragment".into(),
        only_remove_type_imports: false,
        remove_class_fields_without_initializer: !opts.use_define_for_class_fields,
        ..TypeScriptOptions::default()
    };
    options.jsx = match &opts.jsx {
        Jsx::Classic => JsxOptions {
            runtime: JsxRuntime::Classic,
            pragma: Some("h".into()),
            pragma_frag: Some("Fragment".into()),
            pure: false,
            ..JsxOptions::default()
        },
        Jsx::Automatic { import_source } => JsxOptions {
            runtime: JsxRuntime::Automatic,
            import_source: Some(import_source.clone()),
            pure: false,
            ..JsxOptions::default()
        },
    };
    let ret = Transformer::new(&allocator, Path::new(&opts.file), &options)
        .build_with_scoping(scoping, &mut program);
    if !ret.diagnostics.is_empty() {
        let msgs: Vec<String> = ret
            .diagnostics
            .iter()
            .map(|e| e.message.to_string())
            .collect();
        return Err(format!("oxc transform failed: {}", msgs.join("; ")));
    }
    if !lone_spreads.0.is_empty() {
        let mut wrap = WrapLoneSpreads {
            spans: lone_spreads.0,
            builder: AstBuilder::new(&allocator),
        };
        wrap.visit_program(&mut program);
    }
    // TypeScript emits the automatic runtime's import as the module's first statement.
    if let Jsx::Automatic { import_source } = &opts.jsx {
        let runtime = format!("{import_source}/jsx-runtime");
        if let Some(i) = program.body.iter().position(
            |s| matches!(s, Statement::ImportDeclaration(d) if d.source.value == runtime.as_str()),
        ) {
            program.body[..=i].rotate_right(1);
        }
    }
    let mut vdom = FxHashMap::default();
    for &name in scan_vdom_for {
        vdom.insert(name.to_owned(), scan_vdom_program(&program, name));
    }
    if skip_codegen {
        return Ok((String::new(), None, anchors.map, vdom));
    }
    let options = CodegenOptions {
        source_map_path: opts.source_map.then(|| PathBuf::from(&opts.file)),
        ..CodegenOptions::default()
    };
    let printed = Codegen::new().with_options(options).build(&program);
    Ok((
        printed.code,
        printed.map.map(|m| m.into_owned()),
        anchors.map,
        vdom,
    ))
}

/// oxc's printer maps a class member to its span start. TypeScript modifiers don't survive
/// into the output, so for `private foo() {}` that is the `private` the output never prints.
/// This collects, per member start, the offset of what the output does start with: the first
/// token after the modifiers (`static`, `async`, `get`, `*`, or the key).
struct MemberAnchors<'t> {
    text: &'t str,
    map: rustc_hash::FxHashMap<u32, u32>,
}

impl MemberAnchors<'_> {
    fn add(&mut self, span: Span, decorators: &[Decorator]) {
        let from = decorators.last().map_or(span.start, |d| d.span.end);
        let at = skip_ts_modifiers(self.text, from, span.end);
        if at != span.start {
            self.map.insert(span.start, at);
        }
    }
}

impl<'a> Visit<'a> for MemberAnchors<'_> {
    fn visit_method_definition(&mut self, it: &MethodDefinition<'a>) {
        self.add(it.span, &it.decorators);
        walk::walk_method_definition(self, it);
    }
    fn visit_property_definition(&mut self, it: &PropertyDefinition<'a>) {
        self.add(it.span, &it.decorators);
        walk::walk_property_definition(self, it);
    }
    fn visit_accessor_property(&mut self, it: &AccessorProperty<'a>) {
        self.add(it.span, &it.decorators);
        walk::walk_accessor_property(self, it);
    }
}

/// The offset of the first token at or after `from` that isn't a TypeScript-only modifier. A
/// modifier word followed by `(`, `=`, `:`, `;`, `?`, `!`, `<` or `}` is the member's name.
fn skip_ts_modifiers(text: &str, from: u32, end: u32) -> u32 {
    let end = (end as usize).min(text.len());
    let mut at = from as usize;
    loop {
        let start = at + (text[at..end].len() - text[at..end].trim_start().len());
        let word_len = text[start..end]
            .find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
            .unwrap_or(end - start);
        let word = &text[start..start + word_len];
        let rest = text[start + word_len..end].trim_start();
        let is_name = rest.is_empty() || rest.starts_with(['(', '=', ':', ';', '?', '!', '<', '}']);
        if matches!(
            word,
            "public" | "private" | "protected" | "readonly" | "override" | "declare" | "abstract"
        ) && !is_name
        {
            at = start + word_len;
        } else {
            return start as u32;
        }
    }
}

/// Spans of the argument of JSX elements whose only attribute is a spread (`<svg {...p}>`).
struct LoneSpreads(Vec<Span>);

impl<'a> Visit<'a> for LoneSpreads {
    fn visit_jsx_opening_element(&mut self, it: &JSXOpeningElement<'a>) {
        if let [JSXAttributeItem::SpreadAttribute(s)] = it.attributes.as_slice() {
            self.0.push(s.argument.span());
        }
        walk::walk_jsx_opening_element(self, it);
    }
}

/// Babel-style classic JSX (oxc) passes a lone spread straight through, `h("svg", p)`;
/// TypeScript copies it, `h("svg", { ...p })`. Wrap those arguments back up.
struct WrapLoneSpreads<'a> {
    spans: Vec<Span>,
    builder: AstBuilder<'a>,
}

impl<'a> VisitMut<'a> for WrapLoneSpreads<'a> {
    fn visit_call_expression(&mut self, it: &mut CallExpression<'a>) {
        walk_mut::walk_call_expression(self, it);
        let is_h = matches!(&it.callee, Expression::Identifier(id) if id.name == "h");
        if !is_h
            || it.arguments.len() < 2
            || matches!(it.arguments[1], Argument::ObjectExpression(_))
        {
            return;
        }
        if !self.spans.contains(&it.arguments[1].span()) {
            return;
        }
        let span = it.arguments[1].span();
        let arg = it.arguments[1].take_in(&self.builder).into_expression();
        let props = oxc::allocator::Vec::from_iter_in(
            [ObjectPropertyKind::new_spread_property(
                span,
                arg,
                &self.builder,
            )],
            &self.builder,
        );
        it.arguments[1] =
            Argument::ObjectExpression(ObjectExpression::boxed(span, props, &self.builder));
    }
}

/// Print JavaScript through one printer so outputs can be compared regardless of formatting.
pub fn normalize(code: &str) -> Result<String, String> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, SourceType::mjs()).parse();
    if parsed.diagnostics.has_errors() {
        let msgs: Vec<String> = parsed
            .diagnostics
            .errors()
            .map(|e| e.message.to_string())
            .collect();
        return Err(msgs.join("; "));
    }
    let options = CodegenOptions {
        comments: CommentOptions::disabled(),
        ..CodegenOptions::default()
    };
    Ok(Codegen::new()
        .with_options(options)
        .build(&parsed.program)
        .code)
}
