//! Code generation for the customelement, module and lazy outputs. Exact parity against Stencil v5 is checked by
//! `parity/` (all fixtures); these cover the shape of the output.

use stencilrs_transform::{
    ComponentExport, DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, normalize, transpile,
};

fn run(src: &str, jsx: Jsx) -> String {
    run_as(src, jsx, ComponentExport::CustomElement)
}

fn run_as(src: &str, jsx: Jsx, component_export: ComponentExport) -> String {
    let opts = TranspileOptions {
        file: "cmp/cmp-a.tsx".into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx,
        resolve_imports: false,
        complex_types: false,
        source_map: false,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server: true,
        ssr_render: false,
        component_export,
        component_metadata: Default::default(),
        emit_styles: true,
    };
    let out = transpile(src, &opts);
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
    normalize(&out.code).expect("valid JS")
}

#[test]
fn component_becomes_a_custom_element() {
    let code = run(
        r#"
        import { Component, Prop, State, Event, EventEmitter, Element, Watch, h } from '@stencil/core';
        @Component({ tag: 'cmp-a', styleUrl: 'cmp-a.css', encapsulation: { type: 'shadow' } })
        export class CmpA {
            @Element() el: HTMLElement;
            @Prop({ reflect: true }) firstName: string = 'x';
            @State() open = false;
            @Event() changed: EventEmitter<string>;
            @Watch('firstName') onName() {}
            render() { return <div class="a">{this.firstName}</div>; }
        }
        "#,
        Jsx::Classic,
    );
    for expected in [
        r#"import { createEvent as __stencil_createEvent, transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";"#,
        r#"import { h } from "@stencil/core/runtime/client/standalone";"#,
        r#"import CmpAStyle0 from "./cmp/cmp-a.css?tag=cmp-a&encapsulation=shadow";"#,
        "const CmpA = class extends HTMLElement {",
        "this.__attachShadow();",
        r#"this.changed = __stencil_createEvent(this, "changed", 7);"#,
        "get el() {",
        r#"firstName = "x";"#,
        r#"h("div", {"#,
        r#"key: "0","#,
        "static get watchers() {",
        "static get style() {",
        "__stencil_defineCustomElement(CmpA, [",
    ] {
        assert!(code.contains(expected), "missing `{expected}` in:\n{code}");
    }
    assert!(!code.contains("@Prop"), "decorators left in:\n{code}");
    assert!(!code.contains(": string"), "types left in:\n{code}");
}

