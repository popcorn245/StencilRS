//! Process-wide caches for build-accurate mode (`resolve.rs`): the `strictNullChecks` of a
//! tsconfig, the summaries of imported modules, resolved file/package paths, and the tags the
//! components of a project declare. They outlive one `transpile` call and are shared by every
//! thread, so a long-lived dev server reads and parses each file once. Every use is validated
//! against the modification time and size of the files the entry came from, so an edit shows up in
//! the next call (the one exception, a tag nothing declared a moment ago, is described at
//! `component_with_tag`).
//!
//! Only owned, plain data is cached (never oxc ASTs or `Rc`s). Each cache is bounded; at the
//! limit it is emptied, which costs a re-read, never a wrong answer.

use rustc_hash::{FxHashMap, FxHashSet, FxHasher};
use std::cell::RefCell;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant, SystemTime};

use crate::meta::PropType;
use crate::resolve::{TypeSummary, ValueSummary};

const MAX_MODULES: usize = 4096;
const MAX_SHALLOW_MODULES: usize = 4096;
const MAX_EXPORTED_TYPES: usize = 4096;
const MAX_TSCONFIGS: usize = 1024;
const MAX_RESOLVED_FILES: usize = 8192;
const MAX_RESOLVED_PACKAGES: usize = 4096;
const MAX_PKG_JSONS: usize = 1024;
const MAX_TAG_INDEXES: usize = 64;
const STAMP_SHARDS: usize = 16;
/// How long "no component declares this tag" is believed before the project is walked again.
const TAG_MISS_TTL: Duration = Duration::from_secs(1);
/// Folders nested deeper than this under `src` are not walked.
const MAX_TAG_DEPTH: u8 = 12;

static NEXT_DEP_ID: AtomicU64 = AtomicU64::new(1);

fn next_dep_id() -> u64 {
    NEXT_DEP_ID.fetch_add(1, Ordering::Relaxed)
}

/// What a file looked like when it was read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    mtime: Option<SystemTime>,
    len: u64,
}

struct BatchStampsInner {
    shards: [RwLock<FxHashMap<PathBuf, Option<Stamp>>>; STAMP_SHARDS],
    /// Monotonic cache-entry `dep_id`s already verified fresh in this batch.
    fresh_ids: RwLock<FxHashSet<u64>>,
}

impl Default for BatchStampsInner {
    fn default() -> Self {
        BatchStampsInner {
            shards: std::array::from_fn(|_| RwLock::default()),
            fresh_ids: RwLock::default(),
        }
    }
}

/// Shared `stat()` and freshness cache scoped to one `transpileMany` batch (or one `transpile`
/// call). Dropped as soon as the call/batch finishes so file edits between calls are always seen
/// immediately on the next call.
#[derive(Clone, Default)]
pub struct BatchStamps(Arc<BatchStampsInner>);

/// Per-thread mirror of the active `BatchStamps`, avoiding cross-thread `Arc` refcount bouncing
/// and `RwLock` traffic on repeated lookups of the same files or dependency sets.
struct LocalBatch {
    shared: BatchStamps,
    stamps: FxHashMap<PathBuf, Option<Stamp>>,
    fresh_ids: FxHashSet<u64>,
}

thread_local! {
    static ACTIVE_BATCH: RefCell<Option<LocalBatch>> = const { RefCell::new(None) };
}

/// Run `f` with `stamps` as the active thread-local stamp cache (used by `transpileMany` workers).
pub fn with_batch_stamps<R>(stamps: &BatchStamps, f: impl FnOnce() -> R) -> R {
    struct Guard(Option<LocalBatch>);
    impl Drop for Guard {
        fn drop(&mut self) {
            ACTIVE_BATCH.with(|cell| *cell.borrow_mut() = self.0.take());
        }
    }
    let prev = ACTIVE_BATCH.with(|cell| {
        cell.borrow_mut().replace(LocalBatch {
            shared: stamps.clone(),
            stamps: FxHashMap::default(),
            fresh_ids: FxHashSet::default(),
        })
    });
    let _guard = Guard(prev);
    f()
}

