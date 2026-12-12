//! Build-accurate mode: follow relative imports the way a full `stencil build` (with a real
//! TypeScript program) sees them. Each imported module is parsed once and reduced to an owned
//! summary of its exports: type flags for prop classification, and value types / literal
//! defaults for initializers.

use rustc_hash::FxHashMap;
use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;

use oxc::allocator::Allocator;
use oxc::ast::ast::{
    Declaration, Expression, ObjectPropertyKind, Program, Statement, TSType, TSTypeName,
};
use oxc::parser::Parser;
use oxc::span::{GetSpan, SourceType};

use crate::cache::{self, Dep};
use crate::complex_type::{ExportedType, TypeEnv};
use crate::consts::{Lit, literal, name_literal, static_member_literals};
use crate::default_value::initializer_text;
use crate::eval::property_key_name;
use crate::locals::{LocalType, LocalValue, Locals, ThisMember};
use crate::meta::PropType;
use crate::prop_type::{
    Flags, classify_annotation, function_return, infer_expression, keyof_name_flags, name_flags,
};
use crate::types::{Registry, Ty};

#[derive(Clone, Copy, Debug)]
pub struct TypeSummary {
    pub flags: Flags,
    /// Flags of `keyof T`.
    pub keyof: Flags,
}

#[derive(Clone, Debug, Default)]
pub struct ValueSummary {
    pub prop_type: Option<PropType>,
    /// How `typeToString` prints the value's (widened) type.
    pub original: String,
    /// Literal source text a prop default resolves to.
    pub default_text: Option<String>,
    /// Members of a `const X = { ... }` object.
    pub members: FxHashMap<String, ValueSummary>,
    /// Return type of a function: (classification, written type).
    pub returns: Option<(PropType, String)>,
    /// The value of its literal type, if it has one: decorator arguments read it.
    pub literal: Option<Lit>,
}

/// What a module exports. `types` and `values` are shared with the process-wide cache; `defs`
/// hold type ids of one call's registry, so they are built per call, and only when asked for.
#[derive(Default, Debug)]
pub struct ModuleSummary {
    /// The module's path.
    pub file: String,
    pub types: Arc<FxHashMap<String, TypeSummary>>,
    pub values: Arc<FxHashMap<String, ValueSummary>>,
    /// The types it exports, for `complexType`.
    pub defs: FxHashMap<String, ExportedType>,
    /// The return type a function it exports is declared with, when that is a type alias
    /// (`export const getIonMode = (ref?: any): Mode => ...`), evaluated where it is written.
    pub rets: FxHashMap<String, Ty>,
}

/// A module's exports while they are collected.
#[derive(Default)]
struct Collected {
    types: FxHashMap<String, TypeSummary>,
    values: FxHashMap<String, ValueSummary>,
    defs: FxHashMap<String, ExportedType>,
    rets: FxHashMap<String, Ty>,
}

const MAX_DEPTH: u8 = 8;

/// A module read in this call: its summary, the files it came from, and whether it is complete.
struct Slot {
    summary: Option<Rc<ModuleSummary>>,
    deps: Arc<Vec<Dep>>,
    /// False when an import cycle or the depth limit cut the summary short: it depends on what
    /// was being read at the time, so it must not outlive the call.
    complete: bool,
}

/// The module being read: the files its summary comes from, so far.
struct Frame {
    deps: Vec<Dep>,
    complete: bool,
}

pub struct Resolver {
    cache: RefCell<FxHashMap<PathBuf, Slot>>,
    /// Modules read as the entry point of a walk (see `module_at`).
    roots: RefCell<FxHashMap<PathBuf, Slot>>,
    frames: RefCell<Vec<Frame>>,
    depth: Cell<u8>,
    /// Whether the caller reads `ModuleSummary::defs` (`complexType`). They are numbered by
    /// the registry in the order they are built, so a call that wants them reads every module
    /// itself, and one that does not shares the process-wide summaries.
    defs: bool,
    /// The type ids of every module read: TypeScript orders a union by them.
    pub registry: Rc<Registry>,
    /// `strictNullChecks` in the tsconfig that governs the file being analysed.
    pub strict: bool,
    /// The tsconfigs `strict` came from.
    tsconfig_deps: Arc<Vec<Dep>>,
    /// Every file the modules read at the top level came from (what the call's result depends on).
    top_deps: RefCell<Vec<Dep>>,
}

impl Resolver {
    /// A resolver for the program that contains `file`. `defs`: whether the exported types'
    /// definitions are needed (`complexType`).
    pub fn new(file: &str, defs: bool) -> Self {
        let (strict, stable, tsconfig_deps) = tsconfig_options(file);
        let registry = Rc::<Registry>::default();
        // With `stableTypeOrdering` unions are ordered by `compareTypes` (`union_order.rs`).
        registry.stable.set(stable);
        Resolver {
            cache: RefCell::default(),
            roots: RefCell::default(),
            frames: RefCell::default(),
            depth: Cell::new(0),
            defs,
            registry,
            strict,
            tsconfig_deps,
            top_deps: RefCell::default(),
        }
    }

    /// Whether this resolver collects `ModuleSummary::defs` (`complexType`).
    pub(crate) fn has_defs(&self) -> bool {
        self.defs
    }

    /// Every file this resolver's answers came from: the modules read and the tsconfigs looked at.
    /// A result computed with it is valid while none of them changes.
    pub fn deps(&self) -> Vec<Dep> {
        let mut out: Vec<Dep> = self.tsconfig_deps.as_ref().clone();
        for d in self.top_deps.borrow().iter() {
            if !out.iter().any(|o| o.path == d.path) {
                out.push(d.clone());
            }
        }
        out
    }

