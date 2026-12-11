package com.newflix.tv

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.FragmentActivity

/**
 * Hosts the same /tv UI as the PC browser so the Fire Stick matches exactly.
 * Play requests are handed to ExoPlayer via [NewflixBridge].
 */
class MainActivity : FragmentActivity() {
    companion object {
        @Volatile
        var pendingRefresh: Boolean = false
    }

    private lateinit var web: WebView
    private lateinit var loading: ProgressBar
    private lateinit var errorView: TextView
    private var pageLoadedOnce = false
    private val mainHandler = Handler(Looper.getMainLooper())

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyServerUrlFromIntent(intent)
        setContentView(R.layout.activity_home)

        web = findViewById(R.id.web)
        loading = findViewById(R.id.loading)
        errorView = findViewById(R.id.error)

        web.setBackgroundColor(Color.parseColor("#07090D"))
        WebView.setWebContentsDebuggingEnabled(true)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            // Avoid stale /tv JS while iterating on Fire Stick rendering.
            cacheMode = WebSettings.LOAD_NO_CACHE
            userAgentString = "$userAgentString NewflixFireTV/0.1"
        }
        web.addJavascriptInterface(NewflixBridge(), "NewflixNative")
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                Log.i(
                    "NewflixWeb",
                    "${consoleMessage?.message()} @${consoleMessage?.sourceId()}:${consoleMessage?.lineNumber()}",
                )
                return true
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                loading.visibility = View.GONE
                errorView.visibility = View.GONE
                pageLoadedOnce = true
                injectNativeHooks()
                // If splash/boot raced, force home content after a beat.
                mainHandler.postDelayed({ ensureHomeContent() }, 2800)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                if (request?.isForMainFrame == true) {
                    loading.visibility = View.GONE
                    errorView.visibility = View.VISIBLE
                    errorView.text = getString(R.string.error_load_hint) +
                        "\n\n" + Prefs.baseUrl(this@MainActivity) + "/tv/" +
                        "\n\nMenu = Server settings"
                }
            }
        }

        loadTvUi()
    }

    override fun onResume() {
        super.onResume()
        if (!pageLoadedOnce) return
        if (pendingRefresh) {
            pendingRefresh = false
            web.clearCache(true)
            loadTvUi()
            return
        }
        // Reload if the server base URL changed in Settings.
        val base = Prefs.baseUrl(this)
        val current = web.url.orEmpty()
        if (current.isNotBlank() && !current.startsWith(base)) {
            web.clearCache(true)
            loadTvUi()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (applyServerUrlFromIntent(intent) && ::web.isInitialized) {
            loadTvUi()
        }
    }

    /**
     * Allows Admin/ADB prod installer to push & auto-configure the server URL:
     *   adb shell am start -n com.newflix.tv/.MainActivity --es server_url http://PROD_IP:8787
     */
    private fun applyServerUrlFromIntent(intent: Intent?): Boolean {
        val incoming = intent?.getStringExtra("server_url")?.trim().orEmpty()
        if (incoming.startsWith("http://") || incoming.startsWith("https://")) {
            val cleaned = incoming.trimEnd('/')
            if (cleaned != Prefs.baseUrl(this)) {
                Prefs.setBaseUrl(this, cleaned)
                Log.i("Newflix", "Configured server_url from intent: $cleaned")
                return true
            }
        }
        return false
    }

    private fun loadTvUi() {
        loading.visibility = View.VISIBLE
        errorView.visibility = View.GONE
        val url = Prefs.baseUrl(this).trimEnd('/') + "/tv/?client=firetv"
        web.loadUrl(url)
    }

    private fun injectNativeHooks() {
        val js = """
            (function() {
              window.__newflixNativeReady = true;
              var tag = document.querySelector('.preview-tag');
              if (tag) tag.remove();
              if (typeof openPlayer === 'function') {
                window.openPlayer = function(title, src, options) {
                  options = options || {};
                  var kind = options.episodeId ? 'episode' : 'movie';
                  var id = options.episodeId || options.movieId || 0;
                  var startAt = options.startAt || 0;
                  NewflixNative.play(
                    String(title || ''),
                    String(src || ''),
                    kind,
                    String(id),
                    Number(startAt) || 0
                  );
                };
              }
            })();
        """.trimIndent()
        web.evaluateJavascript(js, null)
    }

    private fun ensureHomeContent() {
        val js = """
            (function() {
              var screen = document.getElementById('screen');
              if (!screen) return 'no-screen';
              var has = !!(screen.querySelector('.hero') || screen.querySelector('.row') || screen.querySelector('.empty'));
              if (has) return 'ok:' + screen.children.length;
              if (typeof showHome === 'function') {
                Promise.resolve(showHome()).catch(function(e) {
                  screen.innerHTML = '<div class="empty">Could not load library: ' + (e && e.message ? e.message : e) + '</div>';
                });
                return 'retried';
              }
              return 'no-showHome';
            })();
        """.trimIndent()
        web.evaluateJavascript(js) { result ->
            Log.i("NewflixWeb", "ensureHomeContent=$result")
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU || keyCode == KeyEvent.KEYCODE_INFO) {
            startActivity(Intent(this, SettingsActivity::class.java))
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && web.canGoBack()) {
            web.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        web.destroy()
        super.onDestroy()
    }

    inner class NewflixBridge {
        @JavascriptInterface
        fun openMenu() {
            runOnUiThread {
                startActivity(Intent(this@MainActivity, SettingsActivity::class.java))
            }
        }

        @JavascriptInterface
        fun play(title: String, src: String, kind: String, id: String, startAt: Double) {
            runOnUiThread {
                val mediaId = id.toLongOrNull() ?: -1L
                if (src.isBlank()) {
                    Toast.makeText(this@MainActivity, R.string.error_play, Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                startActivity(
                    Intent(this@MainActivity, PlayerActivity::class.java)
                        .putExtra(PlayerActivity.EXTRA_TITLE, title)
                        .putExtra(PlayerActivity.EXTRA_PLAY_URL, src)
                        .putExtra(PlayerActivity.EXTRA_KIND, kind)
                        .putExtra(PlayerActivity.EXTRA_MEDIA_ID, mediaId)
                        .putExtra(PlayerActivity.EXTRA_START_AT, startAt.toLong()),
                )
            }
        }
    }
}
