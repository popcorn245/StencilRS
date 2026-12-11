//! Parses the HTML of a compiled template (`fine.rs` output) into a prototype tree.
//!
//! The input is compiler-generated, so the parser is small: elements, attributes, text, entities
//! and comments. An element marked with the `rs` attribute and each `<!--rs-->` comment are
//! numbered in document order: those are the nodes the template's parts bind to.

#[derive(Debug, Clone)]
pub enum Proto {
    Element {
        tag: String,
        attrs: Vec<(String, String)>,
        children: Vec<Proto>,
        marked: bool,
    },
    Text(String),
    /// `<!--rs-->`: a child hole's end marker.
    Marker,
}

const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

pub fn parse(html: &str) -> Result<Vec<Proto>, String> {
    let mut p = Parser {
        s: html.as_bytes(),
        i: 0,
        src: html,
    };
    let nodes = p.children(None)?;
    if p.i < p.s.len() {
        return Err(format!(
            "template: unexpected `{}` at {}",
            &html[p.i..],
            p.i
        ));
    }
    Ok(nodes)
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
    src: &'a str,
}

impl<'a> Parser<'a> {
    fn starts(&self, t: &str) -> bool {
        self.s[self.i..].starts_with(t.as_bytes())
    }

    fn children(&mut self, parent: Option<&str>) -> Result<Vec<Proto>, String> {
        let mut out = Vec::new();
        while self.i < self.s.len() {
            if self.starts("</") {
                let end = self.src[self.i..]
                    .find('>')
                    .ok_or("template: unclosed end tag")?
                    + self.i;
                let name = self.src[self.i + 2..end].trim();
                if Some(name) != parent {
                    return Err(format!(
                        "template: `</{name}>` closes `{}`",
                        parent.unwrap_or("nothing")
                    ));
                }
                self.i = end + 1;
                return Ok(out);
            } else if self.starts("<!--") {
                let end = self.src[self.i..]
                    .find("-->")
                    .ok_or("template: unclosed comment")?
                    + self.i;
                if &self.src[self.i + 4..end] == "rs" {
                    out.push(Proto::Marker);
                }
                self.i = end + 3;
            } else if self.s[self.i] == b'<' {
                out.push(self.element()?);
            } else {
                let end = self.src[self.i..]
                    .find('<')
                    .map_or(self.s.len(), |e| e + self.i);
                out.push(Proto::Text(decode(&self.src[self.i..end])));
                self.i = end;
            }
        }
        if parent.is_some() {
            return Err(format!("template: `<{}>` is not closed", parent.unwrap()));
        }
        Ok(out)
    }

    fn element(&mut self) -> Result<Proto, String> {
        self.i += 1;
        let start = self.i;
        while self.i < self.s.len() && !matches!(self.s[self.i], b' ' | b'>' | b'/' | b'\n' | b'\t')
        {
            self.i += 1;
        }
        let tag = self.src[start..self.i].to_owned();
        let mut attrs = Vec::new();
        let mut marked = false;
        let mut self_closing = false;
        loop {
            while self.i < self.s.len() && self.s[self.i].is_ascii_whitespace() {
                self.i += 1;
            }
            if self.i >= self.s.len() {
                return Err(format!("template: `<{tag}` is not closed"));
            }
            match self.s[self.i] {
                b'>' => {
                    self.i += 1;
                    break;
                }
                b'/' => {
                    self_closing = true;
                    self.i += 1;
                }
                _ => {
                    let ns = self.i;
                    while self.i < self.s.len()
                        && !matches!(self.s[self.i], b'=' | b' ' | b'>' | b'/')
                    {
                        self.i += 1;
                    }
                    let name = self.src[ns..self.i].to_owned();
                    let mut value = String::new();
                    if self.i < self.s.len() && self.s[self.i] == b'=' {
                        self.i += 1;
                        let q = self.s[self.i];
                        if q == b'"' || q == b'\'' {
                            let end = self.src[self.i + 1..]
                                .find(q as char)
                                .ok_or("template: unclosed attribute")?
                                + self.i
                                + 1;
                            value = decode(&self.src[self.i + 1..end]);
                            self.i = end + 1;
                        } else {
                            let vs = self.i;
                            while self.i < self.s.len() && !matches!(self.s[self.i], b' ' | b'>') {
                                self.i += 1;
                            }
                            value = decode(&self.src[vs..self.i]);
                        }
                    }
                    if name == "rs" {
                        marked = true;
                    } else {
                        attrs.push((name, value));
                    }
                }
            }
        }
        let children = if self_closing || VOID.contains(&tag.as_str()) {
            Vec::new()
        } else {
            self.children(Some(&tag))?
        };
        Ok(Proto::Element {
            tag,
            attrs,
            children,
            marked,
        })
    }
}

fn decode(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';') else { break };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some('\u{a0}'),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16)
                .ok()
                .and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counter_template() {
        let t = parse("<div class=\"box\"><span class=\"count\"><!--rs--></span><button rs>Add &amp; <!--rs--></button><img src=x></div>").unwrap();
        let Proto::Element { tag, children, .. } = &t[0] else {
            panic!()
        };
        assert_eq!(tag, "div");
        assert_eq!(children.len(), 3);
        let Proto::Element {
            marked, children, ..
        } = &children[1]
        else {
            panic!()
        };
        assert!(marked);
        assert!(matches!(&children[0], Proto::Text(s) if s == "Add & "));
        assert!(matches!(children[1], Proto::Marker));
    }
}
