package dev.stencilrs.spike

/**
 * The benchmark steps both activities run, in order: (name, JS run on the `row-list` element).
 * The web page (native/web/main.ts) has the same list.
 */
object Bench {
    const val TAG = "StencilBench"
    val steps = listOf(
        "select a row" to "selected = 5",
        "swap rows" to "swap()",
        "update every 10th" to "updateTenth()",
        "remove every 10th" to "removeTenth()",
        "replace 1,000 rows" to "replace()",
        "append 1,000 rows" to "append()",
    )
}