/// Run `f` with a per-call stamp cache when no outer batch stamp cache is active.
pub fn with_call_stamps<R>(f: impl FnOnce() -> R) -> R {
    let already_active = ACTIVE_BATCH.with(|cell| cell.borrow().is_some());
    if already_active {
        return f();
    }
    let local = BatchStamps::default();
    with_batch_stamps(&local, f)
}

fn path_shard(path: &Path) -> usize {
    let mut h = FxHasher::default();
    path.as_os_str().hash(&mut h);
    (h.finish() as usize) & (STAMP_SHARDS - 1)
}

fn stat_uncached(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    Some(Stamp {
        mtime: meta.modified().ok(),
        len: meta.len(),
    })
}

fn stamp_in_local(local: &mut LocalBatch, path: &Path) -> Option<Stamp> {
    if let Some(&hit) = local.stamps.get(path) {
        return hit;
    }
    let shard = &local.shared.0.shards[path_shard(path)];
    if let Some(&hit) = shard.read().unwrap_or_else(|p| p.into_inner()).get(path) {
        local.stamps.insert(path.to_owned(), hit);
        return hit;
    }
    let val = stat_uncached(path);
    shard
        .write()
        .unwrap_or_else(|p| p.into_inner())
        .insert(path.to_owned(), val);
    local.stamps.insert(path.to_owned(), val);
    val
}

/// The stamp of a regular file, or `None` when there is none (missing, or not a file).
pub fn stamp(path: &Path) -> Option<Stamp> {
    ACTIVE_BATCH.with(|cell| {
        let mut borrow = cell.borrow_mut();
        if let Some(local) = borrow.as_mut() {
            return stamp_in_local(local, path);
        }
        drop(borrow);
        stat_uncached(path)
    })
}

#[derive(Debug)]
struct DepInner {
    path: PathBuf,
    stamp: Option<Stamp>,
    report_path: String,
    report_stamp: Option<String>,
}

/// A file a cached result was derived from. `stamp: None` records that the file was absent,
/// so creating it later invalidates the result.
#[derive(Clone, Debug)]
pub struct Dep(Arc<DepInner>);

impl Dep {
    pub fn path(&self) -> &Path {
        &self.0.path
    }

    pub fn stamp(&self) -> Option<Stamp> {
        self.0.stamp
    }

    /// The file as a build tool can compare it later: its path and a stamp string
    /// (`<mtime in ns>:<size>`, as `fs.statSync(path, { bigint: true })` reports them), or `None`
    /// when the file was absent.
    pub fn report(&self) -> (String, Option<String>) {
        (self.0.report_path.clone(), self.0.report_stamp.clone())
    }

    /// The file as it is now.
    pub fn of(path: &Path) -> Dep {
        let s = stamp(path);
        let raw = path.to_string_lossy();
        let report_path = if raw.contains('\\') {
            raw.replace('\\', "/")
        } else {
            raw.into_owned()
        };
        let report_stamp = s.map(|st| {
            match st
                .mtime
                .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            {
                Some(d) => format!("{}:{}", d.as_nanos(), st.len),
                None => format!("none:{}", st.len),
            }
        });
        Dep(Arc::new(DepInner {
            path: path.to_owned(),
            stamp: s,
            report_path,
            report_stamp,
        }))
    }
}

fn fresh_id(id: u64, deps: &[Dep]) -> bool {
    if deps.is_empty() {
        return true;
    }
    ACTIVE_BATCH.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let Some(local) = borrow.as_mut() else {
            drop(borrow);
            return deps.iter().all(|d| stat_uncached(d.path()) == d.stamp());
        };
        if local.fresh_ids.contains(&id) {
            return true;
        }
        if local
            .shared
            .0
            .fresh_ids
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .contains(&id)
        {
            local.fresh_ids.insert(id);
            return true;
        }
        let ok = deps
            .iter()
            .all(|d| stamp_in_local(local, d.path()) == d.stamp());
        if ok {
            local.fresh_ids.insert(id);
            local
                .shared
                .0
                .fresh_ids
                .write()
                .unwrap_or_else(|p| p.into_inner())
                .insert(id);
        }
        ok
    })
}

