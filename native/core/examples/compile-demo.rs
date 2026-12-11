//! Compiles native/demo/*.tsx for the native runtime into a folder (the Android app's assets).
//! `cargo run --example compile-demo -- <out dir>`

use stencilrs_native::compile::compile;

fn main() {
    let out = std::env::args()
        .nth(1)
        .expect("usage: compile-demo <out dir>");
    std::fs::create_dir_all(&out).unwrap();
    let dir = format!("{}/../demo", env!("CARGO_MANIFEST_DIR"));
    for e in std::fs::read_dir(&dir).unwrap() {
        let path = e.unwrap().path();
        if path.extension().is_some_and(|x| x == "tsx") {
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            let code = compile(
                &path.to_string_lossy(),
                &std::fs::read_to_string(&path).unwrap(),
            )
            .unwrap_or_else(|e| panic!("{e}"));
            std::fs::write(format!("{out}/{name}.js"), code).unwrap();
            println!("{name}.js");
        }
    }
}
