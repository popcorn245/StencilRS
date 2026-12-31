//! Guard against stack overflow on deeply nested input (#431).
//!
//! oxc's parser, and every visitor and printer after it, recurse once per level of the syntax
//! tree, with no depth limit. On Node's main thread (about 8 MiB of stack) the process died with
//! SIGSEGV, which JavaScript can't catch, at about 5,000 nested brackets, 2,700 nested
//! functions, and 17,000 terms of a plain `a + b + c …` or `a.b.c …` chain. A bracket count
//! alone can't guard that, since chains, `new new …`, decorators and unary operators nest too.
//!
//! So before a file is compiled, [`estimate`] scans it once for an upper bound on how deep its
//! tree can go. That is the sum, over the brackets open at each point, of the tokens since the
//! last `,` or `;` at each level, because a token adds at most one level to the tree. Ordinary
//! code scores in the hundreds. [`run`] then runs the compile directly when the thread has
//! the stack for that bound, on a larger stack of its own when it hasn't ([`stacker`]), and
//! returns a diagnostic instead when even [`MAX_STACK`] wouldn't be enough.
//!
//! The estimate never exceeds the file's length in bytes, so the scan is skipped when the
//! thread has the stack for that much: small files anywhere, and all but huge files on
//! transpileMany's workers, which get a large stack for this (`stencilrs_napi`). Elsewhere a
//! file runs on the thread's spare stack, [`MAX_STACK`] made once and reused, and is scanned only
//! when even that could be too small (#437: scanning every file cost `analyze` about 12%).

/// Stack to allow per unit of the estimate. The costliest constructs measured were a bracket,
/// about 1.6 KiB per level through the whole compile (`((…1…))` failed at about 5,000 levels
/// on Node's main thread), and a template's `${`, about 1.9 KiB, which counts two units.
const PER_UNIT: usize = 3 << 10;
/// Stack for everything around the tree walks.
const BASE: usize = 1 << 20;
/// The most stack one compile may use. Reserved address space, mostly never touched: only the
/// depth a file really reaches is used.
const MAX_STACK: usize = 512 << 20;

/// The deepest estimate [`run`] accepts, about 170,000.
/// (A thread with `stack_for(len)` left skips the scan, see [`run`].)
pub const MAX_UNITS: usize = (MAX_STACK - BASE) / PER_UNIT;

fn stack_for(units: usize) -> usize {
    BASE.saturating_add(units.saturating_mul(PER_UNIT))
}

/// Run `f`, the compile of `source`, with stack for the deepest tree `source` can make, or say
/// that `source` is nested too deeply to compile.
pub fn run<R, F: FnOnce() -> R>(source: &str, file: &str, f: F) -> Result<R, String> {
    let left = remaining();
    // The estimate is never more than the file's length in bytes, so a thread with the stack for
    // that needs no scan: small files, and every file on transpileMany's workers.
    if left.is_some_and(|left| left >= stack_for(source.len())) {
        return Ok(f());
    }
    // Nor does any file the thread's spare stack can take whole: all but huge ones (#437: the
    // scan cost analyze about 12%, and a fresh stack per call as much again).
    let f = if stack_for(source.len()) <= MAX_STACK {
        match spare::run(f) {
            Ok(r) => return Ok(r),
            Err(f) => f,
        }
    } else {
        f
    };
    let units = estimate(source);
    if units > MAX_UNITS {
        return Err(too_deep(file, units));
    }
    let need = stack_for(units);
    if left.is_some_and(|left| left >= need) {
        Ok(f())
    } else {
        Ok(spare::run(f).unwrap_or_else(|f| stacker::grow(need, f)))
    }
}

/// Whether `source` can be parsed and walked in the stack this thread has left: for a file read
/// while compiling another (an import, an ancestor class), which is skipped when it can't.
pub fn fits(source: &str) -> bool {
    let Some(left) = remaining() else {
        return true;
    };
    left >= stack_for(source.len()) || left >= stack_for(estimate(source))
}