    /// The summary of the module `specifier` imported from `importer`, if it is a relative
    /// import that resolves to a TypeScript file.
    pub fn module(&self, importer: &str, specifier: &str) -> Option<Rc<ModuleSummary>> {
        if !specifier.starts_with('.') {
            return None;
        }
        let dir = Path::new(importer).parent()?;
        let path = clean(&resolve_file(&dir.join(specifier))?);
        self.module_at(path)
    }

    /// The summary of a package's declaration file (`ionicons/icons` -> `node_modules/ionicons/
    /// icons/index.d.ts`). Only its values are read: its types stay unresolved, as for any import
    /// from a package.
    pub fn package_module(&self, importer: &str, specifier: &str) -> Option<Rc<ModuleSummary>> {
        if specifier.starts_with('.') || specifier.starts_with('/') {
            return None;
        }
        let path = clean(&resolve_package(Path::new(importer).parent()?, specifier)?);
        self.module_at(path)
    }

    /// A module asked for with nothing in progress is read as the entry point of a walk, and
    /// what that gives depends on the module alone: the other members of an import cycle see
    /// it in progress, whatever else was read in this call before. That is what makes it safe
    /// to keep (`cache::root`) although it is not `complete`.
    fn module_at(&self, path: PathBuf) -> Option<Rc<ModuleSummary>> {
        if self.defs || !self.frames.borrow().is_empty() {
            return self.read_module(path);
        }
        if let Some(slot) = self.roots.borrow().get(&path) {
            self.merge(&slot.deps, true);
            return slot.summary.clone();
        }
        if let Some((exports, deps)) = cache::root(&path) {
            let summary = Rc::new(ModuleSummary {
                file: exports.file,
                types: exports.types,
                values: exports.values,
                defs: FxHashMap::default(),
                rets: FxHashMap::default(),
            });
            self.merge(&deps, true);
            self.roots.borrow_mut().insert(
                path,
                Slot {
                    summary: Some(summary.clone()),
                    deps,
                    complete: true,
                },
            );
            return Some(summary);
        }
        let summary = self.read_module(path.clone());
        // Summaries of cycle members made on the way were cut short by this entry point.
        let mut cache = self.cache.borrow_mut();
        let deps = cache.get(&path).map(|s| s.deps.clone());
        cache.retain(|_, slot| slot.complete);
        drop(cache);
        if let (Some(s), Some(deps)) = (summary.as_ref(), deps) {
            cache::store_root(
                &path,
                cache::Exports {
                    file: s.file.clone(),
                    types: s.types.clone(),
                    values: s.values.clone(),
                },
                deps.clone(),
            );
            self.roots.borrow_mut().insert(
                path,
                Slot {
                    summary: summary.clone(),
                    deps,
                    complete: true,
                },
            );
        }
        summary
    }

    fn read_module(&self, path: PathBuf) -> Option<Rc<ModuleSummary>> {
        if let Some(slot) = self.cache.borrow().get(&path) {
            self.merge(&slot.deps, slot.complete);
            return slot.summary.clone();
        }
        if self.depth.get() >= MAX_DEPTH {
            self.merge(&[], false);
            return None;
        }
        if !self.defs
            && let Some((exports, deps)) = cache::module(&path)
        {
            let summary = Rc::new(ModuleSummary {
                file: exports.file,
                types: exports.types,
                values: exports.values,
                defs: FxHashMap::default(),
                rets: FxHashMap::default(),
            });
            self.merge(&deps, true);
            self.cache.borrow_mut().insert(
                path,
                Slot {
                    summary: Some(summary.clone()),
                    deps,
                    complete: true,
                },
            );
            return Some(summary);
        }
        // Mark in progress: an import cycle resolves to nothing rather than recursing forever.
        self.cache.borrow_mut().insert(
            path.clone(),
            Slot {
                summary: None,
                deps: Arc::default(),
                complete: false,
            },
        );
        self.depth.set(self.depth.get() + 1);
        // Stamped before it is read: a change in between shows up as a mismatch next time.
        self.frames.borrow_mut().push(Frame {
            deps: vec![Dep::of(&path)],
            complete: true,
        });
        let summary = self.summarize(&path).map(Rc::new);
        let frame = self
            .frames
            .borrow_mut()
            .pop()
            .expect("the frame pushed above");
        self.depth.set(self.depth.get() - 1);
        // A module in an import cycle is not `complete` (its summary depends on which member the walk entered at), so it is not
        // stored in `cache::module`; `module_at` keeps the ones read as the entry point of a walk in `cache::root` instead.
        let complete = frame.complete && summary.is_some();
        let deps = Arc::new(frame.deps);
        if let Some(s) = summary.as_ref().filter(|_| complete && !self.defs) {
            cache::store_module(
                &path,
                cache::Exports {
                    file: s.file.clone(),
                    types: s.types.clone(),
                    values: s.values.clone(),
                },
                deps.clone(),
            );
        }
        self.merge(&deps, complete);
        self.cache.borrow_mut().insert(
            path,
            Slot {
                summary: summary.clone(),
                deps,
                complete,
            },
        );
        summary
    }

    /// Makes what a module has declared so far visible to the modules it leads back to (an import
    /// cycle), instead of nothing.
    fn publish(&self, path: &Path, file: &str, out: &Collected) {
        let mut cache = self.cache.borrow_mut();
        if let Some(slot) = cache.get_mut(&clean(path)) {
            let partial = ModuleSummary {
                file: file.to_owned(),
                types: Arc::new(out.types.clone()),
                values: Arc::new(out.values.clone()),
                defs: out.defs.clone(),
                rets: out.rets.clone(),
            };
            slot.summary = Some(Rc::new(partial));
        }
    }

