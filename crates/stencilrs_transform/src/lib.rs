//! stencilrs: Stencil v5's component transforms on oxc.
//!
//! `analyze` reads Stencil decorators into component metadata; `transpile` also generates
//! the `customelement` module (what `transpileSync` emits for `@stencil/unplugin`), or with
//! `component_export` the `module`, lazy-loading and `ssr` (hydrate) shapes.
//! See `docs/transformers.md` §5 for the port order.

mod analyze;
mod cache;
pub mod codegen;
mod compiler_meta;
mod complex_type;
mod consts;
mod default_value;
mod depth;
mod edits;
mod eval;
mod fine;
mod fold_build_flags;
mod inherit;
mod jsdoc;
mod locals;
pub mod meta;
pub mod page;
mod prop_type;
mod resolve;
pub mod scope_css;
mod sourcemap;
mod ssr;
mod types;
mod union_order;

use oxc::allocator::Allocator;
use oxc::parser::{Parser, ParserReturn};
use oxc::span::SourceType;
use serde::Serialize;

pub use analyze::to_dash_case;
pub use cache::{BatchStamps, with_batch_stamps};
pub use codegen::{
    CodegenOptions2 as TranspileOptions, ComponentExport, ComponentMetadata,
    DEFAULT_CORE_IMPORT_PATH, Jsx, SSR_CORE_IMPORT_PATH, normalize,
};
pub use fold_build_flags::fold_build_flags;
use meta::{ComponentMeta, Diagnostic, Level};

#[derive(Debug, Serialize)]
pub struct AnalyzeResult {
    pub components: Vec<ComponentMeta>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Serialize)]
pub struct TranspileResult {
    pub code: String,
    /// Source map v3 JSON from `code` to the original source, when `source_map` was asked for.
    pub map: Option<String>,
    /// `component_metadata: Result`: each component's `static get COMPILER_META()` member text (the code has none).
    #[serde(rename = "compilerMeta")]
    pub compiler_meta: Vec<String>,
    pub components: Vec<ComponentMeta>,
    /// `@Page` classes (docs/pages.md): route, params, which static members and holes the page has.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pages: Vec<page::PageMeta>,
    pub diagnostics: Vec<Diagnostic>,
    /// The other files the components' ancestor classes were read from. A bundler compiles
    /// those with `transform_as_base_class` (as @stencil/unplugin does), so they extend `HTMLElement`.
    #[serde(rename = "baseClasses")]
    pub base_classes: Vec<String>,
    /// With `resolve_imports`: every file the result was derived from besides the source itself
    /// (imported modules, tsconfigs), each with a stamp (`<mtime ns>:<size>`, `None` when the file
    /// was absent). The result is valid while none of them changes.
    pub deps: Vec<(String, Option<String>)>,
}

fn parse<'a>(
    allocator: &'a Allocator,
    source: &'a str,
    file_name: &str,
) -> (ParserReturn<'a>, Vec<Diagnostic>) {
    let source_type = SourceType::from_path(file_name)
        .unwrap_or_else(|_| SourceType::tsx())
        .with_module(true);
    let parsed = Parser::new(allocator, source, source_type).parse();
    let diagnostics = parsed
        .diagnostics
        .errors()
        .map(|e| {
            let (start, end) = e
                .labels
                .first()
                .map(|l| (l.offset() as u32, (l.offset() + l.len()) as u32))
                .unwrap_or((0, 0));
            Diagnostic {
                level: Level::Error,
                message: e.message.to_string(),
                start,
                end,
            }
        })
        .collect();
    (parsed, diagnostics)
}

/// Parse one component module and return the metadata of every `@Component` class in it,
/// as Stencil's single-file `transpileSync` sees it.
pub fn analyze(source: &str, file_name: &str) -> AnalyzeResult {
    analyze_with(source, file_name, false, false)
}

/// `analyze`, optionally build-accurate: relative imports followed, lib types known, as a full
/// `stencil build` sees the component.
pub fn analyze_with(
    source: &str,
    file_name: &str,
    resolve_imports: bool,
    complex_types: bool,
) -> AnalyzeResult {
    depth::run(source, file_name, || analyze_inner(source, file_name, resolve_imports, complex_types))
        .unwrap_or_else(|message| AnalyzeResult {
            components: Vec::new(),
            diagnostics: vec![too_deep(message)],
        })
}

fn too_deep(message: String) -> Diagnostic {
    Diagnostic {
        level: Level::Error,
        message,
        start: 0,
        end: 0,
    }
}

fn analyze_inner(
    source: &str,
    file_name: &str,
    resolve_imports: bool,
    complex_types: bool,
) -> AnalyzeResult {
    let allocator = Allocator::default();
    let (parsed, mut diagnostics) = parse(&allocator, source, file_name);
    let resolver = resolve_imports.then(|| resolve::Resolver::new(file_name, complex_types));
    let analysis = analyze::analyze_program(
        &parsed.program,
        source,
        resolver.as_ref(),
        file_name,
        complex_types,
        true,
    );
    diagnostics.extend(analysis.diagnostics);
    AnalyzeResult {
        components: analysis.components,
        diagnostics,
    }
}

