package dev.stencilrs.spike

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.ViewTreeObserver

/**
 * Components as native views: QuickJS runs them, the Rust core lays them out, [NativeRenderer]
 * applies the ops. Extras: `tag` (default `row-list`), `bench` (run [Bench.steps] after the first
 * frame and log timings under [Bench.TAG]).
 */
class NativeActivity : Activity() {
    private var handle = 0L
    private lateinit var root: FrameBox
    private lateinit var renderer: NativeRenderer
    private lateinit var measurer: TextMeasurer
    private var density = 1f
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val t0 = SystemClock.elapsedRealtimeNanos()
        density = resources.displayMetrics.density
        root = FrameBox(this)
        setContentView(root)
        val tag = intent.getStringExtra("tag") ?: "row-list"
        val names = arrayOf("row-list", "my-counter")
        val codes = names.map { n -> assets.open("native/$n.js").bufferedReader().use { it.readText() } }.toTypedArray()
        val t1 = SystemClock.elapsedRealtimeNanos()
        handle = StencilNative.nativeCreate(names, codes)
        val t2 = SystemClock.elapsedRealtimeNanos()
        measurer = TextMeasurer(density)
        renderer = NativeRenderer(root, density, measurer) { id, ev ->
            StencilNative.nativeDispatch(handle, id, ev)
            commit()
        }
        StencilNative.nativeMount(handle, tag)
        val t3 = SystemClock.elapsedRealtimeNanos()
        log("startup read assets=${ms(t1 - t0)} quickjs+modules=${ms(t2 - t1)} mount(js)=${ms(t3 - t2)}")

        var mounted = false
        root.addOnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
            if (r - l != or - ol || b - t != ob - ot) {
                val c0 = SystemClock.elapsedRealtimeNanos()
                val (commitNs, applyNs, size) = commit()
                if (!mounted) {
                    mounted = true
                    log("first commit=${ms(commitNs)} apply=${ms(applyNs)} ops=${size}B views=${renderer.viewCount} ${StencilNative.nativeStats(handle)} since onCreate=${ms(c0 + commitNs + applyNs - t0)}")
                    onFirstDraw {
                        reportFullyDrawn()
                        log("first frame drawn since onCreate=${ms(SystemClock.elapsedRealtimeNanos() - t0)}")
                        if (intent.getBooleanExtra("bench", false)) main.postDelayed({ runBench(0) }, 1000)
                    }
                }
            }
        }
    }

    private fun commit(): Triple<Long, Long, Int> {
        val w = root.width / density
        val h = root.height / density
        val a = SystemClock.elapsedRealtimeNanos()
        val ops = StencilNative.nativeCommit(handle, w, h, measurer)
        val b = SystemClock.elapsedRealtimeNanos()
        renderer.apply(ops)
        val c = SystemClock.elapsedRealtimeNanos()
        return Triple(b - a, c - b, ops.size)
    }

    private fun onFirstDraw(f: () -> Unit) {
        val vto = root.viewTreeObserver
        vto.addOnDrawListener(object : ViewTreeObserver.OnDrawListener {
            var done = false
            override fun onDraw() {
                if (done) return
                done = true
                main.post {
                    root.viewTreeObserver.removeOnDrawListener(this)
                    f()
                }
            }
        })
    }

    /** One step: run its JS, commit, apply; then the time to the end of the next frame. */
    private fun runBench(i: Int) {
        if (i >= Bench.steps.size) {
            log("bench done")
            return
        }
        val (name, js) = Bench.steps[i]
        val t0 = SystemClock.elapsedRealtimeNanos()
        StencilNative.nativeEval(handle, "__rs_find('row-list').$js")
        val t1 = SystemClock.elapsedRealtimeNanos()
        val (commitNs, applyNs, size) = commit()
        val stats = StencilNative.nativeStats(handle)
        Choreographer.getInstance().postFrameCallback {
            // Runs before this frame's traversal; a message at the front of the queue runs after it.
            main.postAtFrontOfQueue {
                val t2 = SystemClock.elapsedRealtimeNanos()
                log("step \"$name\" js=${ms(t1 - t0)} commit=${ms(commitNs)} apply=${ms(applyNs)} total_to_frame=${ms(t2 - t0)} ops=${size}B $stats")
                main.postDelayed({ runBench(i + 1) }, 500)
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        StencilNative.nativeDestroy(handle)
        handle = 0
    }

    private fun ms(ns: Long) = "%.2fms".format(ns / 1e6)
    private fun log(s: String) = Log.i(Bench.TAG, "native $s")
}
