package dev.stencilrs.spike

import android.app.Activity
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader

/**
 * The same components in a WebView, served from the APK over a local https origin the way
 * Capacitor serves an app (built by native/web, stencilrs runtime). Extras as [NativeActivity].
 */
class WebActivity : Activity() {
    private var t0 = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        t0 = SystemClock.elapsedRealtimeNanos()
        val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        val web = WebView(this)
        val t1 = SystemClock.elapsedRealtimeNanos()
        web.settings.javaScriptEnabled = true
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = loader.shouldInterceptRequest(request.url)
        }
        web.addJavascriptInterface(Bridge(), "StencilBench")
        setContentView(web)
        val tag = intent.getStringExtra("tag") ?: "row-list"
        val bench = intent.getBooleanExtra("bench", false)
        log("startup webview created=${ms(t1 - t0)}")
        web.loadUrl("https://appassets.androidplatform.net/assets/web/index.html?tag=$tag&bench=$bench")
    }

    inner class Bridge {
        /** The page's first frame with the component rendered. */
        @JavascriptInterface
        fun ready() {
            runOnUiThread {
                reportFullyDrawn()
                log("first frame drawn since onCreate=${ms(SystemClock.elapsedRealtimeNanos() - t0)}")
            }
        }

        @JavascriptInterface
        fun report(line: String) = log(line)
    }

    private fun ms(ns: Long) = "%.2fms".format(ns / 1e6)
    private fun log(s: String) = Log.i(Bench.TAG, "web $s")
}
