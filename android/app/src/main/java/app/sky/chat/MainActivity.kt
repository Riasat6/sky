package app.sky.chat

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {

    private lateinit var prefs: SharedPreferences
    private var webView: WebView? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingAudioRequest: PermissionRequest? = null

    private val iconAliases = mapOf(
        "sky" to ".IconSky",
        "notes" to ".IconNotes",
        "calculator" to ".IconCalculator",
        "weather" to ".IconWeather",
        "calendar" to ".IconCalendar",
        "dot" to ".IconDot",
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Hide app content from screenshots and Android recent-apps switcher
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        )

        prefs = getSharedPreferences("sky_prefs", MODE_PRIVATE)

        val savedUrl = prefs.getString("server_url", null)?.takeIf { it.isNotBlank() }
            ?: DEFAULT_SERVER_URL
        showWebApp(savedUrl)
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()

    private fun roundedBg(fillHex: String, strokeHex: String? = null, radiusDp: Int = 14): GradientDrawable =
        GradientDrawable().apply {
            setColor(Color.parseColor(fillHex))
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeHex != null) setStroke(dp(1), Color.parseColor(strokeHex))
        }

    private fun showServerSetup(errorMessage: String?) {
        webView?.destroy()
        webView = null

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            fitsSystemWindows = true
            setBackgroundColor(Color.parseColor("#F4FAFF"))
            setPadding(dp(24), dp(24), dp(24), dp(24))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#FFFFFF", "#D6E9F8", 20)
            setPadding(dp(22), dp(24), dp(22), dp(22))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        val title = TextView(this).apply {
            text = "Sky"
            setTextColor(Color.parseColor("#123047"))
            textSize = 24f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }

        val sub = TextView(this).apply {
            text = "Enter your private HTTPS server link"
            setTextColor(Color.parseColor("#58758C"))
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(18))
        }

        val input = EditText(this).apply {
            hint = "https://your-app.up.railway.app"
            setText(prefs.getString("server_url", null)?.takeIf { it.isNotBlank() } ?: DEFAULT_SERVER_URL)
            setTextColor(Color.parseColor("#123047"))
            setHintTextColor(Color.parseColor("#8CA6BA"))
            setSingleLine(true)
            background = roundedBg("#F4FAFF", "#D6E9F8", 12)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        val errorView = TextView(this).apply {
            text = errorMessage ?: ""
            setTextColor(Color.parseColor("#C94452"))
            textSize = 13f
            visibility = if (errorMessage.isNullOrBlank()) View.GONE else View.VISIBLE
            setPadding(0, dp(10), 0, 0)
        }

        val btn = Button(this).apply {
            text = "Connect"
            isAllCaps = false
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            background = roundedBg("#2F9CE4", null, 12)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(48)
            ).apply { topMargin = dp(14) }
            setOnClickListener {
                var url = input.text.toString().trim()
                if (!url.startsWith("https://")) {
                    errorView.text = "Please use an https:// link (required for encryption)."
                    errorView.visibility = View.VISIBLE
                    return@setOnClickListener
                }
                if (url.endsWith("/")) url = url.dropLast(1)
                prefs.edit().putString("server_url", url).apply()
                showWebApp(url)
            }
        }

        card.addView(title)
        card.addView(sub)
        card.addView(input)
        card.addView(errorView)
        card.addView(btn)
        root.addView(card)
        setContentView(root)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWebApp(baseUrl: String) {
        val wv = WebView(this).apply {
            fitsSystemWindows = true
            setBackgroundColor(Color.parseColor("#F4FAFF"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.userAgentString = settings.userAgentString + " SkyAndroidApp/1.0"

            addJavascriptInterface(SkyNativeBridge(baseUrl), "SkyNative")

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val target = request.url
                    val allowedHost = Uri.parse(baseUrl).host
                    return if (target.host == allowedHost && target.scheme == "https") {
                        false
                    } else {
                        try {
                            startActivity(Intent(Intent.ACTION_VIEW, target))
                        } catch (_: Exception) {
                        }
                        true
                    }
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError
                ) {
                    if (request.isForMainFrame) {
                        runOnUiThread {
                            showServerSetup("Could not reach $baseUrl. Check your link and internet.")
                        }
                    }
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (!wantsAudio) {
                        request.deny()
                        return
                    }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        pendingAudioRequest = request
                        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
                    }
                }

                override fun onShowFileChooser(
                    webView: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    fileChooserParams: FileChooserParams
                ): Boolean {
                    fileCallback?.onReceiveValue(null)
                    fileCallback = callback
                    return try {
                        startActivityForResult(fileChooserParams.createIntent(), REQ_FILE)
                        true
                    } catch (_: Exception) {
                        fileCallback = null
                        false
                    }
                }
            }
        }

        webView = wv
        setContentView(wv)
        wv.loadUrl(baseUrl)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO) {
            val req = pendingAudioRequest
            pendingAudioRequest = null
            if (req != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else {
                    req.deny()
                }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE) {
            val results: Array<Uri>? = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            fileCallback?.onReceiveValue(results)
            fileCallback = null
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val wv = webView
        if (wv != null && wv.canGoBack()) {
            wv.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onPause() {
        super.onPause()
        webView?.evaluateJavascript("document.dispatchEvent(new Event('visibilitychange'));", null)
    }

    override fun onDestroy() {
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    inner class SkyNativeBridge(private val originUrl: String) {
        private val allowedHost = Uri.parse(originUrl).host

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getCurrentIcon(): String = prefs.getString("active_icon", "sky") ?: "sky"

        @JavascriptInterface
        fun setIcon(preset: String): Boolean {
            if (!iconAliases.containsKey(preset)) return false
            val current = prefs.getString("active_icon", "sky") ?: "sky"
            if (current == preset) return true

            runOnUiThread {
                val currentOriginHost = runCatching { Uri.parse(webView?.url).host }.getOrNull()
                if (currentOriginHost != allowedHost) return@runOnUiThread
                val pm = packageManager
                val pkg = packageName
                for ((key, alias) in iconAliases) {
                    val state = if (key == preset) {
                        PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    } else {
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                    }
                    pm.setComponentEnabledSetting(
                        ComponentName(pkg, "$pkg$alias"),
                        state,
                        PackageManager.DONT_KILL_APP
                    )
                }
                prefs.edit().putString("active_icon", preset).apply()
            }
            return true
        }

        @JavascriptInterface
        fun resetServerUrl() {
            runOnUiThread {
                prefs.edit().remove("server_url").apply()
                showServerSetup(null)
            }
        }
    }

    companion object {
        private const val DEFAULT_SERVER_URL = "https://sky-app-production-9017cea1.up.railway.app"
        private const val REQ_AUDIO = 1001
        private const val REQ_FILE = 1002
    }
}