#[test]
fn automatic_runtime_and_keys() {
    let code = run(
        r#"
        import { Component, Host } from '@stencil/core';
        @Component({ tag: 'cmp-a' })
        export class CmpA {
            items: string[] = [];
            render() { return <Host><ul>{this.items.map((i) => <li>{i}</li>)}</ul></Host>; }
        }
        "#,
        Jsx::Automatic {
            import_source: "@stencil/core".into(),
        },
    );
    assert!(
        code.contains(r#"import { jsx as _jsx } from "@stencil/core/jsx-runtime";"#),
        "{code}"
    );
    // Elements inside a call (the map callback) get no key.
    assert!(code.contains(r#"_jsx("li", { children: i })"#), "{code}");
    assert!(
        code.contains(r#"}, "1")"#) && code.contains(r#"}, "0")"#),
        "{code}"
    );
}

#[test]
fn plain_component_has_no_runtime_proxy() {
    let code = run(
        "import { Component } from '@stencil/core';\n@Component({ tag: 'cmp-a' })\nexport class CmpA { render() { return 'hello'; } }",
        Jsx::Classic,
    );
    assert!(
        code.contains(r#"customElements.define(__stencil_transformTag("cmp-a"), CmpA);"#),
        "{code}"
    );
    assert!(code.contains("this.textContent = this.render();"), "{code}");
    assert!(code.contains(r#"static get is() {"#), "{code}");
    assert!(!code.contains("__registerHost"), "{code}");
}

const LAZY_SOURCE: &str = r#"
    import { Component, Prop, Event, EventEmitter, Element, h } from '@stencil/core';
    @Component({ tag: 'cmp-a', styleUrl: 'cmp-a.css' })
    export class CmpA {
        @Element() el: HTMLElement;
        @Prop() name: string;
        @Event() changed: EventEmitter<string>;
        render() { return <div>{this.name}</div>; }
    }
"#;

#[test]
fn module_output_keeps_the_export_and_proxies_the_class() {
    let code = run_as(LAZY_SOURCE, Jsx::Classic, ComponentExport::Module);
    for expected in [
        r#"import { createEvent as __stencil_createEvent, proxyCustomElement as __stencil_proxyCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";"#,
        "export const CmpA = class extends HTMLElement {",
        "__stencil_proxyCustomElement(CmpA, [",
    ] {
        assert!(code.contains(expected), "missing `{expected}` in:\n{code}");
    }
    assert!(
        !code.contains("defineCustomElement"),
        "defined, not just proxied:\n{code}"
    );
}

#[test]
fn lazy_output_registers_the_instance_with_its_host() {
    let code = run_as(LAZY_SOURCE, Jsx::Classic, ComponentExport::Lazy);
    for expected in [
        r#"import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent, getElement as __stencil_getElement } from "@stencil/core/runtime/client/standalone";"#,
        "export const CmpA = class {",
        "constructor(hostRef) {",
        "__stencil_registerInstance(this, hostRef);",
        r#"this.changed = __stencil_createEvent(this, "changed", 7);"#,
        "get el() {\n\t\treturn __stencil_getElement(this);",
        "CmpA.style = CmpAStyle0();",
    ] {
        assert!(code.contains(expected), "missing `{expected}` in:\n{code}");
    }
    for unexpected in [
        "HTMLElement",
        "defineCustomElement",
        "proxyCustomElement",
        "static get style",
    ] {
        assert!(
            !code.contains(unexpected),
            "`{unexpected}` in lazy output:\n{code}"
        );
    }
}

fn lazy_base(source: &str, complex_types: bool) -> stencilrs_transform::TranspileResult {
    let opts = TranspileOptions {
        file: "cmp/base.ts".into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx: Jsx::Classic,
        resolve_imports: false,
        complex_types,
        source_map: false,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server: true,
        ssr_render: false,
        component_export: ComponentExport::Lazy,
        component_metadata: Default::default(),
        emit_styles: true,
    };
    transpile(source, &opts)
}

#[test]
fn lazy_output_keeps_the_static_getters_of_decorated_base_classes() {
    let out = lazy_base(
        "import { Prop } from '@stencil/core';\nexport class Base { @Prop() a = 1; }",
        true,
    );
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
    assert!(out.code.contains("static get properties()"), "{}", out.code);
    assert!(out.code.contains("\"complexType\""), "{}", out.code);
}

#[test]
fn lazy_output_leaves_base_class_members_it_cannot_type_to_stencil() {
    let source =
        "import { Prop } from '@stencil/core';\nexport class Base { @Prop() a: typeof Math; }";
    let out = lazy_base(source, true);
    assert!(out.code.is_empty());
    assert!(
        out.diagnostics
            .iter()
            .any(|d| d.message.starts_with("stencilrs:")),
        "{:?}",
        out.diagnostics
    );
    // Computed names and watch options are not in the metadata.
    let out = lazy_base(
        "import { Prop } from '@stencil/core';\nconst k = 'a';\nexport class Base { @Prop() [k] = 1; }",
        true,
    );
    assert!(
        out.diagnostics
            .iter()
            .any(|d| d.message.starts_with("stencilrs:")),
        "{:?}",
        out.diagnostics
    );
}

#[test]
fn global_styles_stay_as_static_getters() {
    let code = run(
        r#"
        import { Component, h } from '@stencil/core';
        @Component({ tag: 'cmp-a', globalStyleUrl: './g.css', globalStyle: '  a { color: red }  ' })
        export class CmpA {
            render() { return <div>x</div>; }
        }
        "#,
        Jsx::Classic,
    );
    assert!(
        code.contains("static get originalGlobalStyleUrl()") && code.contains(r#""./g.css""#),
        "{code}"
    );
    assert!(
        code.contains("static get globalStyle()") && code.contains(r#""a { color: red }""#),
        "{code}"
    );
    assert!(!code.contains("static get style()"), "{code}");
}

#[test]
fn per_mode_style_urls() {
    let code = run(
        r#"
        import { Component } from '@stencil/core';
        @Component({ tag: 'cmp-a', styleUrls: { ios: ['a.ios.css', 'b.ios.css'], md: 'a.md.css' } })
        export class CmpA {}
        "#,
        Jsx::Classic,
    );
    for expected in [
        r#"import CmpAIosStyle0 from "./cmp/a.ios.css?tag=cmp-a&mode=ios";"#,
        r#"import CmpAIosStyle1 from "./cmp/b.ios.css?tag=cmp-a&mode=ios";"#,
        r#"import CmpAMdStyle0 from "./cmp/a.md.css?tag=cmp-a&mode=md";"#,
        "ios: CmpAIosStyle0() + CmpAIosStyle1(),",
        "md: CmpAMdStyle0()",
    ] {
        assert!(code.contains(expected), "missing `{expected}` in:\n{code}");
    }
}

/// The source text a map sends the first occurrence of `needle` in the output to.
fn mapped_source<'a>(src: &'a str, needle: &str) -> &'a str {
    let opts = TranspileOptions {
        file: "cmp/cmp-a.tsx".into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx: Jsx::Classic,
        resolve_imports: false,
        complex_types: false,
        source_map: true,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server: true,
        ssr_render: false,
        component_export: Default::default(),
        component_metadata: Default::default(),
        emit_styles: true,
    };
    let out = transpile(src, &opts);
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
    let json = out.map.as_deref().expect("a source map");
    let map = oxc_sourcemap::SourceMap::from_json_string(json).expect("valid map");
    let line = out
        .code
        .lines()
        .position(|l| l.trim_start().starts_with(needle))
        .unwrap_or_else(|| panic!("`{needle}` not in\n{}", out.code));
    let col = out.code.lines().nth(line).unwrap().find(needle).unwrap();
    let token = map
        .get_tokens()
        .find(|t| t.get_dst_line() as usize == line && t.get_dst_col() as usize == col)
        .expect("a mapping");
    let at = src
        .lines()
        .take(token.get_src_line() as usize)
        .map(|l| l.len() + 1)
        .sum::<usize>()
        + token.get_src_col() as usize;
    &src[at..]
}

#[test]
fn source_map_anchors_members_after_their_modifiers() {
    let src = "\
import { Component, h } from '@stencil/core';
@Component({ tag: 'cmp-a' })
export class CmpA {
    private foo() {}
    protected static async bar() {}
    public override get baz() { return 1; }
    private readonly qux = 1;
    private handler = () => {};
    render() { return <div />; }
}
";
    for name in ["foo", "static async bar", "get baz", "qux", "handler"] {
        let at = mapped_source(src, name);
        assert!(
            at.starts_with(name),
            "`{name}` maps to `{}`",
            &at[..at.len().min(30)]
        );
    }
}
