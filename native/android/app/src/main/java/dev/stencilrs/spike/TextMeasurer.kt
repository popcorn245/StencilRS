package dev.stencilrs.spike

import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import kotlin.math.ceil

/**
 * Measures text runs for Taffy, the way [NativeRenderer]'s text views draw them (no font
 * padding). Sizes in and out are CSS px; [density] converts.
 */
class TextMeasurer(private val density: Float) {
    private val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG)
    private val typefaces = HashMap<Int, Typeface>()

    fun typeface(weight: Int): Typeface = typefaces.getOrPut(weight) { Typeface.create(Typeface.DEFAULT, weight, false) }

    /** Called from Rust. Returns width and height (CSS px) as two float bit patterns. */
    fun measure(text: String, size: Float, weight: Int, maxWidth: Float, lineHeight: Float): Long {
        paint.textSize = size * density
        paint.typeface = typeface(weight)
        val natural = ceil(paint.measureText(text))
        val limit = if (maxWidth < 0) natural else minOf(natural, maxWidth * density)
        val width = maxOf(1, ceil(limit).toInt())
        val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(false)
        val layout = builder.build()
        var w = 0f
        for (i in 0 until layout.lineCount) w = maxOf(w, layout.getLineWidth(i))
        val h = if (lineHeight > 0) layout.lineCount * lineHeight * density else layout.height.toFloat()
        return pack(ceil(w) / density, h / density)
    }

    private fun pack(w: Float, h: Float): Long =
        (java.lang.Float.floatToRawIntBits(w).toLong() shl 32) or (java.lang.Float.floatToRawIntBits(h).toLong() and 0xffffffffL)
}