fn read_map<K, V>(
    map: &'static OnceLock<RwLock<FxHashMap<K, V>>>,
) -> RwLockReadGuard<'static, FxHashMap<K, V>> {
    map.get_or_init(RwLock::default)
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_map<K, V>(
    map: &'static OnceLock<RwLock<FxHashMap<K, V>>>,
) -> RwLockWriteGuard<'static, FxHashMap<K, V>> {
    map.get_or_init(RwLock::default)
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The exports of a module, shared between calls.
#[derive(Clone)]
pub struct Exports {
    pub file: Arc<str>,
    pub types: Arc<FxHashMap<String, TypeSummary>>,
    pub values: Arc<FxHashMap<String, ValueSummary>>,
}

struct ModuleEntry {
    exports: Exports,
    /// The module and every module its summary was merged from.
    deps: Arc<Vec<Dep>>,
    dep_id: u64,
}

type Modules = OnceLock<RwLock<FxHashMap<PathBuf, Arc<ModuleEntry>>>>;

static MODULES: Modules = OnceLock::new();
/// Summaries of modules read as the entry point of a walk (nothing in progress), kept apart from
/// `MODULES` because they are only valid as such: a module in an import cycle reads differently
/// when another member of the cycle is being read around it.
static ROOTS: Modules = OnceLock::new();

fn lookup(map: &'static Modules, path: &Path) -> Option<(Exports, Arc<Vec<Dep>>)> {
    let entry = read_map(map).get(path)?.clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some((entry.exports.clone(), entry.deps.clone()));
    }
    write_map(map).remove(path);
    None
}