    /// The module being read depends on `deps` too.
    fn merge(&self, deps: &[Dep], complete: bool) {
        if let Some(frame) = self.frames.borrow_mut().last_mut() {
            for d in deps {
                if !frame.deps.iter().any(|f| f.path == d.path) {
                    frame.deps.push(d.clone());
                }
            }
            frame.complete &= complete;
        } else {
            let mut top = self.top_deps.borrow_mut();
            for d in deps {
                if !top.iter().any(|f| f.path == d.path) {
                    top.push(d.clone());
                }
            }
        }
    }

    fn summarize(&self, path: &Path) -> Option<ModuleSummary> {
        let source = std::fs::read_to_string(path).ok()?;
        let allocator = Allocator::default();
        let source_type = SourceType::from_path(path)
            .unwrap_or_else(|_| SourceType::ts())
            .with_module(true);
        let parsed = Parser::new(&allocator, &source, source_type).parse();
        let file = path.to_string_lossy().replace('\\', "/");
        let locals = Locals::collect(&parsed.program).with_resolver(Some(self), &file);
        let env = TypeEnv::new(&locals, &self.registry, self.strict, &file);
        Some(summarize_program(
            &parsed.program,
            &locals,
            &env,
            &source,
            self,
            &file,
            path,
        ))
    }
}

/// `./x` → `./x.ts`, `./x.tsx`, `./x.d.ts`, `./x/index.ts`, … (and `./x.js` → `./x.ts`).
fn resolve_file(base: &Path) -> Option<PathBuf> {
    resolve_file_with_deps(base, None)
}

fn resolve_file_with_deps(base: &Path, collect_deps: Option<&mut Vec<Dep>>) -> Option<PathBuf> {
    let key = clean(base);
    if let Some((hit, deps)) = cache::resolved_file(&key) {
        if let Some(out) = collect_deps {
            out.extend(deps.iter().cloned());
        }
        return hit;
    }
    let s = key.to_string_lossy();
    let stem = s.strip_suffix(".js").unwrap_or(&s);
    let mut deps = Vec::with_capacity(4);
    let mut check = |cand: PathBuf| -> Option<PathBuf> {
        let dep = Dep::of(&cand);
        let exists = dep.stamp.is_some();
        deps.push(dep);
        exists.then_some(cand)
    };
    let mut found = if key.extension().is_some_and(|e| e == "ts" || e == "tsx") {
        check(key.clone())
    } else {
        None
    };
    if found.is_none() {
        let stem_path = Path::new(stem);
        let candidates = [
            PathBuf::from(format!("{stem}.ts")),
            PathBuf::from(format!("{stem}.tsx")),
            PathBuf::from(format!("{stem}.d.ts")),
            stem_path.join("index.ts"),
            stem_path.join("index.d.ts"),
            stem_path.join("index.tsx"),
        ];
        for cand in candidates {
            if let Some(hit) = check(cand) {
                found = Some(hit);
                break;
            }
        }
    }
    let arc_deps = Arc::new(deps);
    if let Some(out) = collect_deps {
        out.extend(arc_deps.iter().cloned());
    }
    cache::store_resolved_file(&key, found.clone(), arc_deps);
    found
}

/// The declaration file of `specifier` in the nearest `node_modules` above `from`.
fn resolve_package(from: &Path, specifier: &str) -> Option<PathBuf> {
    let from = clean(from);
    if let Some(hit) = cache::resolved_package(&from, specifier) {
        return hit;
    }
    let mut deps = Vec::new();
    let found = resolve_package_uncached(&from, specifier, &mut deps);
    cache::store_resolved_package(&from, specifier, found.clone(), Arc::new(deps));
    found
}

fn resolve_package_uncached(from: &Path, specifier: &str, deps: &mut Vec<Dep>) -> Option<PathBuf> {
    let mut parts = specifier.split('/');
    let first = parts.next()?;
    let name = if first.starts_with('@') {
        format!("{first}/{}", parts.next()?)
    } else {
        first.to_owned()
    };
    let rest: Vec<&str> = parts.collect();
    let sub = if rest.is_empty() {
        ".".to_owned()
    } else {
        format!("./{}", rest.join("/"))
    };
    let mut found_pkg: Option<(PathBuf, PathBuf, Dep)> = None;
    for ancestor in from.ancestors() {
        let dir = ancestor.join("node_modules").join(&name);
        let pkg_path = dir.join("package.json");
        let dep = Dep::of(&pkg_path);
        let exists = dep.stamp.is_some();
        deps.push(dep.clone());
        if exists {
            found_pkg = Some((dir, pkg_path, dep));
            break;
        }
    }
    let (dir, pkg_path, pkg_dep) = found_pkg?;
    let pkg = if let Some(cached) = cache::pkg_json(&pkg_path) {
        cached
    } else {
        let parsed: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&pkg_path).ok()?).ok()?;
        let arc = Arc::new(parsed);
        cache::store_pkg_json(&pkg_path, arc.clone(), pkg_dep);
        arc
    };
    // `exports["./sub"]` (a string, or a conditions object with `types`).
    let from_exports = pkg.get("exports").and_then(|e| e.get(&sub)).and_then(|e| {
        e.as_str().map(str::to_owned).or_else(|| {
            e.get("types")
                .or_else(|| e.get("import").and_then(|i| i.get("types")))
                .and_then(|t| t.as_str())
                .map(str::to_owned)
        })
    });
    let candidates = from_exports
        .into_iter()
        .chain(if rest.is_empty() {
            ["types", "typings"]
                .iter()
                .filter_map(|k| pkg.get(k).and_then(|t| t.as_str()).map(str::to_owned))
                .collect()
        } else {
            vec![]
        })
        .map(|p| dir.join(p))
        .chain([dir.join(&sub)]);
    candidates.into_iter().find_map(|c| {
        let c = clean(&c);
        // A `.js` entry stands for the `.d.ts` beside it.
        resolve_file_with_deps(&c, Some(deps)).or_else(|| {
            let s = c.to_string_lossy();
            let stem = s.rsplit_once('.').map_or(&*s, |(a, _)| a);
            resolve_file_with_deps(Path::new(&format!("{stem}.d.ts")), Some(deps))
        })
    })
}

