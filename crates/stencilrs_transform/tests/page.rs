//! `@Page` and `<Dynamic>` (docs/pages.md): metadata, the code the stencilrs output writes, and the diagnostics.

use stencilrs_transform::{ComponentExport, DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, normalize, transpile};
use stencilrs_transform::meta::Level;

fn opts(export: ComponentExport, page_server: bool) -> TranspileOptions {
    TranspileOptions {
        file: "pages/product.tsx".into(),
        core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
        jsx: Jsx::Classic,
        resolve_imports: false,
        complex_types: false,
        source_map: false,
        transform_as_base_class: false,
        use_define_for_class_fields: true,
        page_server,
        ssr_render: false,
        component_export: export,
        component_metadata: Default::default(),
        emit_styles: true,
    }
}

const PAGE: &str = r#"
import { Component, Prop, h } from '@stencil/core';
import { Page, Dynamic } from '@popcorn245/stencilrs/page';
import { db, stock } from './db';
@Page({ route: '/products/:id', prerender: async () => (await db.ids()).map((id) => ({ id })), fallback: 'blocking' })
@Component({ tag: 'product-page', encapsulation: { type: 'shadow' } })
export class ProductPage {
  @Prop() data: any;
  @Prop() params: any;
  static async load({ params }) { return { product: await db.product(params.id) }; }
  static head = ({ data }) => ({ title: data.product.name });
  render() {
    const p = this.data.product;
    return (
      <main>
        <h1>{p.name}</h1>
        <Dynamic load={(rq) => stock(p.id, rq.cookies.get('region'))} fallback={<span>wait</span>} defer cache={{ ttl: 30 }}>
          {(s) => <stock-badge level={s.level} />}
        </Dynamic>
      </main>
    );
  }
}
"#;

fn errors(src: &str) -> Vec<String> {
    let out = transpile(src, &opts(ComponentExport::Stencilrs, true));
    out.diagnostics.into_iter().filter(|d| d.level == Level::Error).map(|d| d.message).collect()
}

#[test]
fn page_metadata() {
    let out = transpile(PAGE, &opts(ComponentExport::Stencilrs, true));
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
    assert_eq!(out.pages.len(), 1);
    let p = &out.pages[0];
    assert_eq!(p.class_name, "ProductPage");
    assert_eq!(p.tag_name.as_deref(), Some("product-page"));
    assert_eq!(p.route, "/products/:id");
    assert_eq!(p.params.len(), 1);
    assert_eq!(p.params[0].name, "id");
    assert!(p.prerender);
    assert_eq!(p.fallback, "blocking");
    assert_eq!(p.streaming, "in-order");
    assert!(p.has_load && p.has_head && !p.has_guard && !p.has_dynamic_head);
    assert_eq!(p.holes.len(), 1);
    assert!(p.holes[0].defer && p.holes[0].fallback && p.holes[0].cache && !p.holes[0].error);
    // The component metadata is what it is without the page: nothing of @Page in it.
    let json = serde_json::to_string(&out.components).unwrap();
    assert!(!json.contains("route"), "{json}");
}

#[test]
fn server_output_keeps_the_options_and_the_decorator_is_not_applied() {
    let out = transpile(PAGE, &opts(ComponentExport::Stencilrs, true));
    let code = normalize(&out.code).unwrap();
    assert!(code.contains("ProductPage.__page = { route: \"/products/:id\"") || code.contains("ProductPage.__page = {"), "{code}");
    assert!(code.contains("fallback: \"blocking\""), "{code}");
    assert!(!code.contains("__rs_decorate"), "@Page is consumed, not applied: {code}");
    assert!(code.contains("static async load("), "{code}");
    assert!(code.contains("__rs_fc(Dynamic"), "{code}");
    assert!(code.contains("rq.cookies.get"), "the loader is in the server's code: {code}");
}

#[test]
fn browser_output_drops_everything_only_the_server_runs() {
    let out = transpile(PAGE, &opts(ComponentExport::Stencilrs, false));
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
    let code = normalize(&out.code).unwrap();
    assert!(!code.contains("__page"), "{code}");
    assert!(!code.contains("db.ids") && !code.contains("db.product") && !code.contains("stock(p.id"), "server-only code in the browser bundle: {code}");
    assert!(!code.contains("static async load") && !code.contains("static head"), "{code}");
    assert!(code.contains("__rs_fc(Dynamic, {}, [])"), "{code}");
    assert!(code.contains("p.name"), "the static part of render() stays: {code}");
}

#[test]
fn routes() {
    let route = |r: &str| errors(&PAGE.replace("/products/:id", r));
    assert!(route("/").is_empty());
    assert!(route("/a/:id?").is_empty());
    assert!(route("/docs/*rest").is_empty());
    assert!(route("/a/:x/b/:y").is_empty());
    for bad in ["products", "/a//b", "/a/:id?/b", "/a/*rest/b", "/a/:id/:id", "/a/x:id", "/a/:", "/a/:1a"] {
        let e = route(bad);
        assert!(e.iter().any(|m| m.starts_with("RS_PAGE_ROUTE")), "{bad}: {e:?}");
    }
    let e = errors(&PAGE.replace("route: '/products/:id'", "route: `/${x}`"));
    assert!(e.iter().any(|m| m.contains("RS_PAGE_ROUTE") && m.contains("string literal")), "{e:?}");
    let e = errors(&PAGE.replace("route: '/products/:id', ", ""));
    assert!(e.iter().any(|m| m.contains("RS_PAGE_ROUTE") && m.contains("needs a route")), "{e:?}");
}

