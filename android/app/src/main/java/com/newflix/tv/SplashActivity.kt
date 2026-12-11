package com.newflix.tv

import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.content.Intent
import android.media.MediaPlayer
import android.os.Bundle
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.ImageView
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class SplashActivity : FragmentActivity() {
    private var player: MediaPlayer? = null
    private var finished = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_splash)

        val logo = findViewById<ImageView>(R.id.splash_logo)
        startPulse(logo)
        playIntroSound()

        // Any key / click skips wait once intro has started.
        findViewById<View>(R.id.splash_root).setOnClickListener { finishSplash() }
        logo.setOnClickListener { finishSplash() }

        lifecycleScope.launch {
            delay(SPLASH_MS)
            finishSplash()
        }
    }

    private fun startPulse(logo: ImageView) {
        val scaleX = ObjectAnimator.ofFloat(logo, View.SCALE_X, 0.92f, 1.06f, 1f)
        val scaleY = ObjectAnimator.ofFloat(logo, View.SCALE_Y, 0.92f, 1.06f, 1f)
        val alpha = ObjectAnimator.ofFloat(logo, View.ALPHA, 0.55f, 1f, 0.95f)
        AnimatorSet().apply {
            playTogether(scaleX, scaleY, alpha)
            duration = SPLASH_MS
            interpolator = AccelerateDecelerateInterpolator()
            start()
        }
    }

    private fun playIntroSound() {
        try {
            player = MediaPlayer.create(this, R.raw.newflix_sound)?.also { mp ->
                mp.setOnCompletionListener { /* hold until timer */ }
                mp.start()
            }
        } catch (_: Exception) {
            // Silent opener is fine if audio fails.
        }
    }

    private fun finishSplash() {
        if (finished) return
        finished = true
        try {
            player?.stop()
        } catch (_: Exception) {
        }
        player?.release()
        player = null
        startActivity(Intent(this, MainActivity::class.java))
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out)
        finish()
    }

    override fun onDestroy() {
        try {
            player?.release()
        } catch (_: Exception) {
        }
        player = null
        super.onDestroy()
    }

    companion object {
        private const val SPLASH_MS = 3200L
    }
}
