//! Headless benchmark: the row-list operations through QuickJS, the engine and Taffy, with
//! approximate text measurement and no platform views. Run with `--release`.
//! `cargo run --release --example bench`

use std::time::Instant;
use stencilrs_native::compile::compile;
use stencilrs_native::{App, ApproxText};

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn main() {
    let dir = format!("{}/../demo", env!("CARGO_MANIFEST_DIR"));
    let t = Instant::now();
    let modules: Vec<(String, String)> = ["row-list", "my-counter"]
        .iter()
        .map(|n| {
            (
                n.to_string(),
                compile(
                    n,
                    &std::fs::read_to_string(format!("{dir}/{n}.tsx")).unwrap(),
                )
                .unwrap(),
            )
        })
        .collect();
    let compile_ms = ms(t);
    let runs = 10;
    let mut rows: Vec<(&str, Vec<[f64; 4]>)> = Vec::new();
    let mut record = |name: &'static str, v: [f64; 4]| match rows.iter_mut().find(|r| r.0 == name) {
        Some(r) => r.1.push(v),
        None => rows.push((name, vec![v])),
    };
    for _ in 0..runs {
        let t = Instant::now();
        let app = App::new(&modules).unwrap();
        record("start QuickJS + load modules", [ms(t), 0.0, 0.0, 0.0]);
        let step = |app: &App, js: &str| -> [f64; 4] {
            let t = Instant::now();
            app.eval(js).unwrap();
            let js_ms = ms(t);
            let t = Instant::now();
            let ops = app.commit(&mut ApproxText);
            let commit_ms = ms(t);
            let s = app.engine.borrow().stats;
            [
                js_ms,
                commit_ms,
                s.layout_us as f64 / 1000.0,
                (ops.len() as f64) / 1024.0,
            ]
        };
        record(
            "mount + create 1,000 rows",
            step(&app, "__rs_mount('row-list')"),
        );
        record(
            "select a row",
            step(&app, "__rs_find('row-list').selected = 5"),
        );
        record("swap rows", step(&app, "__rs_find('row-list').swap()"));
        record(
            "update every 10th",
            step(&app, "__rs_find('row-list').updateTenth()"),
        );
        record(
            "remove every 10th",
            step(&app, "__rs_find('row-list').removeTenth()"),
        );
        record(
            "replace 1,000 rows",
            step(&app, "__rs_find('row-list').replace()"),
        );
        record(
            "append 1,000 rows",
            step(&app, "__rs_find('row-list').append()"),
        );
    }
    // Where select's JS time goes: render() alone versus render + diff.
    let app = App::new(&modules).unwrap();
    app.eval("__rs_mount('row-list')").unwrap();
    app.commit(&mut ApproxText);
    let r = app
        .eval("const el = __rs_find('row-list'); let t0 = Date.now(); for (let i = 0; i < 20; i++) el.render(); let a = (Date.now() - t0) / 20; t0 = Date.now(); for (let i = 0; i < 20; i++) el.__render(); let b = (Date.now() - t0) / 20; `render() ${a} ms, render + diff ${b} ms`")
        .unwrap();
    println!("select, JS split: {r}");
    println!("compile 2 components (stencilrs transform): {compile_ms:.1} ms, once\n");
    println!("median of {runs} runs, ms           |    JS | commit | (layout) | ops KiB");
    println!("------------------------------------|-------|--------|----------|--------");
    for (name, v) in rows {
        let med = |i: usize| {
            let mut c: Vec<f64> = v.iter().map(|x| x[i]).collect();
            c.sort_by(|a, b| a.partial_cmp(b).unwrap());
            c[c.len() / 2]
        };
        println!(
            "{name:<36}| {:>5.2} | {:>6.2} | {:>8.2} | {:>6.1}",
            med(0),
            med(1),
            med(2),
            med(3)
        );
    }
}

#[allow(dead_code)]
fn profile() {}