fn type_summary(name: &str, locals: &Locals) -> TypeSummary {
    TypeSummary {
        flags: name_flags(name, locals),
        keyof: keyof_name_flags(name, locals),
    }
}

pub fn value_summary(init: &Expression, locals: &Locals, source: &str) -> ValueSummary {
    let (as_const, inner) = unwrap_as_const(init);
    let (prop_type, original) = infer_expression(init, locals, source);
    let mut members = FxHashMap::default();
    if let Expression::ObjectExpression(obj) = inner {
        for p in &obj.properties {
            let ObjectPropertyKind::ObjectProperty(p) = p else {
                continue;
            };
            let Some(key) = property_key_name(&p.key) else {
                continue;
            };
            let mut member = value_summary(&p.value, locals, source);
            // `as const` keeps literal member types: a prop initialised from one prints the literal.
            if as_const && is_literal(&p.value) {
                member.original = p.value.span().source_text(source).to_owned();
            }
            // In a mutable object a member widens, unless it says `as const` itself.
            member.literal = if as_const || matches!(&p.value, Expression::TSAsExpression(_)) {
                literal(&p.value, locals)
            } else {
                None
            };
            members.insert(key, member);
        }
    }
    // `new Class()`: its methods' written return types.
    if let Expression::NewExpression(n) = inner
        && let Expression::Identifier(c) = &n.callee
        && let Some(class) = locals.members.get(c.name.as_str())
    {
        for (name, member) in class {
            if let ThisMember::Method(Some(ret)) = member {
                members.insert(
                    name.clone(),
                    ValueSummary {
                        returns: Some((
                            classify_annotation(ret, locals),
                            ret.span().source_text(source).to_owned(),
                        )),
                        ..ValueSummary::default()
                    },
                );
            }
        }
    }
    let returns = function_return(inner).map(|ret| {
        (
            classify_annotation(ret, locals),
            ret.span().source_text(source).to_owned(),
        )
    });
    ValueSummary {
        prop_type: Some(prop_type),
        original,
        default_text: Some(initializer_text(init, locals, source)),
        members,
        returns,
        literal: None,
    }
}

fn unwrap_as_const<'x, 'a>(e: &'x Expression<'a>) -> (bool, &'x Expression<'a>) {
    match e {
        Expression::TSAsExpression(a) => {
            let is_const = matches!(&a.type_annotation, TSType::TSTypeReference(r) if matches!(&r.type_name, TSTypeName::IdentifierReference(id) if id.name == "const"));
            let (c, inner) = unwrap_as_const(&a.expression);
            (is_const || c, inner)
        }
        Expression::TSSatisfiesExpression(s) => unwrap_as_const(&s.expression),
        Expression::ParenthesizedExpression(p) => unwrap_as_const(&p.expression),
        other => (false, other),
    }
}

fn is_literal(e: &Expression) -> bool {
    matches!(
        e,
        Expression::StringLiteral(_)
            | Expression::NumericLiteral(_)
            | Expression::BooleanLiteral(_)
    ) || matches!(e, Expression::UnaryExpression(u) if matches!(u.argument, Expression::NumericLiteral(_)))
}

fn summarize_local(
    name: &str,
    exported: &str,
    locals: &Locals,
    env: &TypeEnv,
    source: &str,
    out: &mut Collected,
    defs: bool,
) {
    if locals.types.contains_key(name) {
        out.types
            .insert(exported.to_owned(), type_summary(name, locals));
        if let Some(def) = env.local_def(name).filter(|_| defs) {
            let class_or_enum = matches!(
                locals.types.get(name),
                Some(LocalType::Class(_) | LocalType::Enum(_))
            );
            out.defs.insert(
                exported.to_owned(),
                ExportedType {
                    orig_name: name.to_owned(),
                    decl_file: env.file.to_owned(),
                    class_or_enum,
                    def,
                },
            );
        }
    } else if let Some(t) = locals.imported_type(name) {
        out.types.insert(exported.to_owned(), t);
        if let Some(d) = locals.imported_def(name).filter(|_| defs) {
            out.defs.insert(exported.to_owned(), d);
        }
    }
    if defs {
        let ret = match locals.values.get(name) {
            Some(LocalValue::Function(ret)) => *ret,
            Some(LocalValue::Const(init)) => function_return(init),
            _ => None,
        };
        if let Some(ret) = ret
            && let Some(ty) = crate::complex_type::alias_return(env, ret)
        {
            out.rets.insert(exported.to_owned(), ty);
        }
    }
    match locals.values.get(name) {
        Some(LocalValue::Const(init)) => {
            let mut summary = value_summary(init, locals, source);
            summary.literal = name_literal(name, locals);
            out.values.insert(exported.to_owned(), summary);
        }
        Some(LocalValue::Let(Some(init))) => {
            out.values
                .insert(exported.to_owned(), value_summary(init, locals, source));
        }
        // `export declare const x: string` (a package's .d.ts).
        Some(LocalValue::Let(None)) if locals.declared.contains_key(name) => {
            let t = locals.declared[name];
            out.values.insert(
                exported.to_owned(),
                ValueSummary {
                    prop_type: Some(classify_annotation(t, locals)),
                    original: t.span().source_text(source).to_owned(),
                    ..ValueSummary::default()
                },
            );
        }
        Some(LocalValue::Function(returns)) => {
            let returns = returns.map(|t| {
                (
                    classify_annotation(t, locals),
                    t.span().source_text(source).to_owned(),
                )
            });
            out.values.insert(
                exported.to_owned(),
                ValueSummary {
                    returns,
                    ..ValueSummary::default()
                },
            );
        }
        Some(_) => {
            // Enums and classes: their members' literal values (enum members, `static readonly` fields).
            let members = static_member_literals(name, locals)
                .into_iter()
                .map(|(k, literal)| {
                    (
                        k,
                        ValueSummary {
                            literal,
                            ..ValueSummary::default()
                        },
                    )
                })
                .collect();
            out.values.insert(
                exported.to_owned(),
                ValueSummary {
                    prop_type: Some(PropType::Unknown),
                    members,
                    ..ValueSummary::default()
                },
            );
        }
        None => {
            if let Some(v) = locals.imported_value(name) {
                out.values.insert(exported.to_owned(), v);
            }
        }
    }
}

