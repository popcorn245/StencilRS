//! End to end: compile the demo components, run them in QuickJS, commit, read the ops.

use stencilrs_native::compile::compile;
use stencilrs_native::{App, ApproxText, ops};

fn app(files: &[&str]) -> App {
    let modules: Vec<(String, String)> = files
        .iter()
        .map(|f| {
            let path = format!("{}/../demo/{f}", env!("CARGO_MANIFEST_DIR"));
            let src = std::fs::read_to_string(&path).unwrap();
            (
                f.trim_end_matches(".tsx").to_owned(),
                compile(f, &src).unwrap(),
            )
        })
        .collect();
    App::new(&modules).unwrap()
}

fn commit(app: &App) -> Vec<String> {
    ops::decode(&app.commit(&mut ApproxText))
}

#[test]
fn counter_renders_and_updates() {
    let app = app(&["my-counter.tsx"]);
    app.mount("my-counter").unwrap();
    let first = commit(&app);
    let mut dump = String::new();
    app.engine.borrow().dump(1, 0, &mut dump);
    println!("{dump}");
    assert!(
        first
            .iter()
            .any(|o| o == "text 7 \"0\"" || o.ends_with("\"0\"")),
        "{first:#?}"
    );
    assert!(
        first.iter().any(|o| o.ends_with("\"Add 1\"")),
        "one run for `Add {{step}}`: {first:#?}"
    );
    assert!(
        first
            .iter()
            .any(|o| o.starts_with("listen") && o.ends_with("click"))
    );
    // The host's :host rule: flex column, 24px padding.
    let span = app.engine.borrow().query("span", "count")[0];
    let f = app.engine.borrow().frame(span);
    assert_eq!((f[0], f[1]), (0.0, 0.0), "span at the top left of .box");
    let box_ = app.engine.borrow().query("div", "box")[0];
    assert_eq!(app.engine.borrow().frame(box_)[0], 24.0);

    let button = app.engine.borrow().query("button", "")[0];
    app.dispatch(button, "click").unwrap();
    app.dispatch(button, "click").unwrap();
    let second = commit(&app);
    println!("{second:#?}");
    assert!(second.iter().any(|o| o.ends_with("\"2\"")));
    assert!(
        !second.iter().any(|o| o.starts_with("create")),
        "an update creates nothing: {second:#?}"
    );
}

#[test]
fn keyed_list_swap_moves_two_rows() {
    let app = app(&["row-list.tsx"]);
    app.mount("row-list").unwrap();
    let first = commit(&app);
    let rows = app.engine.borrow().query("div", "row");
    assert_eq!(rows.len(), 1000);
    let creates = first.iter().filter(|o| o.starts_with("create")).count();
    println!("first commit: {} ops, {creates} creates", first.len());
    let scroll = first
        .iter()
        .find(|o| o.ends_with(" scroll"))
        .expect("a scroll view for .list");
    println!("{scroll}");

    let (a, b) = (rows[1], rows[998]);
    let fa = app.engine.borrow().frame(a);
    let fb = app.engine.borrow().frame(b);
    app.eval("__rs_find('row-list').swap()").unwrap();
    let ops = commit(&app);
    println!("{ops:#?}");
    assert_eq!(app.engine.borrow().frame(a)[1], fb[1]);
    assert_eq!(app.engine.borrow().frame(b)[1], fa[1]);
    assert!(
        ops.iter().all(|o| o.starts_with("frame")),
        "a swap only moves frames: {ops:#?}"
    );
    assert_eq!(ops.len(), 2);

    // Select a row: one repaint.
    let row = app.engine.borrow().query("div", "row")[5];
    app.dispatch(row + 2, "click").unwrap(); // the id span's text bubbles to the row
    let ops = commit(&app);
    assert!(
        ops.iter()
            .any(|o| o.starts_with(&format!("paint {row} bg=ffdbe7ff"))),
        "{ops:#?}"
    );

    app.eval("__rs_find('row-list').removeTenth()").unwrap();
    let ops = commit(&app);
    assert_eq!(
        ops.iter().filter(|o| o.starts_with("destroy")).count(),
        100 * 5
    );
    assert_eq!(app.engine.borrow().query("div", "row").len(), 900);
}
