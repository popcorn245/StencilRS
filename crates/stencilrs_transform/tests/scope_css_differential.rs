//! Differential test of the byte-level `scope_css` against the regex version it replaced
//! (StencilRS 4fc8dc8, kept in `support/regex_scope_css.rs` for this test only): random inputs
//! built from the atoms StencilRS's parity/scope-css.mjs uses, plus noise from its noise atoms,
//! plus a mix of everything with extra syntax. `DIFF_N` sets the cases per generator
//! (default 20000); `DIFF_SEED` the seed.

#[allow(dead_code)]
#[path = "support/regex_scope_css.rs"]
mod regex_scope_css;

use regex_scope_css::scope_css as original;

fn ported(css: &[u8], scope: &[u8], comment: bool) -> Result<Vec<u8>, ()> {
    let css = std::str::from_utf8(css).unwrap();
    let scope = std::str::from_utf8(scope).unwrap();
    stencilrs_transform::scope_css::scope_css(css, scope, comment)
        .map(String::into_bytes)
        .map_err(drop)
}

/// mulberry32, as in parity/scope-css.mjs.
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let s = self.0;
        let mut t = (s ^ (s >> 15)).wrapping_mul(1 | s);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
    fn pick<'a>(&mut self, xs: &[&'a str]) -> &'a str {
        xs[(self.next() * xs.len() as f64) as usize]
    }
    fn below(&mut self, n: f64) -> usize {
        (self.next() * n) as usize
    }
}

const COMPOUNDS: &[&str] = &[
    "a", "div", ".b", "#c", "*", "p.x", "span[dir]", "[href$='.pdf']", "[data-x=\"a b\"]",
    "[part~=\"p\"]", ":host", ":host(.on)", ":host([open])", ":host(:hover)", ":host(.a, .b)",
    ":HOST", ":host-context(.dark)", ":host-context([dir=rtl])", "::slotted(span)",
    "::slotted(*)", "::slotted(.a.b)", "::slotted()", "li:nth-child(2n + 1)", ":nth-of-type(odd)",
    ":is(a b)", ":not(.x, .y)", ":where(.w)", "a:hover", "b::before", "x::part(label)",
    "y::part(a b):hover", "::part(icon)", "ä", "\u{017f}", "\u{212a}", ".\\31 0", "a\\:b",
    "sc-my-cmp", "sc-my-cmp.k", "sc-a.b", "sc-aXb", "sc-xx", "a.k", "__ph-9__", "$&", "u$'v",
    ":hostname", "::shadow", "::content", ">*",
];
const COMBINATORS: &[&str] = &[
    " ", " ", ">", " > ", "+", " ~ ", "~", "\n", "\r\n", "\r", "\u{2028}", "\t", "\u{00a0}",
    "\u{feff}", "  ",
];
const NOISE: &[&str] = &[
    "a", "b", ":", "::", "\\", " ", " ", "\n", " ", ";", "{", "}", "{%BLOCK%", "%BLOCK%",
    "-shadowcsshost", ":host", "[", "]", ">", "~", "+", ",", "__ph-1__", "__part-0__", "[is=x]",
    ":nth-child(2)", "part~=\"a\"",
];
/// Extra syntax for the mixed generator: the literals the matchers look for, and their edges.
const EXTRA: &[&str] = &[
    "(", ")", "((", "))", "@supports selector(", "@supports  selector (", "@media x", "@layer",
    "@keyframes k", "/*", "*/", "/*# sourceURL=a */", "/*# sourceMappingURL=", "*", "> *",
    ">\t*\t", " * ", "-shadowcsshost-no-combinator", "-SHADOWCSSHOST", "-shadowcsscontext",
    "-shadowcssslotted", ":host-context", "::slotted", "::part(", "::part( )", "::part()", ".",
    "'", "\"", "=", "__supports_0__", "__part-", "__ph-", "/*!@___0___*/", "___", "\u{2029}",
    "\u{3000}", "\u{205f}", "x", "sc-my-cmp", ":host(", ":host()", ",", "{}", "}{",
];
const SCOPES: &[&str] = &["sc-my-cmp", "sc-my-cmp", "sc-my-cmp-ios", "a", "sc-a.b", "sc-x+"];

fn selector(r: &mut Rng) -> String {
    let mut s = r.pick(COMPOUNDS).to_string();
    let mut n = r.below(3.0);
    while n > 0 {
        s += r.pick(COMBINATORS);
        s += r.pick(COMPOUNDS);
        n -= 1;
    }
    s
}

fn selector_list(r: &mut Rng) -> String {
    let mut s = selector(r);
    let mut n = r.below(2.5);
    while n > 0 {
        s += r.pick(&[",", ", ", ",\n", " ,"]);
        s += &selector(r);
        n -= 1;
    }
    s
}

fn decls(r: &mut Rng) -> &'static str {
    r.pick(&["color: red;", "margin:0", "content: \"}{\"", "--v: a;b: c", ""])
}

fn rule(r: &mut Rng, depth: u32) -> String {
    let x = r.next();
    if depth < 2 && x < 0.12 {
        return format!("@media (min-width: 1px) {{{}}}", rules(r, depth + 1));
    }
    if depth < 2 && x < 0.18 {
        let c = r.pick(COMPOUNDS);
        return format!("@supports selector({c}) {{{}}}", rules(r, depth + 1));
    }
    if depth < 2 && x < 0.22 {
        return format!("@layer base {{{}}}", rules(r, depth + 1));
    }
    if x < 0.25 {
        return "@keyframes spin { from { a: b } to { c: d } }".into();
    }
    if x < 0.27 {
        return "@import url(\"x.css\");".into();
    }
    if x < 0.3 {
        return "/* a comment */".into();
    }
    if x < 0.31 {
        return "/*# sourceMappingURL=x.css.map */".into();
    }
    let sl = selector_list(r);
    let sp = r.pick(&[" ", "", "\n"]);
    format!("{sl}{sp}{{{}}}", decls(r))
}

