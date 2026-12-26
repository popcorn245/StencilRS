//! A circular `typeof` that reaches a @Prop (#434) gives `any`, as TypeScript does after it
//! reports the circularity, instead of recursing until the stack runs out.

use stencilrs_transform::codegen::ComponentExport;
use stencilrs_transform::meta::{Diagnostic, PropType};
use stencilrs_transform::{
    DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, analyze, analyze_with, transpile,
};

const CASES: &[(&str, &str, &str)] = &[
    ("initializer", "let x: typeof y;\nconst y = x;", "p = x"),
    (
        "annotation",
        "let x: typeof y;\nconst y = x;",
        "p: typeof y",
    ),
    (
        "function return",
        "function f(): typeof y { return null as any; }\nconst y = f();",
        "p = y",
    ),
    (
        "arrow return",
        "const f = (): typeof y => null as any;\nconst y = f();",
        "p = y",
    ),
    ("as", "const y = 1 as typeof y;", "p = y"),
    ("keyof", "let x: keyof typeof y;\nconst y = x;", "p = x"),
    ("union", "let x: string | typeof y;\nconst y = x;", "p = x"),
];

fn source(prelude: &str, decl: &str) -> String {
    format!(
        "import {{ Component, Prop, h }} from '@stencil/core';\n{prelude}\n\
         @Component({{ tag: 'my-a' }})\nexport class A {{\n  @Prop() {decl};\n  render() {{ return <div/>; }}\n}}"
    )
}

fn opts(export: ComponentExport, resolve: bool) -> TranspileOptions {
    TranspileOptions {
        file: "a.tsx".into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx: Jsx::Classic,
        resolve_imports: resolve,
        complex_types: resolve,
        source_map: false,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server: false,
        ssr_render: false,
        component_export: export,
        component_metadata: Default::default(),
        emit_styles: true,
    }
}

fn unported(d: &Diagnostic) -> bool {
    d.message.ends_with("is not ported yet.")
}

#[test]
fn circular_typeof_on_a_prop_is_any() {
    for (name, prelude, decl) in CASES {
        let src = source(prelude, decl);
        for result in [
            analyze(&src, "a.tsx"),
            analyze_with(&src, "a.tsx", true, false),
        ] {
            assert!(
                result.diagnostics.is_empty(),
                "{name}: {:?}",
                result.diagnostics
            );
            let prop = &result.components[0].properties[0];
            // `string | any` is `any` too.
            assert_eq!(prop.prop_type, PropType::Any, "{name}");
        }
        // With `complexTypes`, the printed type of a circular `typeof` is left to Stencil.
        let complex = analyze_with(&src, "a.tsx", true, true);
        assert!(
            complex.diagnostics.iter().all(unported),
            "{name}: {:?}",
            complex.diagnostics
        );
    }
}

#[test]
fn circular_typeof_compiles_in_every_output_mode() {
    use ComponentExport::*;
    for (name, prelude, decl) in CASES {
        let src = source(prelude, decl);
        for export in [CustomElement, Module, Lazy, Ssr, Stencilrs] {
            for resolve in [false, true] {
                let out = transpile(&src, &opts(export, resolve));
                assert!(
                    out.diagnostics.iter().all(unported),
                    "{name} {export:?}: {:?}",
                    out.diagnostics
                );
                assert!(out.code.contains("render()"), "{name} {export:?}");
            }
        }
    }
}

#[test]
fn circular_typeof_across_files_is_any() {
    let dir = std::env::temp_dir().join(format!("stencilrs-circular-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("a.ts"),
        "import { y } from './b';\nexport let x: typeof y;\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("b.ts"),
        "import { x } from './a';\nexport const y = x;\n",
    )
    .unwrap();
    let file = dir.join("cmp.tsx").to_string_lossy().replace('\\', "/");
    for decl in ["p = x", "p: typeof x", "p = y"] {
        let src = source("import { x } from './a';\nimport { y } from './b';", decl);
        let result = analyze_with(&src, &file, true, false);
        assert!(
            result.diagnostics.is_empty(),
            "{decl}: {:?}",
            result.diagnostics
        );
        assert_eq!(
            result.components[0].properties[0].prop_type,
            PropType::Any,
            "{decl}"
        );
    }
    std::fs::remove_dir_all(&dir).ok();
}

/// A cycle that branches ends the first time round, not after an exponential walk to the depth
/// limit (40 members took 14 s that way).
#[test]
fn branching_cycle_is_quick() {
    let members = vec!["typeof y"; 40].join(" | ");
    let src = source(&format!("let x: {members};\nconst y = x;"), "p = x");
    let start = std::time::Instant::now();
    let result = analyze(&src, "a.tsx");
    assert_eq!(result.components[0].properties[0].prop_type, PropType::Any);
    assert!(
        start.elapsed() < std::time::Duration::from_secs(2),
        "{:?}",
        start.elapsed()
    );
}
