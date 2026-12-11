package dev.stencilrs.spike

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ScrollView
import android.widget.TextView
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.roundToInt

/** Where a view goes in its [FrameBox], in device px. Taffy computed it; nothing here measures. */
class FrameParams : ViewGroup.LayoutParams(0, 0) {
    var l = 0
    var t = 0
    var r = 0
    var b = 0
}

/** A view group that places each child at its [FrameParams]: the native side of an element. */
open class FrameBox(context: Context) : ViewGroup(context) {
    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        for (i in 0 until childCount) {
            val c = getChildAt(i)
            val p = c.layoutParams as? FrameParams ?: continue
            c.measure(MeasureSpec.makeMeasureSpec(p.r - p.l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(p.b - p.t, MeasureSpec.EXACTLY))
        }
        val lp = layoutParams
        val w = if (lp is FrameParams) lp.r - lp.l else if (lp != null && lp.width >= 0) lp.width else MeasureSpec.getSize(widthSpec)
        val h = if (lp is FrameParams) lp.b - lp.t else if (lp != null && lp.height >= 0) lp.height else MeasureSpec.getSize(heightSpec)
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        for (i in 0 until childCount) {
            val c = getChildAt(i)
            val p = c.layoutParams as? FrameParams ?: continue
            c.layout(p.l, p.t, p.r, p.b)
        }
    }

    override fun checkLayoutParams(p: LayoutParams?) = p is FrameParams
    override fun generateDefaultLayoutParams(): LayoutParams = FrameParams()
    override fun shouldDelayChildPressedState() = false
}

/** An element with `overflow: scroll`: a scroll view around a [FrameBox] sized to the content. */
class ScrollBox(context: Context) : ScrollView(context) {
    val content = FrameBox(context)

    init {
        isFillViewport = false
        addView(content, FrameLayout.LayoutParams(0, 0))
    }
}

/** Applies the Rust core's mount ops (native/core/src/ops.rs) to Android views. */
class NativeRenderer(
    private val root: FrameBox,
    private val density: Float,
    private val measurer: TextMeasurer,
    private val onEvent: (Int, String) -> Unit,
) {
    private val views = HashMap<Int, View>()
    private val ctx = root.context
    var viewCount = 0
        private set

    fun apply(ops: ByteArray) {
        val b = ByteBuffer.wrap(ops).order(ByteOrder.LITTLE_ENDIAN)
        while (b.hasRemaining()) {
            val code = b.get().toInt()
            val id = b.int
            when (code) {
                1 -> create(id, b.get().toInt())
                2 -> attach(id, b.int)
                3 -> views[id]?.let { detach(it) }
                4 -> frame(id, b.float, b.float, b.float, b.float)
                5 -> paint(id, b.int, b.int, b.float, b.short.toInt(), b.get().toInt(), b.float, b.float, b.int, b.float, b.float)
                6 -> (views[id] as? TextView)?.text = str(b)
                7 -> listen(id, str(b))
                8 -> views.remove(id)?.let {
                    detach(it)
                    viewCount--
                }
                9 -> content(id, b.float, b.float)
                10 -> attr(id, str(b), str(b))
                else -> error("unknown op $code")
            }
        }
    }

    private fun str(b: ByteBuffer): String {
        val n = b.int
        val s = String(b.array(), b.position(), n, Charsets.UTF_8)
        b.position(b.position() + n)
        return s
    }

    private fun create(id: Int, kind: Int) {
        val v: View = when (kind) {
            1 -> TextView(ctx).apply {
                includeFontPadding = false
                setPadding(0, 0, 0, 0)
            }
            2 -> ImageView(ctx)
            3 -> EditText(ctx).apply { setPadding(0, 0, 0, 0); background = null }
            4 -> ScrollBox(ctx)
            else -> FrameBox(ctx)
        }
        v.layoutParams = FrameParams()
        views[id] = v
        viewCount++
    }

    private fun container(parent: Int): ViewGroup = when (val p = if (parent == 0) root else views[parent]) {
        is ScrollBox -> p.content
        is ViewGroup -> p
        else -> error("view $parent can't hold children")
    }

    private fun attach(parent: Int, child: Int) {
        val v = views[child] ?: return
        val c = container(parent)
        if (v.parent === c) return
        detach(v)
        c.addView(v)
    }

    private fun detach(v: View) {
        (v.parent as? ViewGroup)?.removeView(v)
    }

    private fun frame(id: Int, x: Float, y: Float, w: Float, h: Float) {
        val v = views[id] ?: return
        val p = v.layoutParams as FrameParams
        p.l = (x * density).roundToInt()
        p.t = (y * density).roundToInt()
        // Text is measured with ceil: round its box up, so a line never wraps by a pixel.
        if (v is TextView) {
            p.r = p.l + ceil(w * density).toInt()
            p.b = p.t + ceil(h * density).toInt()
        } else {
            p.r = ((x + w) * density).roundToInt()
            p.b = ((y + h) * density).roundToInt()
        }
        v.requestLayout()
    }

    private fun content(id: Int, w: Float, h: Float) {
        val s = views[id] as? ScrollBox ?: return
        s.content.layoutParams = FrameLayout.LayoutParams((w * density).roundToInt(), (h * density).roundToInt())
    }

    private fun paint(id: Int, bg: Int, color: Int, fontSize: Float, weight: Int, align: Int, radius: Float, borderWidth: Float, borderColor: Int, opacity: Float, lineHeight: Float) {
        val v = views[id] ?: return
        if (v is TextView) {
            v.setTextColor(color)
            v.setTextSize(TypedValue.COMPLEX_UNIT_PX, fontSize * density)
            v.typeface = measurer.typeface(weight)
            v.gravity = when (align) {
                1 -> Gravity.CENTER_HORIZONTAL
                2 -> Gravity.END
                else -> Gravity.START
            }
            if (lineHeight > 0) v.setLineHeight((lineHeight * density).roundToInt())
        }
        if (bg != 0 || borderWidth > 0 || radius > 0) {
            v.background = GradientDrawable().apply {
                setColor(bg)
                cornerRadius = radius * density
                if (borderWidth > 0) setStroke((borderWidth * density).roundToInt().coerceAtLeast(1), borderColor)
            }
        } else if (v !is TextView) {
            v.background = null
        }
        v.alpha = opacity
    }

    private fun listen(id: Int, event: String) {
        val v = views[id] ?: return
        when (event) {
            "click" -> v.setOnClickListener { onEvent(id, "click") }
        }
    }

    private fun attr(id: Int, name: String, value: String) {
        val v = views[id] ?: return
        when {
            v is EditText && name == "value" -> if (v.text.toString() != value) v.setText(value)
            v is EditText && name == "placeholder" -> v.hint = value
            // Images: not loaded in the spike.
        }
    }
}