fn store(map: &'static Modules, path: &Path, exports: Exports, deps: Arc<Vec<Dep>>) {
    let mut modules = write_map(map);
    if modules.len() >= MAX_MODULES {
        modules.clear();
    }
    modules.insert(
        path.to_owned(),
        Arc::new(ModuleEntry {
            exports,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

/// The cached summary of the module at `path`, if none of the files it came from has changed.
pub fn module(path: &Path) -> Option<(Exports, Arc<Vec<Dep>>)> {
    lookup(&MODULES, path)
}

pub fn store_module(path: &Path, exports: Exports, deps: Arc<Vec<Dep>>) {
    store(&MODULES, path, exports, deps);
}

/// The cached summary of the module at `path` read as the entry point of a walk.
pub fn root(path: &Path) -> Option<(Exports, Arc<Vec<Dep>>)> {
    lookup(&ROOTS, path)
}

pub fn store_root(path: &Path, exports: Exports, deps: Arc<Vec<Dep>>) {
    store(&ROOTS, path, exports, deps);
}

/// Shallow per-file type export index: local type declarations plus re-export edges without
/// eagerly walking barrel re-exports.
#[derive(Debug)]
pub struct ShallowModule {
    pub local_types: FxHashMap<String, (PropType, PropType)>,
    /// `exported_name -> (specifier, original_name)` for `export { A as B } from './x'` and
    /// `import { A as L } from './x'; export { L as B }`.
    pub named_reexports: FxHashMap<String, (String, String)>,
    /// `export * from './x'` specifiers in source order.
    pub star_reexports: Vec<String>,
    pub deps: Arc<Vec<Dep>>,
}

struct ShallowModuleEntry {
    module: Arc<ShallowModule>,
    dep_id: u64,
}

static SHALLOW_MODULES: OnceLock<RwLock<FxHashMap<PathBuf, Arc<ShallowModuleEntry>>>> =
    OnceLock::new();

pub fn shallow_module(path: &Path) -> Option<Arc<ShallowModule>> {
    let entry = read_map(&SHALLOW_MODULES).get(path)?.clone();
    if fresh_id(entry.dep_id, &entry.module.deps) {
        return Some(entry.module.clone());
    }
    write_map(&SHALLOW_MODULES).remove(path);
    None
}

pub fn store_shallow_module(path: &Path, module: Arc<ShallowModule>) {
    let mut map = write_map(&SHALLOW_MODULES);
    if map.len() >= MAX_SHALLOW_MODULES {
        map.clear();
    }
    map.insert(
        path.to_owned(),
        Arc::new(ShallowModuleEntry {
            module,
            dep_id: next_dep_id(),
        }),
    );
}

struct ExportedTypeEntry {
    /// `Some((flags, keyof))` when exported, `None` when the module exists but doesn't export it.
    result: Option<(PropType, PropType)>,
    deps: Arc<Vec<Dep>>,
    dep_id: u64,
}

static EXPORTED_TYPES: OnceLock<
    RwLock<FxHashMap<PathBuf, FxHashMap<String, Arc<ExportedTypeEntry>>>>,
> = OnceLock::new();

pub fn exported_type(
    path: &Path,
    name: &str,
) -> Option<(Option<(PropType, PropType)>, Arc<Vec<Dep>>)> {
    let entry = read_map(&EXPORTED_TYPES).get(path)?.get(name)?.clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some((entry.result, entry.deps.clone()));
    }
    let mut map = write_map(&EXPORTED_TYPES);
    if let Some(inner) = map.get_mut(path) {
        inner.remove(name);
    }
    None
}

pub fn store_exported_type(
    path: &Path,
    name: &str,
    result: Option<(PropType, PropType)>,
    deps: Arc<Vec<Dep>>,
) {
    let mut map = write_map(&EXPORTED_TYPES);
    if map.len() >= MAX_EXPORTED_TYPES {
        map.clear();
    }
    let inner = map.entry(path.to_owned()).or_default();
    if inner.len() >= MAX_EXPORTED_TYPES {
        inner.clear();
    }
    inner.insert(
        name.to_owned(),
        Arc::new(ExportedTypeEntry {
            result,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

struct TsconfigFileEntry {
    strict: bool,
    stable: bool,
    /// This `tsconfig.json` and its `extends` chain.
    deps: Arc<Vec<Dep>>,
    dep_id: u64,
}

struct TsconfigDirEntry {
    strict: bool,
    stable: bool,
    /// The directory holding the governing `tsconfig.json`, if any.
    tsconfig_dir: Option<Arc<PathBuf>>,
    /// Every `tsconfig.json` looked for on the way up (absent ones too), and the `extends` chain.
    deps: Arc<Vec<Dep>>,
    dep_id: u64,
}

static TSCONFIG_FILES: OnceLock<RwLock<FxHashMap<PathBuf, Arc<TsconfigFileEntry>>>> =
    OnceLock::new();
static TSCONFIG_DIRS: OnceLock<RwLock<FxHashMap<PathBuf, Arc<TsconfigDirEntry>>>> = OnceLock::new();

/// Parsed options for a specific `tsconfig.json` file (and its `extends` chain), if unchanged.
pub fn tsconfig_file(path: &Path) -> Option<(bool, bool, Arc<Vec<Dep>>)> {
    let entry = read_map(&TSCONFIG_FILES).get(path)?.clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some((entry.strict, entry.stable, entry.deps.clone()));
    }
    write_map(&TSCONFIG_FILES).remove(path);
    None
}

pub fn store_tsconfig_file(path: &Path, strict: bool, stable: bool, deps: Arc<Vec<Dep>>) {
    let mut files = write_map(&TSCONFIG_FILES);
    if files.len() >= MAX_TSCONFIGS {
        files.clear();
    }
    files.insert(
        path.to_owned(),
        Arc::new(TsconfigFileEntry {
            strict,
            stable,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

/// `strictNullChecks`, `stableTypeOrdering`, governing tsconfig dir, and deps for files in `dir`.
pub fn tsconfig_dir(dir: &Path) -> Option<(bool, bool, Option<Arc<PathBuf>>, Arc<Vec<Dep>>)> {
    let entry = read_map(&TSCONFIG_DIRS).get(dir)?.clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some((
            entry.strict,
            entry.stable,
            entry.tsconfig_dir.clone(),
            entry.deps.clone(),
        ));
    }
    write_map(&TSCONFIG_DIRS).remove(dir);
    None
}

pub fn store_tsconfig_dir(
    dir: &Path,
    strict: bool,
    stable: bool,
    tsconfig_dir: Option<Arc<PathBuf>>,
    deps: Arc<Vec<Dep>>,
) {
    let mut dirs = write_map(&TSCONFIG_DIRS);
    if dirs.len() >= MAX_TSCONFIGS {
        dirs.clear();
    }
    dirs.insert(
        dir.to_owned(),
        Arc::new(TsconfigDirEntry {
            strict,
            stable,
            tsconfig_dir,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

struct ResolvedPathEntry {
    result: Option<Arc<PathBuf>>,
    deps: Arc<Vec<Dep>>,
    dep_id: u64,
}

static RESOLVED_FILES: OnceLock<RwLock<FxHashMap<PathBuf, Arc<ResolvedPathEntry>>>> =
    OnceLock::new();
static RESOLVED_PACKAGES: OnceLock<
    RwLock<FxHashMap<PathBuf, FxHashMap<String, Arc<ResolvedPathEntry>>>>,
> = OnceLock::new();

pub fn resolved_file(base: &Path) -> Option<(Option<Arc<PathBuf>>, Arc<Vec<Dep>>)> {
    let entry = read_map(&RESOLVED_FILES).get(base)?.clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some((entry.result.clone(), entry.deps.clone()));
    }
    write_map(&RESOLVED_FILES).remove(base);
    None
}

pub fn store_resolved_file(base: &Path, result: Option<Arc<PathBuf>>, deps: Arc<Vec<Dep>>) {
    let mut files = write_map(&RESOLVED_FILES);
    if files.len() >= MAX_RESOLVED_FILES {
        files.clear();
    }
    files.insert(
        base.to_owned(),
        Arc::new(ResolvedPathEntry {
            result,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

pub fn resolved_package(from: &Path, specifier: &str) -> Option<Option<Arc<PathBuf>>> {
    let entry = read_map(&RESOLVED_PACKAGES)
        .get(from)?
        .get(specifier)?
        .clone();
    if fresh_id(entry.dep_id, &entry.deps) {
        return Some(entry.result.clone());
    }
    let mut pkgs = write_map(&RESOLVED_PACKAGES);
    if let Some(inner) = pkgs.get_mut(from) {
        inner.remove(specifier);
    }
    None
}

pub fn store_resolved_package(
    from: &Path,
    specifier: &str,
    result: Option<Arc<PathBuf>>,
    deps: Arc<Vec<Dep>>,
) {
    let mut pkgs = write_map(&RESOLVED_PACKAGES);
    if pkgs.len() >= MAX_RESOLVED_PACKAGES {
        pkgs.clear();
    }
    let inner = pkgs.entry(from.to_owned()).or_default();
    if inner.len() >= MAX_RESOLVED_PACKAGES {
        inner.clear();
    }
    inner.insert(
        specifier.to_owned(),
        Arc::new(ResolvedPathEntry {
            result,
            deps,
            dep_id: next_dep_id(),
        }),
    );
}

struct PkgJsonEntry {
    json: Arc<serde_json::Value>,
    dep: Dep,
}

static PKG_JSONS: OnceLock<RwLock<FxHashMap<PathBuf, Arc<PkgJsonEntry>>>> = OnceLock::new();

pub fn pkg_json(path: &Path) -> Option<Arc<serde_json::Value>> {
    let entry = read_map(&PKG_JSONS).get(path)?.clone();
    if stamp(entry.dep.path()) == entry.dep.stamp() {
        return Some(entry.json.clone());
    }
    write_map(&PKG_JSONS).remove(path);
    None
}

pub fn store_pkg_json(path: &Path, json: Arc<serde_json::Value>, dep: Dep) {
    let mut pkgs = write_map(&PKG_JSONS);
    if pkgs.len() >= MAX_PKG_JSONS {
        pkgs.clear();
    }
    pkgs.insert(path.to_owned(), Arc::new(PkgJsonEntry { json, dep }));
}

/// The component tags of the source files under one `src` folder.
struct TagIndex {
    /// Every source file walked: what it looked like, and the tags its components declare.
    files: FxHashMap<PathBuf, (Option<Stamp>, Vec<String>)>,
    /// The first file, in walk order, that declares each tag.
    tags: FxHashMap<String, PathBuf>,
    walked: Instant,
}

static TAG_INDEXES: OnceLock<RwLock<FxHashMap<PathBuf, TagIndex>>> = OnceLock::new();

/// The file under `src` in which a component declares `tag` (`tags_of` reads the tags off a
/// source text), from an index of the project that is kept between calls: the project is walked
/// once, not once for every type that names an element.
///
/// A tag that is found is checked against the file that declares it, so it is never stale. A tag
/// that is not found is believed for `TAG_MISS_TTL` before the project is walked again (files
/// that did not change are not read again): for that long a component that was just created is
/// not seen, which errs on the side of leaving its type to Stencil.
pub fn component_with_tag(src: &Path, tag: &str, tags_of: fn(&str) -> Vec<String>) -> Option<PathBuf> {
    {
        let indexes = read_map(&TAG_INDEXES);
        if let Some(index) = indexes.get(src) {
            match index.tags.get(tag) {
                Some(path) if index.files.get(path).is_some_and(|f| f.0 == stamp(path)) => {
                    return Some(path.clone());
                }
                None if index.walked.elapsed() < TAG_MISS_TTL => return None,
                _ => {}
            }
        }
    }
    let mut indexes = write_map(&TAG_INDEXES);
    if let Some(index) = indexes.get(src) {
        match index.tags.get(tag) {
            Some(path) if index.files.get(path).is_some_and(|f| f.0 == stamp(path)) => {
                return Some(path.clone());
            }
            None if index.walked.elapsed() < TAG_MISS_TTL => return None,
            _ => {}
        }
    }
    let previous = indexes.remove(src);
    if indexes.len() >= MAX_TAG_INDEXES {
        indexes.clear();
    }
    let mut index = TagIndex {
        files: FxHashMap::default(),
        tags: FxHashMap::default(),
        walked: Instant::now(),
    };
    walk_tags(src, 0, previous.as_ref(), tags_of, &mut index);
    let hit = index.tags.get(tag).cloned();
    indexes.insert(src.to_owned(), index);
    hit
}

fn walk_tags(
    dir: &Path,
    depth: u8,
    previous: Option<&TagIndex>,
    tags_of: fn(&str) -> Vec<String>,
    index: &mut TagIndex,
) {
    if depth > MAX_TAG_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let path = entry.path();
        if path.is_dir() {
            if name != "node_modules" && !name.starts_with('.') {
                walk_tags(&path, depth + 1, previous, tags_of, index);
            }
        } else if (name.ends_with(".tsx") || name.ends_with(".ts")) && !name.ends_with(".d.ts") {
            let now = stamp(&path);
            let tags = match previous.and_then(|p| p.files.get(&path)) {
                Some((then, tags)) if *then == now => tags.clone(),
                _ => std::fs::read_to_string(&path)
                    .map(|text| tags_of(&text))
                    .unwrap_or_default(),
            };
            for tag in &tags {
                index
                    .tags
                    .entry(tag.clone())
                    .or_insert_with(|| path.clone());
            }
            index.files.insert(path, (now, tags));
        }
    }
}