fn summarize_program(
    program: &Program,
    locals: &Locals,
    env: &TypeEnv,
    source: &str,
    resolver: &Resolver,
    file: &str,
    path: &Path,
) -> ModuleSummary {
    let mut out = Collected::default();
    let defs = resolver.defs;
    // What the module declares comes first, then what it re-exports: reading a re-exported module
    // can lead back here (an `interface.ts` that re-exports the files that import it), and those
    // imports find the declarations made so far.
    let mut published = false;
    for pass in 0..2 {
        if pass == 1 && !published {
            resolver.publish(path, file, &out);
            published = true;
        }
        summarize_statements(
            program,
            locals,
            env,
            source,
            resolver,
            file,
            &mut out,
            defs,
            pass == 1,
        );
    }
    ModuleSummary {
        file: file.to_owned(),
        types: Arc::new(out.types),
        values: Arc::new(out.values),
        defs: out.defs,
        rets: out.rets,
    }
}

#[allow(clippy::too_many_arguments)]
fn summarize_statements(
    program: &Program,
    locals: &Locals,
    env: &TypeEnv,
    source: &str,
    resolver: &Resolver,
    file: &str,
    out: &mut Collected,
    defs: bool,
    reexports: bool,
) {
    for stmt in &program.body {
        if matches!(
            stmt,
            Statement::ExportFromDeclaration(_) | Statement::ExportAllDeclaration(_)
        ) != reexports
        {
            continue;
        }
        match stmt {
            Statement::ExportDeclaration(e) => {
                let names: Vec<&str> = match &e.declaration {
                    Declaration::VariableDeclaration(v) => v
                        .declarations
                        .iter()
                        .filter_map(|d| d.id.get_identifier_name())
                        .map(|n| n.as_str())
                        .collect(),
                    Declaration::FunctionDeclaration(f) => {
                        f.id.iter().map(|id| id.name.as_str()).collect()
                    }
                    Declaration::ClassDeclaration(c) => {
                        c.id.iter().map(|id| id.name.as_str()).collect()
                    }
                    Declaration::TSTypeAliasDeclaration(t) => vec![t.id.name.as_str()],
                    Declaration::TSInterfaceDeclaration(i) => vec![i.id.name.as_str()],
                    Declaration::TSEnumDeclaration(en) => vec![en.id.name.as_str()],
                    _ => vec![],
                };
                for n in names {
                    summarize_local(n, n, locals, env, source, out, defs);
                }
            }
            Statement::ExportNamedDeclaration(e) => {
                for s in &e.specifiers {
                    summarize_local(
                        s.local.name().as_str(),
                        s.exported.name().as_str(),
                        locals,
                        env,
                        source,
                        out,
                        defs,
                    );
                }
            }
            Statement::ExportFromDeclaration(e) => {
                if let Some(m) = resolver.module(file, e.source.value.as_str()) {
                    for s in &e.specifiers {
                        let (from, to) =
                            (s.local.name().to_string(), s.exported.name().to_string());
                        if let Some(t) = m.types.get(&from) {
                            out.types.insert(to.clone(), *t);
                        }
                        if let Some(d) = m.defs.get(&from) {
                            out.defs.insert(to.clone(), d.clone());
                        }
                        if let Some(v) = m.values.get(&from) {
                            out.values.insert(to, v.clone());
                        }
                    }
                }
            }
            Statement::ExportAllDeclaration(e) if e.exported.is_none() => {
                if let Some(m) = resolver.module(file, e.source.value.as_str()) {
                    for (k, v) in m.types.iter() {
                        out.types.entry(k.clone()).or_insert(*v);
                    }
                    for (k, v) in &m.defs {
                        out.defs.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                    for (k, v) in m.values.iter() {
                        out.values.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                }
            }
            _ => {}
        }
    }
}

/// `a/./b/../c` → `a/c`, without touching the file system.
fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir if out.file_name().is_some() => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

fn abs_path(file: &str) -> PathBuf {
    let p = Path::new(file);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|c| c.join(p))
            .unwrap_or_else(|_| p.to_path_buf())
    }
}

/// Whether the tsconfig that governs `file` turns on `strictNullChecks` (directly or through
/// `strict`) and `stableTypeOrdering`, following `extends` through relative paths. Cached by both
/// resolved `tsconfig.json` file path and every walked directory, so sibling subdirectories read
/// and parse the shared `tsconfig.json` once.
fn tsconfig_options(file: &str) -> (bool, bool, Arc<Vec<Dep>>) {
    let abs = abs_path(file);
    let Some(start) = abs.parent() else {
        return (false, false, Arc::default());
    };
    let (strict, stable, _, deps) = tsconfig_for_dir(start);
    (strict, stable, deps)
}

