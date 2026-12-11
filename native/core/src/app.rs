//! An app: QuickJS running compiled components against the native runtime, rendering into an
//! [`Engine`]. The host drives it: `mount` a root component, `dispatch` platform events, and
//! `commit` once per frame to get the mount ops.

use std::cell::RefCell;
use std::rc::Rc;

use rquickjs::loader::{BuiltinLoader, BuiltinResolver};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Module, Object, Runtime, Value};

use crate::engine::{Engine, TextMeasure};

pub const RUNTIME_JS: &str = include_str!("../js/runtime-native.js");
/// The module compiled components import (`fine.rs` `RUNTIME_MODULE`).
pub const RUNTIME_MODULE: &str = "@popcorn245/stencilrs/runtime";

pub struct App {
    rt: Runtime,
    ctx: Context,
    pub engine: Rc<RefCell<Engine>>,
}

fn js_err(ctx: &Ctx, e: rquickjs::CaughtError) -> String {
    let _ = ctx;
    e.to_string()
}

impl App {
    /// `modules`: (name, compiled JS) for each component module. Every one is imported.
    pub fn new(modules: &[(String, String)]) -> Result<App, String> {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        let mut resolver = BuiltinResolver::default();
        let mut loader = BuiltinLoader::default();
        resolver.add_module(RUNTIME_MODULE);
        loader.add_module(RUNTIME_MODULE, RUNTIME_JS);
        for (name, code) in modules {
            resolver.add_module(name.as_str());
            loader.add_module(name.as_str(), code.as_str());
        }
        rt.set_loader(resolver, loader);
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        let engine = Rc::new(RefCell::new(Engine::new()));
        let app = App { rt, ctx, engine };
        app.install()?;
        let entry: String = modules
            .iter()
            .map(|(n, _)| format!("import {};\n", json(n)))
            .collect();
        app.ctx.with(|ctx| -> Result<(), String> {
            let p = Module::evaluate(ctx.clone(), "main", entry)
                .catch(&ctx)
                .map_err(|e| js_err(&ctx, e))?;
            p.finish::<()>().catch(&ctx).map_err(|e| js_err(&ctx, e))
        })?;
        app.run_jobs()?;
        Ok(app)
    }

    /// `globalThis.__native`: the calls the runtime makes into the engine.
    fn install(&self) -> Result<(), String> {
        let engine = self.engine.clone();
        self.ctx.with(|ctx| -> rquickjs::Result<()> {
            let n = Object::new(ctx.clone())?;
            macro_rules! f {
                ($name:literal, |$($a:ident : $t:ty),*| $body:expr) => {{
                    let e = engine.clone();
                    n.set($name, Function::new(ctx.clone(), move |$($a: $t),*| { let mut eng = e.borrow_mut(); let _ = &mut eng; ($body)(&mut *eng) })?)?;
                }};
            }
            f!("template", |html: String| |e: &mut Engine| e.template(&html).map_err(|m| rquickjs::Error::new_from_js_message("string", "template", m)));
            f!("instantiate", |tid: u32, host: u32| |e: &mut Engine| e.instantiate(tid, host));
            f!("createElement", |tag: String, host: u32| |e: &mut Engine| e.create_element(&tag, host));
            f!("text", |s: String| |e: &mut Engine| e.create_text(&s));
            f!("marker", | | |e: &mut Engine| e.create_marker());
            f!("setText", |id: u32, s: String| |e: &mut Engine| e.set_text(id, &s));
            f!("insert", |parent: u32, child: u32, before: u32| |e: &mut Engine| e.insert(parent, child, before));
            f!("insertBefore", |child: u32, before: u32| |e: &mut Engine| e.insert_before(child, before));
            f!("remove", |id: u32| |e: &mut Engine| e.remove(id));
            f!("setAttr", |id: u32, name: String, value: Option<String>| |e: &mut Engine| e.set_attr(id, &name, value.as_deref()));
            f!("listen", |id: u32, ev: String| |e: &mut Engine| e.listen(id, &ev));
            f!("parent", |id: u32| |e: &mut Engine| e.parent(id));
            f!("tag", |id: u32| |e: &mut Engine| e.tag(id));
            f!("registerTag", |tag: String, css: String| |e: &mut Engine| { e.register_tag(&tag, &css); });
            ctx.globals().set("__native", n)?;
            Ok(())
        })
        .map_err(|e| e.to_string())
    }

    /// Runs queued microtasks (renders) until none is left.
    pub fn run_jobs(&self) -> Result<(), String> {
        loop {
            match self.rt.execute_pending_job() {
                Ok(true) => continue,
                Ok(false) => return Ok(()),
                Err(e) => {
                    let msg = e.0.with(|ctx| {
                        let ex = ctx.catch();
                        format_exception(&ex)
                    });
                    return Err(msg);
                }
            }
        }
    }

    /// Evaluates a script (benchmarks, tests), then runs the renders it queued.
    pub fn eval(&self, code: &str) -> Result<String, String> {
        let out = self.ctx.with(|ctx| -> Result<String, String> {
            let v: Value = ctx.eval(code).catch(&ctx).map_err(|e| js_err(&ctx, e))?;
            Ok(v.as_string()
                .and_then(|s| s.to_string().ok())
                .or_else(|| v.as_number().map(|n| n.to_string()))
                .unwrap_or_default())
        })?;
        self.run_jobs()?;
        Ok(out)
    }

    pub fn mount(&self, tag: &str) -> Result<u32, String> {
        let id = self.eval(&format!("__rs_mount({})", json(tag)))?;
        id.parse().map_err(|_| format!("mount returned {id}"))
    }

    /// A platform event on node `id` (`click`...), then the renders it caused.
    pub fn dispatch(&self, id: u32, event: &str) -> Result<(), String> {
        self.ctx.with(|ctx| -> Result<(), String> {
            let f: Function = ctx
                .globals()
                .get("__rs_dispatch")
                .map_err(|e| e.to_string())?;
            f.call::<_, Value>((id, event))
                .catch(&ctx)
                .map_err(|e| js_err(&ctx, e))?;
            Ok(())
        })?;
        self.run_jobs()
    }

    pub fn commit(&self, measure: &mut dyn TextMeasure) -> Vec<u8> {
        self.engine.borrow_mut().commit(measure)
    }
}

fn format_exception(v: &Value) -> String {
    if let Some(o) = v.as_object() {
        let msg: String = o.get("message").unwrap_or_default();
        let stack: String = o.get("stack").unwrap_or_default();
        return format!("{msg}\n{stack}");
    }
    format!("{v:?}")
}

fn json(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