/// The stack left on this thread, on the spare stack too.
fn remaining() -> Option<usize> {
    spare::remaining().or_else(stacker::remaining_stack)
}

pub fn too_deep(file: &str, units: usize) -> String {
    format!(
        "{file} is nested too deeply to compile: brackets, operator chains or other syntax about {units} levels deep, past the limit of {MAX_UNITS}."
    )
}

/// One [`MAX_STACK`] stack per thread, made the first time it is needed and reused: address space
/// only, of which a compile touches what its depth needs. Unix only; elsewhere [`run`] scans
/// and uses [`stacker`] as before.
mod spare {
    #[cfg(all(unix, target_pointer_width = "64"))]
    mod imp {
        use std::cell::{Cell, RefCell};

        use super::super::MAX_STACK;

        /// The top of the spare stack, left resident between compiles.
        const KEEP: usize = 4 << 20;

        struct Stack {
            mapping: *mut libc::c_void,
            len: usize,
            /// The lowest usable address, above the guard page.
            low: usize,
        }

        impl Stack {
            fn new() -> Option<Stack> {
                // SAFETY: plain calls; the mapping is checked before use.
                unsafe {
                    let page = libc::sysconf(libc::_SC_PAGESIZE) as usize;
                    let len = MAX_STACK + 2 * page;
                    let mapping = libc::mmap(
                        std::ptr::null_mut(),
                        len,
                        libc::PROT_NONE,
                        libc::MAP_PRIVATE | libc::MAP_ANON,
                        -1,
                        0,
                    );
                    if mapping == libc::MAP_FAILED {
                        return None;
                    }
                    // A guard page below the stack and one above it stay inaccessible.
                    let usable = mapping.cast::<u8>().add(page).cast();
                    if libc::mprotect(usable, MAX_STACK, libc::PROT_READ | libc::PROT_WRITE) != 0 {
                        libc::munmap(mapping, len);
                        return None;
                    }
                    Some(Stack { mapping, len, low: usable as usize })
                }
            }
        }

        impl Drop for Stack {
            fn drop(&mut self) {
                // SAFETY: the mapping made in `new`, not in use once the thread ends.
                unsafe {
                    libc::munmap(self.mapping, self.len);
                }
            }
        }

        thread_local! {
            static STACK: RefCell<Option<Stack>> = const { RefCell::new(None) };
            /// The low end of the spare stack while code runs on it.
            static ON: Cell<Option<usize>> = const { Cell::new(None) };
        }

        pub fn run<R, F: FnOnce() -> R>(f: F) -> Result<R, F> {
            if ON.get().is_some() {
                return Err(f);
            }
            let low = STACK.with_borrow_mut(|s| {
                if s.is_none() {
                    *s = Stack::new();
                }
                s.as_ref().map(|s| s.low)
            });
            let Some(low) = low else {
                return Err(f);
            };
            ON.set(Some(low));
            // SAFETY: `low..low + MAX_STACK` is mapped read-write and used by nothing else: `ON`
            // keeps a nested call off it. A panic is caught on the spare stack and resumed here.
            let result = unsafe {
                psm::on_stack(low as *mut u8, MAX_STACK, || {
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
                })
            };
            ON.set(None);
            // Give back what a deep compile touched, keeping the top that every compile uses. A
            // stack grows a page at a time, so it went past `KEEP` only if the page just below
            // is resident.
            // SAFETY: part of the spare stack, which nothing is running on now.
            unsafe {
                let page = libc::sysconf(libc::_SC_PAGESIZE) as usize;
                let edge = (low + MAX_STACK - KEEP - page) as *mut libc::c_void;
                let mut resident = 0;
                if libc::mincore(edge, page, &mut resident) != 0 || resident & 1 != 0 {
                    libc::madvise(low as *mut libc::c_void, MAX_STACK - KEEP, libc::MADV_DONTNEED);
                }
            }
            match result {
                Ok(r) => Ok(r),
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }

        pub fn remaining() -> Option<usize> {
            let low = ON.get()?;
            let sp = psm::stack_pointer() as usize;
            // On the spare stack, unless something moved to another (`stacker::grow`).
            (low..low + MAX_STACK).contains(&sp).then(|| sp - low)
        }
    }

