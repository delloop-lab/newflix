package com.newflix.tv

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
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
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.fragment.app.FragmentActivity

/**
 * Hosts the same /tv UI as the PC browser so the Fire Stick matches exactly.
 * Play requests are handed to ExoPlayer via [NewflixBridge].
 */
class MainActivity : FragmentActivity() {
    companion object {
        @Volatile
        var pendingRefresh: Boolean = false
        private var startupOpenerRequested = false
    }

    private lateinit var web: WebView
    private lateinit var loading: View
    private lateinit var loadingLogo: View
    private lateinit var errorView: TextView
    private var pageLoadedOnce = false
    private var exitDialog: AlertDialog? = null
    private var backHandling = false
    private val mainHandler = Handler(Looper.getMainLooper())

    private val playerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode != RESULT_OK) return@registerForActivityResult
            val data = result.data ?: return@registerForActivityResult
            val kind = data.getStringExtra(PlayerActivity.EXTRA_SEE_MORE_KIND) ?: return@registerForActivityResult
            val id = data.getLongExtra(PlayerActivity.EXTRA_SEE_MORE_ID, -1L)
            if (id <= 0L) return@registerForActivityResult
            val safeKind = if (kind == "series") "series" else "movie"
            val js =
                "window.__picseeSeeMore && window.__picseeSeeMore('${safeKind}', $id);"
            web.evaluateJavascript(js, null)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyServerUrlFromIntent(intent)
        setContentView(R.layout.activity_home)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    requestBackNavigation()
                }
            },
        )

        web = findViewById(R.id.web)
        loading = findViewById(R.id.loading)
        loadingLogo = findViewById(R.id.loading_logo)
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
            // Server sends ETags and /tv assets carry ?v= cache-busters, so revalidate instead of re-downloading.
            cacheMode = WebSettings.LOAD_DEFAULT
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
        val coldStart = !startupOpenerRequested
        startupOpenerRequested = true
        // Never show the static wordmark loader — cold start uses the animated
        // WebView opener, and overlapping the two looks like a double logo.
        loadingLogo.visibility = View.GONE
        loading.visibility = View.VISIBLE
        errorView.visibility = View.GONE
        val opener = if (coldStart) "&opener=1" else ""
        val url = Prefs.baseUrl(this).trimEnd('/') + "/tv/?client=firetv$opener"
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
                  var seeMoreId = options.episodeId
                    ? (options.seriesId || 0)
                    : (options.movieId || 0);
                  NewflixNative.play(
                    String(title || ''),
                    String(src || ''),
                    kind,
                    String(id),
                    Number(startAt) || 0,
                    String(seeMoreId || 0)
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
        // Never let Back finish the activity here — OnBackPressedCallback asks to confirm exit.
        return super.onKeyDown(keyCode, event)
    }

    private fun requestBackNavigation() {
        if (exitDialog?.isShowing == true || backHandling) return
        if (!::web.isInitialized || !pageLoadedOnce) {
            confirmExitApp()
            return
        }

        backHandling = true
        val safety =
            Runnable {
                if (!backHandling) return@Runnable
                backHandling = false
                confirmExitApp()
            }
        mainHandler.postDelayed(safety, 900)
        val js =
            """
            (function() {
              try {
                if (typeof window.__picseeHandleBack === 'function') {
                  return window.__picseeHandleBack() ? 'handled' : 'exit';
                }
              } catch (e) {}
              return 'exit';
            })();
            """.trimIndent()
        web.evaluateJavascript(js) { raw ->
            mainHandler.removeCallbacks(safety)
            if (!backHandling) return@evaluateJavascript
            backHandling = false
            val result = raw?.trim('"')?.lowercase().orEmpty()
            if (result == "handled") return@evaluateJavascript
            confirmExitApp()
        }
    }

    private fun confirmExitApp() {
        if (exitDialog?.isShowing == true) return
        val dialog =
            AlertDialog.Builder(this)
                .setTitle(R.string.exit_title)
                .setMessage(R.string.exit_message)
                .setPositiveButton(R.string.exit_confirm) { _, _ ->
                    startupOpenerRequested = false
                    finish()
                }
                .setNegativeButton(R.string.exit_cancel, null)
                .setOnDismissListener {
                    exitDialog = null
                }
                .create()
        exitDialog = dialog
        dialog.show()
        // Prefer Stay so an accidental second Back doesn't quit.
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.requestFocus()
    }

    override fun onDestroy() {
        exitDialog?.dismiss()
        exitDialog = null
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

        /**
         * Open a streaming app on the Fire Stick (Netflix, Prime, etc.).
         * [providerOrPackage] may be a provider key (`prime`) or a package name.
         * Never falls through to bare https VIEW — that opens Silk instead of Netflix/Prime.
         */
        @JavascriptInterface
        fun launchStreamingApp(providerOrPackage: String, deepLinkUrl: String) {
            runOnUiThread {
                val key = providerOrPackage.trim()
                if (key.isEmpty()) return@runOnUiThread
                val packages = streamingPackagesFor(key)
                if (packages.isEmpty()) {
                    Toast
                        .makeText(
                            this@MainActivity,
                            "That streaming app is not supported",
                            Toast.LENGTH_SHORT,
                        ).show()
                    return@runOnUiThread
                }

                val link = deepLinkUrl.trim()
                if (link.isNotEmpty() && tryOpenStreamingDeepLink(key, packages, link)) {
                    return@runOnUiThread
                }

                if (launchStreamingPackages(packages)) return@runOnUiThread

                Toast
                    .makeText(
                        this@MainActivity,
                        "That streaming app is not installed",
                        Toast.LENGTH_SHORT,
                    ).show()
            }
        }

        private fun tryOpenStreamingDeepLink(
            providerOrPackage: String,
            packages: List<String>,
            link: String,
        ): Boolean {
            val key = providerOrPackage.trim().lowercase()
            val provider =
                when {
                    key == "netflix" || packages.any { it.contains("netflix") } -> "netflix"
                    key == "prime" ||
                        key == "primevideo" ||
                        key == "amazon" ||
                        packages.any { it.contains("avod") || it.contains("amazonvideo") } -> "prime"
                    else -> key
                }

            // Netflix: force ninja MainActivity so Fire OS never offers Silk for https://
            if (provider == "netflix") {
                for (pkg in packages) {
                    try {
                        val intent =
                            Intent(Intent.ACTION_VIEW, Uri.parse(link)).apply {
                                setClassName(pkg, "com.netflix.ninja.MainActivity")
                                putExtra("source", "30")
                                addFlags(
                                    Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK,
                                )
                            }
                        startActivity(intent)
                        return true
                    } catch (_: Exception) {
                        // Try next package / generic package-scoped VIEW.
                    }
                }
            }

            // Prime: prefer aiv:// / amzn:// with the Prime package — never unrestricted https.
            for (pkg in packages) {
                try {
                    val intent =
                        Intent(Intent.ACTION_VIEW, Uri.parse(link)).apply {
                            setPackage(pkg)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                    // Confirm something in this package can handle it before starting.
                    if (intent.resolveActivity(packageManager) == null) continue
                    startActivity(intent)
                    return true
                } catch (_: Exception) {
                    // Try next.
                }
            }

            // Intent URI form: intent://...#Intent;package=...;end
            if (link.startsWith("intent:", ignoreCase = true)) {
                try {
                    val intent =
                        Intent.parseUri(link, Intent.URI_INTENT_SCHEME).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                    if (intent.resolveActivity(packageManager) != null) {
                        startActivity(intent)
                        return true
                    }
                } catch (_: Exception) {
                    // Fall through.
                }
            }

            // Never start bare https/http without a package — that is what opens Silk.
            return false
        }

        private fun launchStreamingPackages(packages: List<String>): Boolean {
            for (pkg in packages) {
                val launchIntent = packageManager.getLaunchIntentForPackage(pkg) ?: continue
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    startActivity(launchIntent)
                    return true
                } catch (_: Exception) {
                    // Try next package.
                }
            }
            // Netflix Fire TV often needs an explicit component when getLaunchIntent is null.
            for (pkg in packages) {
                if (!pkg.contains("netflix")) continue
                try {
                    val intent =
                        Intent(Intent.ACTION_MAIN).apply {
                            setClassName(pkg, "com.netflix.ninja.MainActivity")
                            addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                    startActivity(intent)
                    return true
                } catch (_: Exception) {
                    try {
                        val intent =
                            Intent(Intent.ACTION_MAIN).apply {
                                setClassName(pkg, "com.netflix.ninja.MainActivity")
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                        startActivity(intent)
                        return true
                    } catch (_: Exception) {
                        // Continue.
                    }
                }
            }
            return false
        }

        private fun streamingPackagesFor(providerOrPackage: String): List<String> {
            val key = providerOrPackage.trim().lowercase()
            val byProvider =
                when (key) {
                    "netflix" -> listOf("com.netflix.ninja", "com.netflix.mediaclient")
                    "prime", "primevideo", "amazon" ->
                        listOf(
                            "com.amazon.avod.thirdpartyclient",
                            "com.amazon.amazonvideo.livingroom",
                            "com.amazon.avod",
                        )
                    "disney", "disneyplus" -> listOf("com.disney.disneyplus")
                    "apple", "appletv" -> listOf("com.apple.atve.amazon.appletv")
                    "max", "hbomax" -> listOf("com.wbd.stream", "com.hbo.hbonow")
                    else -> emptyList()
                }
            if (byProvider.isNotEmpty()) return byProvider
            // Already a package name from the web client.
            return if (key.contains('.')) listOf(providerOrPackage.trim()) else emptyList()
        }

        @JavascriptInterface
        fun play(
            title: String,
            src: String,
            kind: String,
            id: String,
            startAt: Double,
            seeMoreId: String,
        ) {
            runOnUiThread {
                val mediaId = id.toLongOrNull() ?: -1L
                if (src.isBlank()) {
                    Toast.makeText(this@MainActivity, R.string.error_play, Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                val openId = seeMoreId.toLongOrNull() ?: 0L
                val seeMoreKind =
                    when {
                        kind == "episode" && openId > 0L -> "series"
                        kind == "movie" -> "movie"
                        openId > 0L -> "movie"
                        else -> ""
                    }
                playerLauncher.launch(
                    Intent(this@MainActivity, PlayerActivity::class.java)
                        .putExtra(PlayerActivity.EXTRA_TITLE, title)
                        .putExtra(PlayerActivity.EXTRA_PLAY_URL, src)
                        .putExtra(PlayerActivity.EXTRA_KIND, kind)
                        .putExtra(PlayerActivity.EXTRA_MEDIA_ID, mediaId)
                        .putExtra(PlayerActivity.EXTRA_START_AT, startAt.toLong())
                        .putExtra(PlayerActivity.EXTRA_SEE_MORE_KIND, seeMoreKind)
                        .putExtra(PlayerActivity.EXTRA_SEE_MORE_ID, openId),
                )
            }
        }
    }
}