fn tsconfig_for_dir(start: &Path) -> (bool, bool, Option<PathBuf>, Arc<Vec<Dep>>) {
    if let Some(hit) = cache::tsconfig_dir(start) {
        return hit;
    }
    let mut walked: Vec<(PathBuf, Dep)> = Vec::new();
    let mut dir = Some(start);
    let (strict, stable, tsconfig_dir, tail_deps) = loop {
        let Some(d) = dir else {
            break (false, false, None, Arc::default());
        };
        if !walked.is_empty()
            && let Some(hit) = cache::tsconfig_dir(d)
        {
            break hit;
        }
        let candidate = d.join("tsconfig.json");
        let dep = Dep::of(&candidate);
        if dep.stamp.is_some() {
            let (strict, stable, file_deps) = if let Some(hit) = cache::tsconfig_file(&candidate) {
                hit
            } else {
                let mut deps = vec![dep];
                let mut options = Options::default();
                tsconfig_chain(&candidate, 0, &mut deps, &mut options);
                let strict = options.strict.unwrap_or(false);
                let stable = options.stable.unwrap_or(false);
                let deps = Arc::new(deps);
                cache::store_tsconfig_file(&candidate, strict, stable, deps.clone());
                (strict, stable, deps)
            };
            let found_dir = d.to_owned();
            cache::store_tsconfig_dir(
                &found_dir,
                strict,
                stable,
                Some(found_dir.clone()),
                file_deps.clone(),
            );
            break (strict, stable, Some(found_dir), file_deps);
        }
        walked.push((d.to_owned(), dep));
        dir = d.parent();
    };
    if walked.is_empty() {
        if tsconfig_dir.is_none() {
            cache::store_tsconfig_dir(start, strict, stable, None, tail_deps.clone());
        }
        return (strict, stable, tsconfig_dir, tail_deps);
    }
    let mut result_deps = tail_deps.clone();
    for i in (0..walked.len()).rev() {
        let mut d_deps = Vec::with_capacity((walked.len() - i) + tail_deps.len());
        for (_, absent) in &walked[i..] {
            d_deps.push(absent.clone());
        }
        d_deps.extend(tail_deps.iter().cloned());
        let arc_deps = Arc::new(d_deps);
        cache::store_tsconfig_dir(
            &walked[i].0,
            strict,
            stable,
            tsconfig_dir.clone(),
            arc_deps.clone(),
        );
        if i == 0 {
            result_deps = arc_deps;
        }
    }
    (strict, stable, tsconfig_dir, result_deps)
}

/// The compiler options read from a tsconfig and what it extends; the nearest one to set an
/// option wins.
#[derive(Default)]
struct Options {
    strict: Option<bool>,
    stable: Option<bool>,
}

fn tsconfig_chain(path: &Path, depth: u8, deps: &mut Vec<Dep>, options: &mut Options) {
    if depth > 0 {
        deps.push(Dep::of(path));
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&strip_jsonc(&text)) else {
        return;
    };
    let compiler_options = json.get("compilerOptions");
    let flag = |key: &str| {
        compiler_options
            .and_then(|o| o.get(key))
            .and_then(serde_json::Value::as_bool)
    };
    if options.strict.is_none() {
        options.strict = flag("strictNullChecks").or_else(|| flag("strict"));
    }
    if options.stable.is_none() {
        options.stable = flag("stableTypeOrdering");
    }
    if options.strict.is_some() && options.stable.is_some() {
        return;
    }
    let Some(parent) = json.get("extends").and_then(serde_json::Value::as_str) else {
        return;
    };
    if depth >= 8 || !parent.starts_with('.') {
        return;
    }
    let Some(dir) = path.parent() else {
        return;
    };
    let mut next = dir.join(parent);
    if next.extension().is_none() {
        next.set_extension("json");
    }
    tsconfig_chain(&next, depth + 1, deps, options);
}