fn rules(r: &mut Rng, depth: u32) -> String {
    let n = 1 + r.below(4.0);
    let mut out = Vec::new();
    for _ in 0..n {
        out.push(rule(r, depth));
    }
    let sep = r.pick(&["", "\n", " "]);
    out.join(sep)
}

fn noise(r: &mut Rng, atoms: &[&[&str]]) -> String {
    let mut s = String::new();
    let mut n = 1 + r.below(14.0);
    while n > 0 {
        let set = atoms[r.below(atoms.len() as f64)];
        s += r.pick(set);
        n -= 1;
    }
    s
}

/// Inputs aimed at the places where the control merges or skips what the original does in
/// separate passes (and the slow fallbacks it keeps for them).
const TARGETED: &[&str] = &[
    "__supports_0__ {} @supports selector(:host) { :host {} }",
    "@supports selector(__supports_1__) {} @supports selector(:host) {}",
    "@supports  selector ( :host ) { a {} } :host {}",
    ":host-context:host-context {} :host:host {} ::slotted::slotted {}",
    ":host-contextual {} :host-context:host {}",
    "a{} /*!@___0___ b{} c{}",
    "___1___ {} b {}",
    "a{ :host( ) }b{}c{}",
    "a{:host-context(.x) }b{}",
    "x/*!@___1___{}y{}",
    "*!@___1___*/ {} b {}",
    "}{%BLOCK%} a {}",
    "}a{%BLOCK%} b{c} d{e}",
    "}@media x{%BLOCK%} a{}",
    "{color:red} a{}",
    "a{",
    "a{b{c}",
    "> * -shadowcsshost-no-combinator.x {}",
    "a > *\t\t{} b > *  \t{}",
    ":host(-shadowcss)context {}",
    "::slotted(::sha)dow {}",
    ":host(:host) {} :host-context(:host) {}",
    "a ::slotted(span) {} a ::slotted(span) {}",
    "a, ::slotted(b) {} c ::slotted(d), e {}",
    "x::part( ) {} y::part(  ) {} z::part() {} w::part(a  b ):hover.x {}",
    "a::part(x)::part(y) {}",
    "/*# sourceURL=a */ /* /*# sourceMappingURL=b */ */ a {}",
    "/*#sourceURL=*/ a {} */",
    "/* unterminated",
    "a[part~=\"__ph-0__\"] {} b[a [part~='x'] c] {}",
    ":nth-child(2 of [a]) {} :nth-x() {}",
    "sc-my-cmp {} sc-my-cmp.k {} a\nsc-my-cmp {}",
    "sc-xxx {} sc-x\n{} sc-xy {}",
    "a  ,  b {} a,b {}",
    "@media x { a ::part(b) {} }",
];

#[test]
fn matches_the_original_on_targeted_inputs() {
    let mut failed = 0;
    for css in TARGETED {
        for scope in SCOPES {
            for comment in [false, true] {
                let want = original(css, scope, comment).map(String::into_bytes).ok();
                let got =
                    ported(css.as_bytes(), scope.as_bytes(), comment).ok();
                if want != got {
                    failed += 1;
                    eprintln!("✗ {css:?} ({scope}, comment={comment})");
                    eprintln!("  original: {:?}", want.map(|v| String::from_utf8_lossy(&v).into_owned()));
                    eprintln!("  control:  {:?}", got.map(|v| String::from_utf8_lossy(&v).into_owned()));
                }
            }
        }
    }
    assert_eq!(failed, 0);
}

#[test]
fn matches_the_original() {
    let n: usize = std::env::var("DIFF_N").ok().and_then(|v| v.parse().ok()).unwrap_or(20_000);
    let seed: u32 = std::env::var("DIFF_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(0xc0ffee);
    let mut r = Rng(seed);
    let mut failures = Vec::new();
    let mut total = 0usize;
    for g in 0..3 {
        for _ in 0..n {
            let css = match g {
                0 => rules(&mut r, 0),
                1 => noise(&mut r, &[NOISE]),
                _ => noise(&mut r, &[NOISE, EXTRA, COMPOUNDS, COMBINATORS]),
            };
            let scope = r.pick(SCOPES);
            let comment = r.next() < 0.3;
            total += 1;
            let want = original(&css, scope, comment).map(String::into_bytes).ok();
            let got = ported(css.as_bytes(), scope.as_bytes(), comment).ok();
            if want != got {
                failures.push((css, scope, comment, want, got));
            }
        }
    }
    for (css, scope, comment, want, got) in failures.iter().take(10) {
        eprintln!("✗ {css:?} ({scope}, comment={comment})");
        eprintln!("  original: {:?}", want.as_ref().map(|v| String::from_utf8_lossy(v).into_owned()));
        eprintln!("  control:  {:?}", got.as_ref().map(|v| String::from_utf8_lossy(v).into_owned()));
    }
    eprintln!("differential: {}/{} identical", total - failures.len(), total);
    assert!(failures.is_empty(), "{} mismatches", failures.len());
}
