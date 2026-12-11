package dev.stencilrs.spike

/** The Rust core (native/core/src/android.rs). Every call is on the UI thread. */
object StencilNative {
    init {
        System.loadLibrary("stencilrs_native")
    }

    @JvmStatic external fun nativeCreate(names: Array<String>, codes: Array<String>): Long
    @JvmStatic external fun nativeDestroy(handle: Long)
    @JvmStatic external fun nativeMount(handle: Long, tag: String): Int
    @JvmStatic external fun nativeDispatch(handle: Long, id: Int, event: String)
    @JvmStatic external fun nativeEval(handle: Long, code: String): String
    @JvmStatic external fun nativeCommit(handle: Long, width: Float, height: Float, measurer: TextMeasurer): ByteArray
    @JvmStatic external fun nativeStats(handle: Long): String
}