/// JSON with comments and trailing commas (what tsconfig.json allows) as plain JSON.
fn strip_jsonc(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_string = false;
    while i < chars.len() {
        let c = chars[i];
        if in_string {
            out.push(c);
            if c == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 1;
            } else if c == '"' {
                in_string = false;
            }
        } else if c == '"' {
            in_string = true;
            out.push(c);
        } else if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        } else if c == ',' {
            // A trailing comma: the next token is a closing bracket.
            let next = chars[i + 1..].iter().find(|c| !c.is_whitespace());
            if !matches!(next, Some('}' | ']')) {
                out.push(c);
            }
        } else {
            out.push(c);
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};

    /// A fresh folder; the caches are process-wide, so no two tests share one.
    fn folder(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("stencilrs-resolve-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Write `text` and set the file's mtime to `age` seconds on, as a later save would (a
    /// file system's clock can be too coarse to tell two quick writes apart).
    fn write(path: &Path, text: &str, age: u64) {
        fs::write(path, text).unwrap();
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000 + age))
            .unwrap();
    }

    fn prop_type_of(dir: &Path, name: &str) -> Option<PropType> {
        let importer = dir.join("c.tsx").to_string_lossy().into_owned();
        let resolver = Resolver::new(&importer, false);
        resolver
            .module(&importer, "./shared")?
            .values
            .get(name)?
            .prop_type
    }

    #[test]
    fn an_edit_to_an_imported_module_shows_up_in_the_next_call() {
        let dir = folder("edit");
        write(&dir.join("shared.ts"), "export const SIZE = 1;", 0);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::Number));
        write(&dir.join("shared.ts"), "export const SIZE = 'm';", 1);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::String));
        // Same size, later mtime.
        write(&dir.join("shared.ts"), "export const SIZE = 3;", 2);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::Number));
        write(&dir.join("shared.ts"), "export const SIZE = 'x';", 3);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::String));
    }

    #[test]
    fn an_edit_to_a_module_behind_a_re_export_shows_up() {
        let dir = folder("barrel");
        write(&dir.join("shared.ts"), "export * from './deep';", 0);
        write(&dir.join("deep.ts"), "export const SIZE = 1;", 0);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::Number));
        write(&dir.join("deep.ts"), "export const SIZE = true;", 1);
        assert_eq!(prop_type_of(&dir, "SIZE"), Some(PropType::Boolean));
    }

    #[test]
    fn calls_share_a_module_summary_until_it_changes() {
        let dir = folder("share");
        write(&dir.join("shared.ts"), "export const SIZE = 1;", 0);
        let importer = dir.join("c.tsx").to_string_lossy().into_owned();
        let read = || {
            Resolver::new(&importer, false)
                .module(&importer, "./shared")
                .unwrap()
        };
        let (first, second) = (read(), read());
        assert!(Arc::ptr_eq(&first.values, &second.values));
        write(&dir.join("shared.ts"), "export const SIZE = 2;", 1);
        assert!(!Arc::ptr_eq(&first.values, &read().values));
    }

    #[test]
    fn an_import_cycle_does_not_leave_a_cut_short_summary_behind() {
        let dir = folder("cycle");
        write(&dir.join("a.ts"), "export { B } from './b'; export const A = 1;", 0);
        write(&dir.join("b.ts"), "export { A } from './a'; export const B = 'b';", 0);
        let importer = dir.join("c.tsx").to_string_lossy().into_owned();
        // Read from a, b is summarised while a is in progress, and lacks a's exports.
        let a = Resolver::new(&importer, false)
            .module(&importer, "./a")
            .unwrap();
        assert!(a.values.contains_key("A"));
        // A call that starts at b must not get that summary.
        let b = Resolver::new(&importer, false)
            .module(&importer, "./b")
            .unwrap();
        assert!(b.values.contains_key("B"));
        assert!(
            b.values.contains_key("A"),
            "b re-exports a, which is read in full when b is the entry point"
        );
    }

    #[test]
    fn a_cycle_member_reads_the_same_whichever_module_was_read_before_it() {
        let dir = folder("cycle-order");
        write(&dir.join("a.ts"), "export { B } from './b'; export const A = 1;", 0);
        write(&dir.join("b.ts"), "export { A } from './a'; export const B = 'b';", 0);
        let importer = dir.join("c.tsx").to_string_lossy().into_owned();
        let r = Resolver::new(&importer, false);
        r.module(&importer, "./a").unwrap();
        let b = r.module(&importer, "./b").unwrap();
        assert!(b.values.contains_key("A") && b.values.contains_key("B"));
        // A later call shares the summary, though b is in a cycle.
        let again = Resolver::new(&importer, false)
            .module(&importer, "./b")
            .unwrap();
        assert!(Arc::ptr_eq(&b.values, &again.values));
        write(&dir.join("a.ts"), "export { B } from './b'; export const A = 'x';", 1);
        let after = Resolver::new(&importer, false)
            .module(&importer, "./b")
            .unwrap();
        assert_ne!(after.values["A"].original, b.values["A"].original);
    }

    fn strict_in(dir: &Path) -> bool {
        Resolver::new(&dir.join("src").join("c.tsx").to_string_lossy(), false).strict
    }

    #[test]
    fn an_edit_to_the_tsconfig_or_its_base_shows_up_in_the_next_call() {
        let dir = folder("tsconfig");
        fs::create_dir_all(dir.join("src")).unwrap();
        write(
            &dir.join("tsconfig.json"),
            r#"{ "compilerOptions": { "strict": true } }"#,
            0,
        );
        assert!(strict_in(&dir));
        write(
            &dir.join("tsconfig.json"),
            r#"{ "compilerOptions": { "strict": false } }"#,
            1,
        );
        assert!(!strict_in(&dir));
        // Through `extends`.
        write(
            &dir.join("tsconfig.json"),
            r#"{ "extends": "./base.json" }"#,
            2,
        );
        write(
            &dir.join("base.json"),
            r#"{ "compilerOptions": { "strictNullChecks": true } }"#,
            2,
        );
        assert!(strict_in(&dir));
        write(
            &dir.join("base.json"),
            r#"{ "compilerOptions": { "strictNullChecks": false } }"#,
            3,
        );
        assert!(!strict_in(&dir));
    }

    #[test]
    fn a_tsconfig_created_later_is_found() {
        let dir = folder("created");
        fs::create_dir_all(dir.join("src")).unwrap();
        // No tsconfig up the tree yet.
        assert!(!strict_in(&dir));
        write(
            &dir.join("src").join("tsconfig.json"),
            r#"{ "compilerOptions": { "strictNullChecks": true } }"#,
            0,
        );
        assert!(strict_in(&dir));
        fs::remove_file(dir.join("src").join("tsconfig.json")).unwrap();
        assert!(!strict_in(&dir));
    }
    #[test]
    fn stable_type_ordering_is_read_through_extends() {
        let dir = folder("stable");
        fs::create_dir_all(dir.join("src")).unwrap();
        let stable_in = |dir: &Path| {
            Resolver::new(&dir.join("src").join("c.tsx").to_string_lossy(), false)
                .registry
                .stable
                .get()
        };
        write(
            &dir.join("tsconfig.json"),
            r#"{ "compilerOptions": { "strict": true } }"#,
            0,
        );
        assert!(!stable_in(&dir));
        write(
            &dir.join("tsconfig.json"),
            r#"{ "extends": "./base.json", "compilerOptions": { "strict": true } }"#,
            1,
        );
        write(
            &dir.join("base.json"),
            r#"{ "compilerOptions": { "stableTypeOrdering": true } }"#,
            1,
        );
        assert!(stable_in(&dir));
        assert!(strict_in(&dir));
        write(
            &dir.join("tsconfig.json"),
            r#"{ "extends": "./base.json", "compilerOptions": { "stableTypeOrdering": false } }"#,
            2,
        );
        assert!(!stable_in(&dir));
    }

    #[test]
    fn a_generated_element_name_reads_back_as_its_tag() {
        assert_eq!(generated_element_tag("HTMLIonTabElement").as_deref(), Some("ion-tab"));
        assert_eq!(
            generated_element_tag("HTMLIonSelectPopoverElement").as_deref(),
            Some("ion-select-popover")
        );
        // The lib's own interfaces, one word, or a word of one letter: not read.
        for name in [
            "HTMLElement",
            "HTMLDivElement",
            "HTMLTextAreaElement",
            "HTMLTableCellElement",
            "HTMLOrSVGElement",
            "HTMLHRElement",
            "HTMLIonTab",
        ] {
            assert_eq!(generated_element_tag(name), None, "{name}");
        }
    }

    #[test]
    fn the_tag_index_follows_the_files() {
        let dir = folder("tag-index");
        let src = dir.join("src");
        fs::create_dir_all(src.join("tab")).unwrap();
        write(
            &src.join("tab").join("tab.tsx"),
            "@Component({ tag: 'ion-tab' }) export class Tab {}",
            0,
        );
        write(&src.join("util.ts"), "export const tag = 'ion-nope';", 0);
        let found = cache::component_with_tag(&src, "ion-tab", component_tags);
        assert_eq!(found, Some(src.join("tab").join("tab.tsx")));
        // Not a component's tag: there is no `@Component` in that file.
        assert_eq!(cache::component_with_tag(&src, "ion-nope", component_tags), None);
        // The tag is renamed: the file that declared it is checked on every use.
        write(
            &src.join("tab").join("tab.tsx"),
            "@Component({ tag: 'ion-pane' }) export class Tab {}",
            1,
        );
        assert_eq!(cache::component_with_tag(&src, "ion-tab", component_tags), None);
        assert_eq!(
            cache::component_with_tag(&src, "ion-pane", component_tags),
            Some(src.join("tab").join("tab.tsx"))
        );
    }
}

