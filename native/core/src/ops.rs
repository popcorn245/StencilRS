//! Mount ops: the batch a commit hands to the platform. Little-endian binary, one op after
//! another, each starting with its code byte. Lengths in CSS px; the host scales by density.
//!
//! | code | op      | payload                                                                 |
//! |------|---------|-------------------------------------------------------------------------|
//! | 1    | CREATE  | id u32, kind u8 (0 view, 1 text, 2 image, 3 input, 4 scroll)            |
//! | 2    | ATTACH  | parent u32 (0: the host's root container), child u32                    |
//! | 3    | DETACH  | id u32                                                                  |
//! | 4    | FRAME   | id u32, x f32, y f32, w f32, h f32                                      |
//! | 5    | PAINT   | id u32, bg u32, color u32, font_size f32, weight u16, align u8, radius f32, border_width f32, border_color u32, opacity f32, line_height f32 |
//! | 6    | TEXT    | id u32, text str                                                        |
//! | 7    | LISTEN  | id u32, event str                                                       |
//! | 8    | DESTROY | id u32 (remove from its parent if attached, then forget)                |
//! | 9    | CONTENT | id u32, w f32, h f32 (a scroll view's content size)                     |
//! | 10   | ATTR    | id u32, name str, value str (`src`, `value`, `placeholder`)             |
//!
//! `str` is a u32 byte length and UTF-8 bytes.

use crate::css::Paint;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    View = 0,
    Text = 1,
    Image = 2,
    Input = 3,
    Scroll = 4,
}

pub const CREATE: u8 = 1;
pub const ATTACH: u8 = 2;
pub const DETACH: u8 = 3;
pub const FRAME: u8 = 4;
pub const PAINT: u8 = 5;
pub const TEXT: u8 = 6;
pub const LISTEN: u8 = 7;
pub const DESTROY: u8 = 8;
pub const CONTENT: u8 = 9;
pub const ATTR: u8 = 10;

#[derive(Debug, Default)]
pub struct Ops {
    buf: Vec<u8>,
    pub count: u32,
}

impl Ops {
    fn op(&mut self, code: u8, id: u32) {
        self.count += 1;
        self.buf.push(code);
        self.u32(id);
    }
    fn u32(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn f32(&mut self, v: f32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn str(&mut self, s: &str) {
        self.u32(s.len() as u32);
        self.buf.extend_from_slice(s.as_bytes());
    }

    pub fn create(&mut self, id: u32, kind: Kind) {
        self.op(CREATE, id);
        self.buf.push(kind as u8);
    }
    pub fn attach(&mut self, parent: u32, child: u32) {
        self.op(ATTACH, parent);
        self.u32(child);
    }
    pub fn detach(&mut self, id: u32) {
        self.op(DETACH, id);
    }
    pub fn frame(&mut self, id: u32, f: [f32; 4]) {
        self.op(FRAME, id);
        for v in f {
            self.f32(v);
        }
    }
    pub fn paint(&mut self, id: u32, p: &Paint) {
        self.op(PAINT, id);
        self.u32(p.bg);
        self.u32(p.color);
        self.f32(p.font_size);
        self.buf.extend_from_slice(&p.font_weight.to_le_bytes());
        self.buf.push(p.text_align);
        self.f32(p.radius);
        self.f32(p.border_width);
        self.u32(p.border_color);
        self.f32(p.opacity);
        self.f32(p.line_height);
    }
    pub fn text(&mut self, id: u32, s: &str) {
        self.op(TEXT, id);
        self.str(s);
    }
    pub fn listen(&mut self, id: u32, event: &str) {
        self.op(LISTEN, id);
        self.str(event);
    }
    pub fn destroy(&mut self, id: u32, _attached: bool) {
        self.op(DESTROY, id);
    }
    pub fn content(&mut self, id: u32, c: [f32; 2]) {
        self.op(CONTENT, id);
        self.f32(c[0]);
        self.f32(c[1]);
    }
    pub fn attr(&mut self, id: u32, name: &str, value: &str) {
        self.op(ATTR, id);
        self.str(name);
        self.str(value);
    }

    pub fn take(&mut self) -> Vec<u8> {
        self.count = 0;
        std::mem::take(&mut self.buf)
    }
}

/// Decodes a batch into readable lines (tests, the headless runner).
pub fn decode(buf: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    let u32_at = |i: &mut usize| {
        let v = u32::from_le_bytes(buf[*i..*i + 4].try_into().unwrap());
        *i += 4;
        v
    };
    let f32_at = |i: &mut usize| {
        let v = f32::from_le_bytes(buf[*i..*i + 4].try_into().unwrap());
        *i += 4;
        v
    };
    let str_at = |i: &mut usize| {
        let n = u32::from_le_bytes(buf[*i..*i + 4].try_into().unwrap()) as usize;
        *i += 4;
        let s = String::from_utf8_lossy(&buf[*i..*i + n]).into_owned();
        *i += n;
        s
    };
    while i < buf.len() {
        let code = buf[i];
        i += 1;
        let id = u32_at(&mut i);
        out.push(match code {
            CREATE => {
                let k = buf[i];
                i += 1;
                format!(
                    "create {id} {}",
                    ["view", "text", "image", "input", "scroll"][k as usize]
                )
            }
            ATTACH => format!("attach {} to {id}", u32_at(&mut i)),
            DETACH => format!("detach {id}"),
            FRAME => format!(
                "frame {id} {} {} {} {}",
                f32_at(&mut i),
                f32_at(&mut i),
                f32_at(&mut i),
                f32_at(&mut i)
            ),
            PAINT => {
                let bg = u32_at(&mut i);
                let color = u32_at(&mut i);
                let fs = f32_at(&mut i);
                let w = u16::from_le_bytes([buf[i], buf[i + 1]]);
                i += 3;
                let radius = f32_at(&mut i);
                i += 16;
                format!("paint {id} bg={bg:08x} color={color:08x} font={fs}/{w} radius={radius}")
            }
            TEXT => format!("text {id} {:?}", str_at(&mut i)),
            LISTEN => format!("listen {id} {}", str_at(&mut i)),
            DESTROY => format!("destroy {id}"),
            CONTENT => format!("content {id} {} {}", f32_at(&mut i), f32_at(&mut i)),
            ATTR => format!("attr {id} {}={:?}", str_at(&mut i), str_at(&mut i)),
            c => panic!("unknown op {c}"),
        });
    }
    out
}
