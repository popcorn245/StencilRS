//! The harness's C ABI, PREFIX `control`:
//!
//! ```c
//! int32_t control_scope_css(const uint8_t *css, size_t css_len,
//!                           const uint8_t *scope_id, size_t scope_id_len,
//!                           int32_t comment_original_selector,
//!                           uint8_t **out, size_t *out_len);   // 0 ok, 1 error (out empty)
//! void control_free(uint8_t *out, size_t out_len);
//! ```

use crate::scope_css;

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        return &[];
    }
    unsafe { std::slice::from_raw_parts(ptr, len) }
}

/// # Safety
/// `css`/`scope_id` point to `css_len`/`scope_id_len` readable bytes (or are null with length
/// 0); `out` and `out_len` are writable. Free a successful `*out` with `control_free`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_scope_css(
    css: *const u8,
    css_len: usize,
    scope_id: *const u8,
    scope_id_len: usize,
    comment_original_selector: i32,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    let css = unsafe { bytes(css, css_len) };
    let scope_id = unsafe { bytes(scope_id, scope_id_len) };
    match scope_css(css, scope_id, comment_original_selector != 0) {
        Ok(v) => {
            let boxed = v.into_boxed_slice();
            let len = boxed.len();
            let ptr = Box::into_raw(boxed) as *mut u8;
            unsafe {
                *out = ptr;
                *out_len = len;
            }
            0
        }
        Err(_) => {
            unsafe {
                *out = std::ptr::null_mut();
                *out_len = 0;
            }
            1
        }
    }
}

/// # Safety
/// `out`/`out_len` come from one successful `control_scope_css` (or `out` is null).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn control_free(out: *mut u8, out_len: usize) {
    if out.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(out, out_len)));
    }
}
