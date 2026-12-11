//! JNI entry points for the Android host (`native/android`, `dev.stencilrs.spike.StencilNative`).
//! Everything runs on the UI thread: the handle is an `App` that never leaves it.

use jni::JNIEnv;
use jni::objects::{JClass, JObject, JObjectArray, JString, JValue};
use jni::sys::{jbyteArray, jint, jlong};

use crate::App;
use crate::css::Paint;
use crate::engine::TextMeasure;

/// Measures through the Kotlin `TextMeasurer.measure(text, sizePx, weight, maxWidthPx): Long`
/// (CSS px in and out; width and height as two f32 bit patterns in one long).
struct JniMeasure<'a, 'local> {
    env: &'a mut JNIEnv<'local>,
    measurer: &'a JObject<'local>,
}

impl TextMeasure for JniMeasure<'_, '_> {
    fn measure(&mut self, text: &str, p: &Paint, max_width: Option<f32>) -> (f32, f32) {
        let Ok(s) = self.env.new_string(text) else {
            return (0.0, 0.0);
        };
        let r = self.env.call_method(
            self.measurer,
            "measure",
            "(Ljava/lang/String;FIFF)J",
            &[
                JValue::Object(&s),
                JValue::Float(p.font_size),
                JValue::Int(p.font_weight as i32),
                JValue::Float(max_width.unwrap_or(-1.0)),
                JValue::Float(p.line_height),
            ],
        );
        // A commit can measure thousands of runs in one JNI call: free each local reference.
        let _ = self.env.delete_local_ref(s);
        match r.and_then(|v| v.j()) {
            Ok(bits) => (
                f32::from_bits((bits >> 32) as u32),
                f32::from_bits(bits as u32),
            ),
            Err(_) => (0.0, 0.0),
        }
    }
}

fn throw(env: &mut JNIEnv, msg: &str) {
    let _ = env.throw_new("java/lang/IllegalStateException", msg);
}

fn app<'a>(handle: jlong) -> &'a App {
    // SAFETY: `handle` came from `nativeCreate` and is used on its thread until `nativeDestroy`.
    unsafe { &*(handle as *const App) }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeCreate<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    names: JObjectArray<'local>,
    codes: JObjectArray<'local>,
) -> jlong {
    let mut modules = Vec::new();
    let n = env.get_array_length(&names).unwrap_or(0);
    for i in 0..n {
        let name: JString = env
            .get_object_array_element(&names, i)
            .expect("name")
            .into();
        let code: JString = env
            .get_object_array_element(&codes, i)
            .expect("code")
            .into();
        let name: String = env.get_string(&name).expect("utf8").into();
        let code: String = env.get_string(&code).expect("utf8").into();
        modules.push((name, code));
    }
    match App::new(&modules) {
        Ok(app) => Box::into_raw(Box::new(app)) as jlong,
        Err(e) => {
            throw(&mut env, &e);
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeDestroy(
    _env: JNIEnv,
    _cls: JClass,
    handle: jlong,
) {
    if handle != 0 {
        // SAFETY: see `app`.
        drop(unsafe { Box::from_raw(handle as *mut App) });
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeMount<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    handle: jlong,
    tag: JString<'local>,
) -> jint {
    let tag: String = env.get_string(&tag).expect("utf8").into();
    match app(handle).mount(&tag) {
        Ok(id) => id as jint,
        Err(e) => {
            throw(&mut env, &e);
            0
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeDispatch<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    handle: jlong,
    id: jint,
    event: JString<'local>,
) {
    let event: String = env.get_string(&event).expect("utf8").into();
    if let Err(e) = app(handle).dispatch(id as u32, &event) {
        throw(&mut env, &e);
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeEval<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    handle: jlong,
    code: JString<'local>,
) -> JString<'local> {
    let code: String = env.get_string(&code).expect("utf8").into();
    let out = match app(handle).eval(&code) {
        Ok(s) => s,
        Err(e) => {
            throw(&mut env, &e);
            String::new()
        }
    };
    env.new_string(out).expect("string")
}

/// Commits at viewport `width` x `height` (CSS px). Returns the mount ops.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeCommit<'local>(
    mut env: JNIEnv<'local>,
    _cls: JClass<'local>,
    handle: jlong,
    width: f32,
    height: f32,
    measurer: JObject<'local>,
) -> jbyteArray {
    let app = app(handle);
    app.engine
        .borrow_mut()
        .set_viewport_if_changed(width, height);
    let ops = {
        let mut m = JniMeasure {
            env: &mut env,
            measurer: &measurer,
        };
        app.commit(&mut m)
    };
    match env.byte_array_from_slice(&ops) {
        Ok(a) => a.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

/// The last commit's stats: restyled, visited, ops, style µs, layout µs, frames µs.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_stencilrs_spike_StencilNative_nativeStats<'local>(
    env: JNIEnv<'local>,
    _cls: JClass<'local>,
    handle: jlong,
) -> JString<'local> {
    let s = app(handle).engine.borrow().stats;
    env.new_string(format!(
        "restyled={} visited={} ops={} style_us={} layout_us={} frames_us={}",
        s.restyled, s.visited, s.ops, s.style_us, s.layout_us, s.frames_us
    ))
    .expect("string")
}