    #[cfg(not(all(unix, target_pointer_width = "64")))]
    mod imp {
        pub fn run<R, F: FnOnce() -> R>(f: F) -> Result<R, F> {
            Err(f)
        }

        pub fn remaining() -> Option<usize> {
            None
        }
    }

    pub use imp::{remaining, run};
}

/// Bytes of an identifier, keyword or number (and anything non-ASCII), as one token.
const WORD: [bool; 256] = {
    let mut t = [false; 256];
    let mut b = 0;
    while b < 256 {
        let c = b as u8;
        t[b] = c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c >= 0x80;
        b += 1;
    }
    t
};

#[derive(Clone, Copy, PartialEq)]
enum Open {
    /// `(`, `[` or `{`.
    Bracket,
    /// `${` in a template literal: its `}` goes back to the template's text.
    Template,
}

/// An upper bound on the syntax tree's depth, in tokens (see the module docs). Strings,
/// comments, template text and regular expressions are skipped, so the brackets in them don't
/// count. It over-counts freely (JSX, code without semicolons), which only costs stack that is
/// reserved and never touched. It reads 8 bytes at a time and stops only at the bytes that
/// open, close or end something, so it costs little next to parsing.
pub fn estimate(source: &str) -> usize {
    let s = source.as_bytes();
    let mut scan = Scan::default();
    let mut i = 0;
    'chunks: while i + 8 <= s.len() {
        let (mut specials, tokens) = masks(s, i);
        let mut from = 0; // the first bit not yet counted
        while specials != 0 {
            let bit = specials.trailing_zeros();
            scan.tokens((tokens & below(bit) & !below(from)).count_ones() as usize);
            let at = i + bit as usize / 8;
            // Brackets and separators inline; the rest (which may jump ahead) in `special`.
            let next = match s[at] {
                b'(' | b'[' | b'{' => {
                    scan.open(Open::Bracket);
                    at + 1
                }
                b')' | b']' if matches!(scan.levels.last(), Some((Open::Bracket, _))) => {
                    let (_, parent) = scan.levels.pop().unwrap();
                    scan.outer -= parent;
                    scan.count = parent;
                    at + 1
                }
                b',' | b';' => {
                    scan.count = 0;
                    at + 1
                }
                _ => scan.special(s, at),
            };
            if next != at + 1 {
                // Past a string, comment, regex or template text: carry on from its end.
                i = next;
                continue 'chunks;
            }
            specials &= specials - 1;
            from = bit + 1;
        }
        scan.tokens((tokens & !below(from)).count_ones() as usize);
        i += 8;
    }
    // The last few bytes, one at a time.
    let mut prev_word = i > 0 && WORD[s[i - 1] as usize];
    while i < s.len() {
        let c = s[i];
        if SPECIAL[c as usize] {
            i = scan.special(s, i);
            prev_word = i > 0 && WORD[s[i - 1] as usize];
            continue;
        }
        let word = WORD[c as usize];
        scan.tokens(usize::from((word && !prev_word) || (!word && c > b' ')));
        prev_word = word;
        i += 1;
    }
    scan.max
}

/// The bytes [`estimate`] stops at: brackets, `,`, `;`, quotes, backticks and `/`.
const SPECIAL: [bool; 256] = {
    let mut t = [false; 256];
    let bytes = b"'\"`/,;()[]{}";
    let mut k = 0;
    while k < bytes.len() {
        t[bytes[k] as usize] = true;
        k += 1;
    }
    t
};

