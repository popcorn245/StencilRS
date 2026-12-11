//! Renders a component's mount ops as absolutely positioned HTML boxes: a way to look at what
//! the native views would show without a device. `cargo run --example preview -- row-list out.html`

use std::collections::HashMap;
use stencilrs_native::compile::compile;
use stencilrs_native::{App, ApproxText};

#[derive(Default, Clone)]
struct V {
    kind: u8,
    parent: u32,
    frame: [f32; 4],
    bg: u32,
    color: u32,
    font: f32,
    weight: u16,
    radius: f32,
    border: f32,
    border_color: u32,
    text: String,
}

fn css(c: u32) -> String {
    format!(
        "rgba({},{},{},{:.3})",
        c >> 16 & 255,
        c >> 8 & 255,
        c & 255,
        (c >> 24) as f32 / 255.0
    )
}

fn main() {
    let tag = std::env::args().nth(1).unwrap_or("row-list".into());
    let out = std::env::args().nth(2).unwrap_or("preview.html".into());
    let dir = format!("{}/../demo", env!("CARGO_MANIFEST_DIR"));
    let modules: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| {
            let p = e.ok()?.path();
            (p.extension()? == "tsx").then(|| {
                (
                    p.file_stem().unwrap().to_string_lossy().into_owned(),
                    compile(&p.to_string_lossy(), &std::fs::read_to_string(&p).unwrap()).unwrap(),
                )
            })
        })
        .collect();
    let app = App::new(&modules).unwrap();
    app.engine.borrow_mut().set_viewport(412.0, 915.0);
    app.mount(&tag).unwrap();
    let ops = app.commit(&mut ApproxText);
    for w in &app.engine.borrow().warnings {
        eprintln!("warning: {w}");
    }
    let mut views: HashMap<u32, V> = HashMap::new();
    let mut i = 0;
    let rd = |i: &mut usize, n: usize| {
        let s = &ops[*i..*i + n];
        *i += n;
        s.to_vec()
    };
    let u = |b: Vec<u8>| u32::from_le_bytes(b.try_into().unwrap());
    let f = |b: Vec<u8>| f32::from_le_bytes(b.try_into().unwrap());
    while i < ops.len() {
        let code = ops[i];
        i += 1;
        let id = u(rd(&mut i, 4));
        match code {
            1 => {
                let k = ops[i];
                i += 1;
                views.insert(
                    id,
                    V {
                        kind: k,
                        ..Default::default()
                    },
                );
            }
            2 => {
                let c = u(rd(&mut i, 4));
                views.get_mut(&c).unwrap().parent = id;
            }
            3 | 8 => {}
            4 => {
                let fr = [
                    f(rd(&mut i, 4)),
                    f(rd(&mut i, 4)),
                    f(rd(&mut i, 4)),
                    f(rd(&mut i, 4)),
                ];
                views.get_mut(&id).unwrap().frame = fr;
            }
            5 => {
                let v = views.get_mut(&id).unwrap();
                v.bg = u(rd(&mut i, 4));
                v.color = u(rd(&mut i, 4));
                v.font = f(rd(&mut i, 4));
                let w = rd(&mut i, 2);
                v.weight = u16::from_le_bytes([w[0], w[1]]);
                i += 1;
                v.radius = f(rd(&mut i, 4));
                v.border = f(rd(&mut i, 4));
                v.border_color = u(rd(&mut i, 4));
                i += 8;
            }
            6 | 7 => {
                let n = u(rd(&mut i, 4)) as usize;
                let s = String::from_utf8(rd(&mut i, n)).unwrap();
                if code == 6 {
                    views.get_mut(&id).unwrap().text = s;
                }
            }
            9 => i += 8,
            10 => {
                let n = u(rd(&mut i, 4)) as usize;
                i += n;
                let n = u(rd(&mut i, 4)) as usize;
                i += n;
            }
            c => panic!("op {c}"),
        }
    }
    // Absolute positions: sum the frames up the parents.
    let abs = |mut id: u32| {
        let (mut x, mut y) = (0.0, 0.0);
        while let Some(v) = views.get(&id) {
            x += v.frame[0];
            y += v.frame[1];
            id = v.parent;
        }
        (x, y)
    };
    let mut ids: Vec<u32> = views.keys().copied().collect();
    ids.sort();
    let mut html = String::from(
        "<!doctype html><body style=\"margin:0;font-family:sans-serif\"><div style=\"position:relative;width:412px;height:915px;overflow:hidden\">",
    );
    for id in ids {
        let v = &views[&id];
        let (x, y) = abs(id);
        if y > 915.0 {
            continue;
        }
        let mut s = format!(
            "position:absolute;left:{x}px;top:{y}px;width:{}px;height:{}px;box-sizing:border-box;",
            v.frame[2], v.frame[3]
        );
        if v.kind == 1 {
            s += &format!(
                "color:{};font-size:{}px;font-weight:{};line-height:{}px;white-space:pre",
                css(v.color),
                v.font,
                v.weight,
                v.font * 1.2
            );
        } else {
            s += &format!("background:{};border-radius:{}px;", css(v.bg), v.radius);
            if v.border > 0.0 {
                s += &format!("border:{}px solid {};", v.border, css(v.border_color));
            }
        }
        html += &format!("<div style=\"{s}\">{}</div>", v.text.replace('<', "&lt;"));
    }
    html += "</div>";
    std::fs::write(&out, html).unwrap();
    println!("{out}: {} views", views.len());
}