#[test]
fn options_are_checked() {
    assert!(errors(&PAGE.replace("'blocking'", "'maybe'")).iter().any(|m| m.starts_with("RS_PAGE_OPTION")));
    assert!(errors(&PAGE.replace("fallback: 'blocking'", "streaming: 'sideways'")).iter().any(|m| m.starts_with("RS_PAGE_OPTION")));
    let ooo = transpile(&PAGE.replace("fallback: 'blocking'", "streaming: 'out-of-order'"), &opts(ComponentExport::Stencilrs, true));
    assert_eq!(ooo.pages[0].streaming, "out-of-order");
}

#[test]
fn page_needs_the_stencilrs_runtime_and_a_component() {
    for export in [ComponentExport::CustomElement, ComponentExport::Lazy, ComponentExport::Ssr] {
        let out = transpile(PAGE, &opts(export, true));
        assert!(out.diagnostics.iter().any(|d| d.message.starts_with("RS_PAGE_RUNTIME") && d.level == Level::Error), "{:?}", out.diagnostics);
    }
    let no_component = PAGE.replace("@Component({ tag: 'product-page', encapsulation: { type: 'shadow' } })\n", "");
    assert!(errors(&no_component).iter().any(|m| m.starts_with("RS_PAGE_COMPONENT")));
}

#[test]
fn the_static_part_cannot_read_the_request() {
    let e = errors(&PAGE.replace("static async load({ params })", "static async load({ params, request })"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_STATIC_REQUEST") && m.contains("request")), "{e:?}");
    let e = errors(&PAGE.replace("const p = this.data.product;", "const p = this.data.product; const c = this.request.cookies;"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_STATIC_REQUEST")), "{e:?}");
    // the same names inside a <Dynamic> load are what it is for
    assert!(errors(PAGE).is_empty());
}

#[test]
fn a_hole_reads_data_and_params_of_this_and_nothing_else() {
    let e = errors(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <stock-badge level={this.level} />"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_THIS") && m.contains("this.level")), "{e:?}");
    assert!(errors(&PAGE.replace("level={s.level}", "level={this.data.level + this.params.id}")).is_empty());
}

#[test]
fn dynamic_placement() {
    let in_list = PAGE.replace("<Dynamic load", "{[1, 2].map(() => <Dynamic load").replace("</Dynamic>", "</Dynamic>)}");
    assert!(errors(&in_list).iter().any(|m| m.starts_with("RS_PAGE_DYNAMIC_PLACEMENT") && m.contains("list")), "{:?}", errors(&in_list));
    let nested = PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <Dynamic load={() => 1}>{() => <b/>}</Dynamic>");
    assert!(errors(&nested).iter().any(|m| m.contains("inside another <Dynamic>")), "{:?}", errors(&nested));
    let elsewhere = r#"
        import { Component, h } from '@stencil/core';
        import { Dynamic } from '@popcorn245/stencilrs/page';
        @Component({ tag: 'not-a-page' })
        export class NotAPage { render() { return <div><Dynamic load={() => 1}>{() => <b/>}</Dynamic></div>; } }
    "#;
    assert!(errors(elsewhere).iter().any(|m| m.contains("outside a @Page component")), "{:?}", errors(elsewhere));
    assert!(errors(&PAGE.replace("load={(rq) => stock(p.id, rq.cookies.get('region'))} ", "")).iter().any(|m| m.starts_with("RS_PAGE_DYNAMIC_LOAD")));
}

#[test]
fn a_hole_body_has_no_handlers_refs_or_spreads_on_plain_elements() {
    let e = errors(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <button onClick={() => 1}>x</button>"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_DYNAMIC_LIVE") && m.contains("onClick")), "{e:?}");
    let e = errors(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <i ref={(el) => el}>x</i>"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_DYNAMIC_LIVE")), "{e:?}");
    let e = errors(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <b {...s}>x</b>"));
    assert!(e.iter().any(|m| m.starts_with("RS_PAGE_DYNAMIC_LIVE")), "{e:?}");
    // a component takes props, a spread of them included
    assert!(errors(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <stock-badge {...s} />")).is_empty());
    // an event handler elsewhere in the page is the page's own business
    assert!(errors(&PAGE.replace("<h1>{p.name}</h1>", "<h1 onClick={() => 1}>{p.name}</h1>")).is_empty());
}

#[test]
fn other_modules_and_other_decorators_are_untouched() {
    let src = r#"
        import { Component, h } from '@stencil/core';
        @Component({ tag: 'plain-cmp' })
        export class PlainCmp { render() { return <p>x</p>; } }
    "#;
    let out = transpile(src, &opts(ComponentExport::Stencilrs, true));
    assert!(out.pages.is_empty());
    assert!(out.diagnostics.is_empty(), "{:?}", out.diagnostics);
}

#[test]
fn a_dynamic_lists_the_custom_elements_its_markup_names() {
    let out = transpile(PAGE, &opts(ComponentExport::Stencilrs, true));
    assert!(out.code.contains("\"$tags\": [\"stock-badge\"]"), "{}", out.code);
    // a plain element is not listed; a browser build has no hole to list them in
    let out = transpile(&PAGE.replace("(s) => <stock-badge level={s.level} />", "(s) => <b>{s.level}</b>"), &opts(ComponentExport::Stencilrs, true));
    assert!(!out.code.contains("$tags"), "{}", out.code);
    let out = transpile(PAGE, &opts(ComponentExport::Stencilrs, false));
    assert!(!out.code.contains("$tags"));
}
