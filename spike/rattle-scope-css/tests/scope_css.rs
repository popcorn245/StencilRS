//! StencilRS's tests/scope_css.rs (expectations from Stencil v5's own `scopeCss`), plus a few
//! quirk cases.

use scope_css_control::{scope_css, scope_id};

fn scope(css: &str, id: &str) -> String {
    String::from_utf8(scope_css(css.as_bytes(), id.as_bytes(), false).unwrap()).unwrap()
}

#[test]
fn scopes_every_rule() {
    assert_eq!(
        scope("one {color: red;}two {color: red;}", "a"),
        "one.a {color: red;}two.a {color: red;}"
    );
}

#[test]
fn comments_the_original_selector_for_the_runtime() {
    assert_eq!(
        scope_css(b"div {}", b"sc-ion-tag", true).unwrap(),
        b"/*!@div*/div.sc-ion-tag {}"
    );
}

#[test]
fn host_and_slotted() {
    assert_eq!(
        scope(
            ":host { display: block; } :host(.on) ::slotted(span) {}",
            "sc-cmp"
        ),
        ".sc-cmp-h { display: block; } .sc-cmp-h.on.sc-cmp-s > span, .sc-cmp-h.on .sc-cmp-s > span {}"
    );
}

#[test]
fn host_context_and_part() {
    assert_eq!(
        scope(":host-context(.dark) a, x::part(label) {}", "sc-cmp"),
        r#".dark.sc-cmp-h a.sc-cmp, .dark .sc-cmp-h a.sc-cmp, x.sc-cmp::part(label), x.sc-cmp [part~="label"] {}"#
    );
}

#[test]
fn at_rules() {
    assert_eq!(
        scope(
            "@media (min-width: 1px) { .a > b {} } @keyframes k { from {} }",
            "sc-cmp"
        ),
        "@media (min-width: 1px) { .a.sc-cmp > b.sc-cmp {} } @keyframes k { from {} }"
    );
    assert_eq!(
        scope("@supports selector(:host) { :host { a: b } }", "sc-cmp"),
        "@supports selector(:host) { .sc-cmp-h { a: b } }"
    );
}

#[test]
fn scope_ids() {
    assert_eq!(scope_id(b"my-cmp", None), b"sc-my-cmp");
    assert_eq!(scope_id(b"my-cmp", Some(b"$")), b"sc-my-cmp");
    assert_eq!(scope_id(b"my-cmp", Some(b"ios")), b"sc-my-cmp-ios");
}

#[test]
fn stray_block_in_a_scopable_at_rule_errors() {
    assert!(scope_css(b"}@media x{%BLOCK%", b"sc-a", false).is_err());
}

#[test]
fn source_map_comment_moves_to_the_end() {
    assert_eq!(
        scope("/*# sourceMappingURL=x.css.map */ a {}", "sc-a"),
        "a.sc-a {}\n/*# sourceMappingURL=x.css.map */"
    );
}
