//! Parity driver: `driver cases.bin out.bin`.
//!
//! cases.bin: u32 LE count, then per case u32 len + css, u32 len + scope id, u8 comment.
//! out.bin: per case u8 status (0 ok, 1 error) + u32 len + bytes.

use std::process::ExitCode;

fn read_u32(buf: &[u8], pos: &mut usize) -> Option<u32> {
    let b = buf.get(*pos..*pos + 4)?;
    *pos += 4;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn read_bytes<'a>(buf: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    let len = read_u32(buf, pos)? as usize;
    let b = buf.get(*pos..*pos + len)?;
    *pos += len;
    Some(b)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 {
        eprintln!("usage: driver cases.bin out.bin");
        return ExitCode::from(2);
    }
    let buf = match std::fs::read(&args[1]) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("{}: {e}", args[1]);
            return ExitCode::from(2);
        }
    };
    let mut pos = 0;
    let Some(count) = read_u32(&buf, &mut pos) else {
        eprintln!("truncated cases file");
        return ExitCode::from(2);
    };
    let mut out = Vec::with_capacity(buf.len() * 2);
    for i in 0..count {
        let case = (|| {
            let css = read_bytes(&buf, &mut pos)?;
            let scope = read_bytes(&buf, &mut pos)?;
            let comment = *buf.get(pos)?;
            pos += 1;
            Some((css, scope, comment != 0))
        })();
        let Some((css, scope, comment)) = case else {
            eprintln!("truncated case {i}");
            return ExitCode::from(2);
        };
        match scope_css_control::scope_css(css, scope, comment) {
            Ok(v) => {
                out.push(0);
                out.extend_from_slice(&(v.len() as u32).to_le_bytes());
                out.extend_from_slice(&v);
            }
            Err(_) => {
                out.push(1);
                out.extend_from_slice(&0u32.to_le_bytes());
            }
        }
    }
    if let Err(e) = std::fs::write(&args[2], out) {
        eprintln!("{}: {e}", args[2]);
        return ExitCode::from(2);
    }
    ExitCode::SUCCESS
}
