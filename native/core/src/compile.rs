//! Compiles component sources with the stencilrs transform (`ComponentExport::Stencilrs`, the
//! same output the web runtime takes). On a dev machine or in a build script, not on the device.

use stencilrs_transform::meta::Level;
use stencilrs_transform::{
    ComponentExport, DEFAULT_CORE_IMPORT_PATH, Jsx, TranspileOptions, transpile,
};

/// Compiles one `.tsx` component module to JS for the native runtime.
pub fn compile(file: &str, source: &str) -> Result<String, String> {
    let out = transpile(
        source,
        &TranspileOptions {
            file: file.into(),
            core_import_path: DEFAULT_CORE_IMPORT_PATH.into(),
            jsx: Jsx::Classic,
            resolve_imports: false,
            complex_types: false,
            source_map: false,
            transform_as_base_class: false,
            use_define_for_class_fields: true,
            page_server: false,
            component_export: ComponentExport::Stencilrs,
            component_metadata: Default::default(),
            emit_styles: true,
        },
    );
    let errors: Vec<String> = out
        .diagnostics
        .iter()
        .filter(|d| matches!(d.level, Level::Error))
        .map(|d| d.message.clone())
        .collect();
    if !errors.is_empty() {
        return Err(format!("{file}: {}", errors.join("; ")));
    }
    Ok(out.code)
}