/// What [`estimate`] keeps while it reads.
#[derive(Default)]
struct Scan {
    /// Per open level: what opened it, and the tokens before it at the level outside.
    levels: Vec<(Open, usize)>,
    /// Tokens at the current level since its last `,` or `;`.
    count: usize,
    /// The sum of `count` over the enclosing levels.
    outer: usize,
    max: usize,
}

impl Scan {
    fn tokens(&mut self, n: usize) {
        self.count += n;
        self.max = self.max.max(self.outer + self.count);
    }

    fn open(&mut self, open: Open) {
        self.tokens(1);
        self.levels.push((open, self.count));
        self.outer += self.count;
        self.count = 0;
    }

    /// Into a template's text at `i`: on to its end, or into its next `${`.
    fn template(&mut self, s: &[u8], i: usize) -> usize {
        let (end, open) = skip_template(s, i);
        if open {
            // `${` costs about two brackets.
            self.tokens(1);
            self.open(Open::Template);
        }
        end
    }

    /// Reads the [`SPECIAL`] byte at `at`; where to read on from.
    fn special(&mut self, s: &[u8], at: usize) -> usize {
        let i = at + 1;
        match s[at] {
            b'/' if s.get(i) == Some(&b'/') => {
                return memchr::memchr(b'\n', &s[i..]).map_or(s.len(), |n| i + n);
            }
            b'/' if s.get(i) == Some(&b'*') => {
                return memchr::memmem::find(&s[i + 1..], b"*/").map_or(s.len(), |n| i + 1 + n + 2);
            }
            b'/' if starts_regex(s, at) => {
                self.tokens(1);
                return skip_regex(s, i);
            }
            q @ (b'\'' | b'"') => {
                self.tokens(1);
                return skip_string(s, i, q);
            }
            b'`' => {
                self.tokens(1);
                return self.template(s, i);
            }
            b'(' | b'[' | b'{' => self.open(Open::Bracket),
            b @ (b')' | b']' | b'}') => {
                let Some((open, parent)) = self.levels.pop() else {
                    self.count = 0;
                    return i;
                };
                self.outer -= parent;
                self.count = parent;
                if open == Open::Template && b == b'}' {
                    return self.template(s, i);
                }
            }
            b',' | b';' => self.count = 0,
            _ => self.tokens(1), // a `/` that divides
        }
        i
    }
}

const LO: u64 = 0x0101_0101_0101_0101;
const HI: u64 = 0x8080_8080_8080_8080;

/// The bits below bit `bit` (all of them from 64 on).
#[inline]
fn below(bit: u32) -> u64 {
    if bit >= 64 { u64::MAX } else { (1 << bit) - 1 }
}

/// Per byte of `x` (each below 0x80), its high bit when the byte is at least `lo`.
#[inline]
fn at_least(x: u64, lo: u8) -> u64 {
    x.wrapping_add(LO * (0x80 - lo as u64)) & HI
}

/// Per byte of `x` (each below 0x80), its high bit when the byte is at most `hi`.
#[inline]
fn at_most(x: u64, hi: u8) -> u64 {
    !x.wrapping_add(LO * (0x7F - hi as u64)) & HI
}

/// Per byte of `w`, its high bit when the byte is `c`. Exact for every byte.
#[inline]
fn equal(w: u64, c: u8) -> u64 {
    let v = w ^ (LO * c as u64);
    let nonzero = ((v & !HI).wrapping_add(!HI) | v) & HI;
    !nonzero & HI
}