/// Attributes server rendering writes on component hosts and the nodes they render
/// (`SSR_ATTRIBUTES` in Stencil's `validate-reserved-attributes.ts`).
const SSR_ATTRIBUTES: [&str; 5] = ["s-id", "c-id", "s-end", "s-sn", "s-mode"];

/// Port of Stencil's `validateSsrReservedAttributes`: an error for each prop whose attribute (or,
/// for a prop without one, its dash-cased name) is one server rendering writes.
fn ssr_reserved_attributes(components: &[ComponentMeta]) -> Vec<Diagnostic> {
    let mut out = Vec::new();
    for cmp in components {
        for prop in &cmp.properties {
            let attribute = prop
                .attribute
                .clone()
                .unwrap_or_else(|| analyze::to_dash_case(&prop.name));
            if !SSR_ATTRIBUTES.contains(&attribute.as_str()) {
                continue;
            }
            out.push(Diagnostic {
                level: Level::Error,
                message: format!(
                    "The \"{}\" prop of <{}> uses the attribute \"{}\", which Stencil writes when it renders on the server. Rename the prop, or give it another attribute name: @Prop({{ attribute: '...' }}).",
                    prop.name, cmp.tag_name, attribute
                ),
                start: 0,
                end: 0,
            });
        }
    }
    out
}

/// Analyse one component module and generate its code: `customelement` by default.
pub fn transpile(source: &str, opts: &TranspileOptions) -> TranspileResult {
    // Like a file Stencil throws on: the source as it came in, with the error.
    depth::run(source, &opts.file, || cache::with_call_stamps(|| transpile_inner(source, opts)))
        .unwrap_or_else(|message| TranspileResult {
            code: source.to_owned(),
            map: None,
            compiler_meta: Vec::new(),
            components: Vec::new(),
            pages: Vec::new(),
            diagnostics: vec![too_deep(message)],
            base_classes: Vec::new(),
            deps: Vec::new(),
        })
}

fn transpile_inner(source: &str, opts: &TranspileOptions) -> TranspileResult {
    let allocator = Allocator::default();
    let (parsed, mut diagnostics) = parse(&allocator, source, &opts.file);
    let resolver = opts
        .resolve_imports
        .then(|| resolve::Resolver::new(&opts.file, opts.complex_types));
    let full_metadata =
        opts.complex_types || opts.component_metadata == ComponentMetadata::CompilerStatic;
    let analysis = analyze::analyze_program(
        &parsed.program,
        source,
        resolver.as_ref(),
        &opts.file,
        opts.complex_types,
        full_metadata,
    );
    diagnostics.extend(analysis.diagnostics);
    // Stencil reports this from its `ssr` output target (`validateSsrReservedAttributes`); the
    // `ssr` shape is the one stencilrs generates for a project that server-renders.
    if opts.component_export == ComponentExport::Ssr && !analysis.failed {
        diagnostics.extend(ssr_reserved_attributes(&analysis.components));
    }
    // `@Page` and `<Dynamic>`: read, and checked.
    let (pages, page_diagnostics) = if analysis.failed {
        (Vec::new(), Vec::new())
    } else {
        let aliases = analyze::import_aliases(&parsed.program);
        let component = aliases.get("Component").cloned().unwrap_or_else(|| "Component".to_owned());
        page::scan(&parsed.program, &analysis.components, &component, opts.component_export)
    };
    let page_failed = page_diagnostics.iter().any(|d| d.level == Level::Error);
    diagnostics.extend(page_diagnostics);
    // When Stencil throws, `transpileSync` returns the source as it came in.
    let generated = if analysis.failed || page_failed {
        Ok(codegen::Generated {
            code: source.to_owned(),
            map: None,
            meta: Vec::new(),
            meta_inputs: Vec::new(),
            vdom: Default::default(),
        })
    } else {
        codegen::generate_with_resolver(
            &parsed.program,
            source,
            &analysis.components,
            opts,
            resolver.as_ref(),
        )
    };
    let (code, map, compiler_meta) = match generated {
        Ok(generated) => (generated.code, generated.map, generated.meta),
        Err(message) => {
            diagnostics.push(Diagnostic {
                level: Level::Error,
                message,
                start: 0,
                end: 0,
            });
            (String::new(), None, Vec::new())
        }
    };
    let mut base_classes: Vec<String> = Vec::new();
    for file in analysis.components.iter().flat_map(|c| &c.base_class_files) {
        if !base_classes.contains(file) {
            base_classes.push(file.clone());
        }
    }
    TranspileResult {
        code,
        map,
        compiler_meta,
        components: analysis.components,
        pages,
        diagnostics,
        base_classes,
        deps: resolver
            .as_ref()
            .map(|r| r.deps().iter().map(cache::Dep::report).collect())
            .unwrap_or_default(),
    }
}