/// The tag a generated element type name stands for: `HTMLIonTabElement` -> `ion-tab`. Stencil
/// writes `HTML${dashToPascalCase(tag)}Element` into `components.d.ts`; only names that map back
/// to one tag are read (two or more words, letters only), and the lib's own multi-word element
/// interfaces are left out.
fn generated_element_tag(name: &str) -> Option<String> {
    const LIB: &[&str] = &[
        "TableCaption", "TableCell", "TableCol", "TableRow", "TableSection", "OptGroup", "DataList",
        "FieldSet", "OList", "UList", "DList", "IFrame", "BaseFont", "FrameSet", "TextArea",
        "TableDataCell", "TableHeaderCell", "OrSVG",
    ];
    let pascal = name.strip_prefix("HTML")?.strip_suffix("Element")?;
    if LIB.contains(&pascal) || !pascal.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let mut words: Vec<String> = Vec::new();
    for c in pascal.chars() {
        if c.is_ascii_uppercase() {
            words.push(c.to_ascii_lowercase().to_string());
        } else {
            words.last_mut()?.push(c);
        }
    }
    // A single letter word (`HTMLIonTAbElement`, `HTMLHRElement`) is ambiguous.
    if words.len() < 2 || words.iter().any(|w| w.len() < 2) {
        return None;
    }
    Some(words.join("-"))
}

/// The `tag: '...'` values of the `@Component` declarations in a source text.
fn component_tags(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    if !text.contains("@Component") {
        return out;
    }
    let mut rest = text;
    while let Some(i) = rest.find("tag") {
        let after = rest[i + 3..].trim_start();
        rest = &rest[i + 3..];
        let before_ok = i == 0 || !rest_prev_is_ident(text, text.len() - rest.len() - 3);
        let Some(after) = after.strip_prefix(':') else { continue };
        let after = after.trim_start();
        let Some(q) = after.chars().next().filter(|c| matches!(c, '\'' | '"' | '`')) else {
            continue;
        };
        if let Some(end) = after[1..].find(q) {
            if before_ok {
                out.push(after[1..1 + end].to_owned());
            }
        }
    }
    out
}

fn rest_prev_is_ident(text: &str, at: usize) -> bool {
    text[..at]
        .chars()
        .next_back()
        .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$')
}

fn find_tsconfig_dir(file: &str) -> Option<PathBuf> {
    let abs = abs_path(file);
    let start = abs.parent()?;
    tsconfig_for_dir(start).2
}

impl Resolver {
    /// Whether `name` is an element type Stencil generates into `src/components.d.ts`
    /// (`HTMLIonTabElement`): some `@Component` of the project (the `src` folder next to the
    /// governing tsconfig) has the tag it stands for, by the project's tag index
    /// (`cache::component_with_tag`). The declaring file becomes a dependency of the result. A tag
    /// nothing declares is not found: its type is an error type in a build, which the model does
    /// not reproduce.
    pub fn generated_element(&self, importer: &str, name: &str) -> bool {
        let Some(tag) = generated_element_tag(name) else {
            return false;
        };
        let Some(root) = find_tsconfig_dir(importer) else {
            return false;
        };
        let Some(path) = cache::component_with_tag(&root.join("src"), &tag, component_tags) else {
            return false;
        };
        self.merge(&[Dep::of(&path)], true);
        true
    }
}