/// For the 8 bytes at `i`, one high bit per byte: the [`SPECIAL`] bytes, and the tokens among
/// the rest (the first byte of each word, and each other byte that isn't whitespace).
#[inline]
fn masks(s: &[u8], i: usize) -> (u64, u64) {
    let w = u64::from_le_bytes(s[i..i + 8].try_into().unwrap());
    let high = w & HI;
    let x = w & !HI;
    let low = !high;
    let space = low & at_most(x, b' ');
    let lower = x | (LO * 0x20);
    let word = high
        | (low
            & ((at_least(lower, b'a') & at_most(lower, b'z'))
                | (at_least(x, b'0') & at_most(x, b'9'))
                | equal(w, b'_')
                | equal(w, b'$')));
    // `[` and `{`, `]` and `}`: the same but for bit 0x20.
    let folded = w | (LO * 0x20);
    let specials = (low & at_least(x, b'\'') & at_most(x, b')'))
        | equal(w, b'"')
        | equal(w, b',')
        | equal(w, b'/')
        | equal(w, b';')
        | equal(w, b'`')
        | equal(folded, b'{')
        | equal(folded, b'}');
    let prev_word = i > 0 && WORD[s[i - 1] as usize];
    let starts = word & !((word << 8) | if prev_word { 0x80 } else { 0 });
    let plain = HI & !space & !word & !specials;
    (specials, starts | plain)
}

/// Whether the `/` at `at` starts a regex: not after an operand (a word other than a keyword
/// that takes an expression, a closing bracket, a string or a template).
fn starts_regex(s: &[u8], at: usize) -> bool {
    let mut j = at;
    while j > 0 && s[j - 1] <= b' ' {
        j -= 1;
    }
    let Some(&c) = j.checked_sub(1).and_then(|k| s.get(k)) else {
        return true;
    };
    if matches!(c, b')' | b']' | b'}' | b'\'' | b'"' | b'`') {
        return false;
    }
    if !WORD[c as usize] {
        return true;
    }
    let end = j;
    while j > 0 && WORD[s[j - 1] as usize] {
        j -= 1;
    }
    matches!(
        &s[j..end],
        b"return" | b"typeof" | b"instanceof" | b"in" | b"of" | b"new" | b"delete" | b"void"
            | b"throw" | b"case" | b"do" | b"else" | b"yield" | b"await"
    )
}

/// Past a `'` or `"` string whose body starts at `i`. A line break ends an unterminated one.
fn skip_string(s: &[u8], mut i: usize, quote: u8) -> usize {
    while let Some(n) = s.get(i..).and_then(|rest| memchr::memchr3(quote, b'\\', b'\n', rest)) {
        i += n;
        match s[i] {
            b'\\' => i += 2,
            b'\n' => return i,
            _ => return i + 1,
        }
    }
    s.len()
}

/// Through template text starting at `i`: past its closing backtick (`false`), or past a `${`
/// (`true`).
fn skip_template(s: &[u8], mut i: usize) -> (usize, bool) {
    while let Some(n) = s.get(i..).and_then(|rest| memchr::memchr3(b'`', b'\\', b'$', rest)) {
        i += n;
        match s[i] {
            b'\\' => i += 2,
            b'`' => return (i + 1, false),
            _ if s.get(i + 1) == Some(&b'{') => return (i + 2, true),
            _ => i += 1,
        }
    }
    (s.len(), false)
}

/// Past a regular expression whose body starts at `i`: to the `/` outside a class, then its
/// flags. A line break ends an unterminated one.
fn skip_regex(s: &[u8], mut i: usize) -> usize {
    let mut class = false;
    while i < s.len() {
        match s[i] {
            b'\\' => i += 2,
            b'\n' => return i,
            b'[' => {
                class = true;
                i += 1;
            }
            b']' => {
                class = false;
                i += 1;
            }
            b'/' if !class => {
                i += 1;
                while i < s.len() && s[i].is_ascii_alphabetic() {
                    i += 1;
                }
                return i;
            }
            _ => i += 1,
        }
    }
    s.len()
}

#[cfg(test)]
mod tests {
    use super::{MAX_STACK, SPECIAL, Scan, WORD, estimate, remaining, spare};

