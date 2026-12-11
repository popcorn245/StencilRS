//! stencilrs native (spike): StencilRS components rendered as native views.
//! See docs/spike-native.md.

#[cfg(feature = "android")]
mod android;
pub mod app;
#[cfg(feature = "compile")]
pub mod compile;
pub mod css;
pub mod engine;
pub mod html;
pub mod ops;

pub use app::App;
pub use engine::{ApproxText, Engine, TextMeasure};
