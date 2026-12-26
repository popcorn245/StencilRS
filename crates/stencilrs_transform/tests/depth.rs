//! Deeply nested input (#431): a diagnostic instead of a stack overflow, and deep-but-allowed
//! input still compiles. Test threads have 2 MiB of stack, so these also cover the larger stack
//! the guard switches to.

use std::collections::HashMap;

use stencilrs_transform::meta::Level;
use stencilrs_transform::{
    DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, analyze, fold_build_flags,
    transpile,
};

fn opts(file: &str) -> TranspileOptions {
    TranspileOptions {
        file: file.into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx: Jsx::Classic,
        resolve_imports: false,
        complex_types: false,
        source_map: true,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server: false,
        ssr_render: false,
        component_export: Default::default(),
        component_metadata: Default::default(),
        emit_styles: true,
    }
}

fn nested(n: usize) -> Vec<(&'static str, String)> {
    vec![
        ("parens", format!("export const x = {}1{};", "(".repeat(n), ")".repeat(n))),
        ("type", format!("export type T = {}A{};", "(".repeat(n), ")".repeat(n))),
        ("new", format!("export const x = {}X;", "new ".repeat(n))),
        ("decorators", format!("{}d class C {{}}", "@".repeat(n))),
        ("not", format!("export const x = {}1;", "!".repeat(n))),
        ("chain", format!("export const x = 1{};", "+1".repeat(n))),
        ("members", format!("export const x = a{};", ".b".repeat(n))),
        ("calls", format!("export const x = a{};", ".b()".repeat(n))),
        ("ternaries", format!("export const x = {}0;", "a ? 1 : ".repeat(n))),
        ("template", format!("export const x = {}1{};", "`${".repeat(n), "}`".repeat(n))),
    ]
}

fn too_deep(diagnostics: &[stencilrs_transform::meta::Diagnostic], file: &str) -> bool {
    diagnostics.iter().any(|d| {
        d.level == Level::Error && d.message.contains("nested too deeply") && d.message.contains(file)
    })
}

#[test]
fn a_million_levels_is_a_diagnostic_naming_the_file() {
    for (name, src) in nested(1_000_000) {
        let file = format!("{name}.tsx");
        let t = transpile(&src, &opts(&file));
        assert!(too_deep(&t.diagnostics, &file), "transpile {name}: {:?}", t.diagnostics);
        assert_eq!(t.code, src, "transpile {name} returns the source as it came in");
        let a = analyze(&src, &file);
        assert!(too_deep(&a.diagnostics, &file), "analyze {name}");
    }
    let flags = HashMap::from([("isDev".to_owned(), false)]);
    let src = format!(
        "import {{ Build }} from '@stencil/core';\nexport const x = Build.isDev && {}1{};",
        "(".repeat(1_000_000),
        ")".repeat(1_000_000)
    );
    assert_eq!(fold_build_flags(&src, "deep.ts", &flags), None);
}

#[test]
fn deep_but_allowed_input_compiles() {
    // Past what a 2 MiB thread, or Node's 8 MiB main thread, could take before.
    for (name, src) in nested(20_000) {
        let file = format!("{name}.tsx");
        let t = transpile(&src, &opts(&file));
        assert!(!too_deep(&t.diagnostics, &file), "transpile {name}: {:?}", t.diagnostics);
        let a = analyze(&src, &file);
        assert!(!too_deep(&a.diagnostics, &file), "analyze {name}");
    }
    let flags = HashMap::from([("isDev".to_owned(), false)]);
    let src = format!(
        "import {{ Build }} from '@stencil/core';\nexport const x = Build.isDev && {}1{};",
        "(".repeat(20_000),
        ")".repeat(20_000)
    );
    assert!(fold_build_flags(&src, "deep.ts", &flags).is_some());
}

/// A module read through an import gets the stack its own nesting needs: it can be far deeper
/// than the file being compiled. Before, it was skipped (the prop came out `any`), and once read,
/// its nested summary overflowed the stack when dropped.
#[test]
fn deeply_nested_imports_are_read() {
    let dir = std::env::temp_dir().join(format!("stencilrs-deep-import-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let n = 20_000;
    std::fs::write(
        dir.join("c.ts"),
        format!("export const C = {}1{};\nexport const K = {{ a: 'x' }};\n", "{a:".repeat(n), "}".repeat(n)),
    )
    .unwrap();
    let file = dir.join("cmp.tsx").to_string_lossy().replace('\\', "/");
    let src = "import { Component, Prop, h } from '@stencil/core';\nimport { C, K } from './c';\n\
               @Component({ tag: 'my-a' })\nexport class A {\n  @Prop() p = C;\n  @Prop() q = K.a;\n  render() { return <div/>; }\n}";
    for complex in [false, true] {
        let a = stencilrs_transform::analyze_with(src, &file, true, complex);
        let props = &a.components[0].properties;
        assert_eq!(props[0].prop_type, stencilrs_transform::meta::PropType::Unknown, "{complex}");
        assert_eq!(props[1].prop_type, stencilrs_transform::meta::PropType::String, "{complex}");
        let mut o = opts(&file);
        o.resolve_imports = true;
        o.complex_types = complex;
        let t = transpile(src, &o);
        assert!(t.code.contains("my-a"), "{complex}");
    }
    std::fs::remove_dir_all(&dir).ok();
}