    #[cfg(all(unix, target_pointer_width = "64"))]
    #[test]
    fn the_spare_stack_is_reused_nests_and_survives_a_panic() {
        let on_spare = || remaining().unwrap();
        // Test threads have 2 MiB; the spare stack has MAX_STACK, and says so.
        let left = spare::run(on_spare).ok().unwrap();
        assert!(left > MAX_STACK - (1 << 20), "{left}");
        // A nested call stays where it is.
        assert!(spare::run(|| spare::run(|| ()).is_err()).ok().unwrap());
        // A panic comes out on the caller's stack, and the spare stack is free again.
        let caught = std::panic::catch_unwind(|| spare::run(|| panic!("boom")));
        assert!(caught.is_err());
        assert!(remaining().unwrap() < 4 << 20);
        assert!(spare::run(on_spare).is_ok());
        // `run` takes a file too big for the thread's own stack, with no scan.
        let deep = format!("{}1{}", "(".repeat(5_000), ")".repeat(5_000));
        assert!(super::run(&deep, "a.ts", on_spare).unwrap() > MAX_STACK - (1 << 20));
    }

    #[test]
    fn counts_nesting_and_chains() {
        assert_eq!(estimate("((((1))))"), 5);
        assert!(estimate(&"!".repeat(1000)) >= 1000);
        assert!(estimate(&format!("x = 1{}", "+1".repeat(500))) >= 1000);
        assert!(estimate(&format!("{}X", "new ".repeat(300))) >= 300);
        assert!(estimate(&format!("{}d class C {{}}", "@".repeat(300))) >= 300);
        assert!(estimate(&format!("{}1{}", "`${".repeat(200), "}`".repeat(200))) >= 400);
    }

    #[test]
    fn commas_and_semicolons_end_a_run() {
        let flat = "a + b, ".repeat(1000);
        assert!(estimate(&format!("f({flat})")) < 10);
        let statements = "a = b + c;\n".repeat(1000);
        assert!(estimate(&statements) < 10);
    }

    #[test]
    fn skips_strings_comments_regexes_and_template_text() {
        let hidden = "'((((((' \"[[[[\" // {{{{\n /* (((( */ `(((( ${a} ((((` x = /[(]{3}/g;";
        assert!(estimate(hidden) < 20, "{}", estimate(hidden));
        // Closers in strings don't hide real nesting either.
        let src = format!("{}'))))))))'{}", "(".repeat(100), ")".repeat(100));
        assert!(estimate(&src) >= 100);
    }

    /// The 8-byte reading gives what a byte-at-a-time one does.
    #[test]
    fn estimate_matches_a_byte_scan() {
        fn slow(source: &str) -> usize {
            let s = source.as_bytes();
            let mut scan = Scan::default();
            let mut prev_word = false;
            let mut i = 0;
            while i < s.len() {
                let c = s[i];
                if SPECIAL[c as usize] {
                    i = scan.special(s, i);
                    prev_word = i > 0 && WORD[s[i - 1] as usize];
                    continue;
                }
                let word = WORD[c as usize];
                scan.tokens(usize::from((word && !prev_word) || (!word && c > b' ')));
                prev_word = word;
                i += 1;
            }
            scan.max
        }
        let mut seed = 0x9e37_79b9_u32;
        let mut pool: Vec<char> = (0..128u8).map(char::from).collect();
        pool.extend("ab_$9Z  \t\n.+-*=<>!?:@#%^&|~'()\",/;`[]{}((()))[]{}é中😀".chars());
        pool.extend(["${", "//", "/*", "*/", "\\", "return /", "x / 2"].iter().flat_map(|t| t.chars()));
        for len in 0..80 {
            for _ in 0..300 {
                let src: String = (0..len)
                    .map(|_| {
                        seed ^= seed << 13;
                        seed ^= seed >> 17;
                        seed ^= seed << 5;
                        pool[seed as usize % pool.len()]
                    })
                    .collect();
                assert_eq!(estimate(&src), slow(&src), "{src:?}");
            }
        }
    }

    #[test]
    fn division_is_not_a_regex() {
        // Read as a regex, `/ 2) + (b /` would swallow the brackets.
        assert_eq!(estimate("((a / 2) + (b / 2))"), estimate("((a * 2) + (b * 2))"));
    }
}

