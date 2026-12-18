package com.newflix.tv

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

@UnstableApi
class PlayerActivity : FragmentActivity() {
    private var player: ExoPlayer? = null
    private var progressJob: Job? = null
    private var uiTickerJob: Job? = null
    private var mediaId: Long = -1
    private var mediaKind: String = "movie"

    private enum class LoadingMode { STARTUP, BUFFERING }

    private var waitingForFirstFrame = true
    private var loadingMode: LoadingMode? = null
    private var loadingJob: Job? = null
    private lateinit var loadingOverlay: View
    private lateinit var loadingLabel: TextView
    private lateinit var playerView: PlayerView
    private lateinit var hud: View
    private lateinit var subtitlePanel: View
    private lateinit var seekBar: SeekBar
    private lateinit var txtPosition: TextView
    private lateinit var txtDuration: TextView
    private lateinit var txtTitle: TextView
    private lateinit var txtScrubHint: TextView
    private lateinit var txtSpeed: TextView
    private lateinit var txtSubPreview: TextView
    private lateinit var btnBack: ImageButton
    private lateinit var btnPlayPause: ImageButton
    private lateinit var btnRw10: ImageButton
    private lateinit var btnFf10: ImageButton
    private lateinit var btnRestart: ImageButton
    private lateinit var btnSubtitles: ImageButton
    private lateinit var btnSpeed: View
    private lateinit var btnNextEpisode: Button
    private lateinit var btnSeeMore: Button
    private lateinit var btnSkipSegment: Button
    private var seeMoreKind: String = ""
    private var seeMoreId: Long = -1L
    private lateinit var nextEpisodeCard: View
    private lateinit var txtNextEpisodeTitle: TextView
    private lateinit var txtNextEpisodeCountdown: TextView
    private lateinit var btnPlayNextNow: Button
    private lateinit var btnCancelNextEpisode: Button
    private lateinit var btnSubDone: Button
    private lateinit var audioTracksContainer: LinearLayout
    private lateinit var tracksContainer: LinearLayout
    private lateinit var sizesContainer: LinearLayout
    private lateinit var colorsContainer: LinearLayout
    private lateinit var bgContainer: LinearLayout

    private var nextEpisode: NextEpisodeInfo? = null
    private var nextPromptDismissed = false
    private var nextAutoplaySecondsLeft = 0
    private var selectedAudioGroupIndex: Int = 0
    private var skipSegments: SkipSegments? = null
    private val skipDismissed = mutableSetOf<String>()
    private var activeSkipKind: String? = null
    private var playbackStartAtSec: Long = 0L
    private var skipFocusOffered = false

    private val handler = Handler(Looper.getMainLooper())
    private val hideHudRunnable = Runnable { hideHud() }
    private val nextAutoplayTickRunnable = Runnable { onNextAutoplayTick() }

    private var pendingSeekMs: Long? = null
    private val commitSeekRunnable = Runnable { commitPendingSeek() }

    private val speeds = floatArrayOf(1.0f, 1.25f, 1.5f, 0.75f)
    private var speedIndex = 0

    private var loadedSubtitleTracks: List<SubtitleTrack> = emptyList()
    private var selectedTrackIndex: Int = 0 // -1 = Off, 0+ = track index

    private val sizeLabels = listOf("Small", "Medium", "Large", "XL")
    private val sizeSpValues = floatArrayOf(20f, 28f, 36f, 44f)

    private val colorLabels = listOf("White", "Yellow", "Cyan", "Green")
    private val colorValues = intArrayOf(
        Color.WHITE,
        0xFFFFE600.toInt(),
        0xFF00F0FF.toInt(),
        0xFF6BFF8E.toInt(),
    )

    private val bgLabels = listOf("None", "Semi", "Black")
    private val bgValues = intArrayOf(
        0x00000000,
        0x99000000.toInt(),
        0xE6000000.toInt(),
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)

        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        val playPath = intent.getStringExtra(EXTRA_PLAY_URL)
        mediaKind = intent.getStringExtra(EXTRA_KIND) ?: "movie"
        mediaId = intent.getLongExtra(EXTRA_MEDIA_ID, -1L)
        seeMoreKind = intent.getStringExtra(EXTRA_SEE_MORE_KIND).orEmpty()
        seeMoreId = intent.getLongExtra(EXTRA_SEE_MORE_ID, -1L)
        val startAt = intent.getLongExtra(EXTRA_START_AT, 0L)
        playbackStartAtSec = startAt.coerceAtLeast(0L)
        skipDismissed.clear()
        activeSkipKind = null
        skipSegments = null
        skipFocusOffered = false

        if (playPath.isNullOrBlank()) {
            Toast.makeText(this, R.string.error_play, Toast.LENGTH_LONG).show()
            finish()
            return
        }

        val absolute = ApiClient(this).absoluteUrl(playPath)
        if (absolute == null) {
            Toast.makeText(this, R.string.error_play, Toast.LENGTH_LONG).show()
            finish()
            return
        }

        bindViews(title)
        selectedTrackIndex = if (Prefs.subtitleEnabled(this)) 0 else -1

        val exo = ExoPlayer.Builder(this).build().also { player = it }
        playerView.player = exo
        applyCaptionStyle()

        exo.trackSelectionParameters = exo.trackSelectionParameters
            .buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !Prefs.subtitleEnabled(this))
            .setPreferredTextLanguage("en")
            .build()

        exo.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying && !exo.currentTracks.containsType(C.TRACK_TYPE_VIDEO)) {
                    // Audio-only items won't send a first-video-frame callback.
                    waitingForFirstFrame = false
                    updatePlaybackLoading(exo)
                }
                updatePlayPauseIcon()
                if (isPlaying && subtitlePanel.visibility != View.VISIBLE) {
                    scheduleHudHide()
                } else {
                    handler.removeCallbacks(hideHudRunnable)
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                updateTimelineUi()
                if (playbackState == Player.STATE_ENDED && nextEpisode != null) {
                    showNextEpisodePrompt(forceFocus = true)
                }
            }

            override fun onRenderedFirstFrame() {
                waitingForFirstFrame = false
                updatePlaybackLoading(exo)
            }

            override fun onEvents(player: Player, events: Player.Events) {
                if (events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED) ||
                    events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED)
                ) {
                    updatePlaybackLoading(player)
                }
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                setPlaybackLoading(null)
                Toast.makeText(
                    this@PlayerActivity,
                    getString(R.string.error_play) + "\n${error.message}",
                    Toast.LENGTH_LONG,
                ).show()
            }

            override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
                applySubtitleTrackSelection()
                if (subtitlePanel.visibility == View.VISIBLE) {
                    rebuildSubtitlePanel()
                }
            }
        })

        // Show startup feedback even while the player is still looking up subtitles.
        exo.playWhenReady = true
        updatePlaybackLoading(exo)

        if (mediaKind == "episode" && mediaId >= 0) {
            lifecycleScope.launch {
                val nextEp = withContext(Dispatchers.IO) {
                    try {
                        ApiClient(this@PlayerActivity).fetchNextEpisode(mediaId)
                    } catch (_: Exception) {
                        null
                    }
                }
                nextEpisode = nextEp
                if (nextEp != null) {
                    btnNextEpisode.visibility = View.VISIBLE
                    txtNextEpisodeTitle.text = nextEp.title
                }
            }
        }

        if (mediaId >= 0) {
            lifecycleScope.launch {
                val segments = withContext(Dispatchers.IO) {
                    ApiClient(this@PlayerActivity).fetchSkipSegments(mediaKind, mediaId)
                }
                skipSegments = segments
                val startSec = playbackStartAtSec.toDouble()
                for (kind in listOf("intro", "recap", "credits")) {
                    val seg = segmentForKind(kind) ?: continue
                    val end = seg.endSec
                    if (end == null) {
                        if (startSec >= seg.startSec + 2.0) skipDismissed.add(kind)
                    } else if (startSec >= end - 1.0) {
                        skipDismissed.add(kind)
                    }
                }
                updateSkipSegmentButton()
            }
        }

        lifecycleScope.launch {
            val subtitlesJob = async(Dispatchers.IO) { loadSubtitleConfigs(mediaKind, mediaId) }
            // Sideloaded subtitles must be attached before prepare(); don't let a slow lookup hold playback.
            val (tracks, subtitleConfigs) = withTimeoutOrNull(SUBTITLE_WAIT_MS) { subtitlesJob.await() }
                ?: (emptyList<SubtitleTrack>() to emptyList())
            loadedSubtitleTracks = tracks
            rebuildSubtitlePanel()

            val mediaItem = MediaItem.Builder()
                .setUri(absolute)
                .setSubtitleConfigurations(subtitleConfigs)
                .build()
            exo.setMediaItem(mediaItem)
            exo.prepare()

            if (startAt > 15) {
                exo.addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(playbackState: Int) {
                        if (playbackState != Player.STATE_READY) return
                        val durationMs = exo.duration
                        val seekMs = startAt * 1000
                        val safe =
                            durationMs <= 0 ||
                                (seekMs < durationMs * 0.85 && durationMs - seekMs > 60_000)
                        if (safe) exo.seekTo(seekMs)
                        exo.removeListener(this)
                    }
                })
            }
        }

        showHud(focusTarget = btnPlayPause)
        startUiTicker()
        startProgressLoop()
    }

    private fun updatePlaybackLoading(player: Player) {
        val mode = when {
            player.playerError != null || !player.playWhenReady || player.playbackState == Player.STATE_ENDED -> null
            waitingForFirstFrame -> LoadingMode.STARTUP
            player.playbackState == Player.STATE_BUFFERING -> LoadingMode.BUFFERING
            else -> null
        }
        setPlaybackLoading(mode)
    }

    private fun setPlaybackLoading(mode: LoadingMode?) {
        if (loadingMode == mode) return
        loadingMode = mode
        loadingJob?.cancel()
        loadingJob = null
        loadingOverlay.visibility = View.GONE

        when (mode) {
            LoadingMode.STARTUP -> {
                val cues = resources.getStringArray(R.array.player_startup_cues)
                loadingLabel.text = cues.first()
                loadingOverlay.visibility = View.VISIBLE
                loadingJob = lifecycleScope.launch {
                    var index = 0
                    while (isActive) {
                        delay(2_000)
                        index = (index + 1) % cues.size
                        loadingLabel.text = cues[index]
                    }
                }
            }
            LoadingMode.BUFFERING -> {
                // Brief buffer gaps while seeking don't need an overlay.
                loadingJob = lifecycleScope.launch {
                    delay(450)
                    loadingLabel.setText(R.string.player_buffering)
                    loadingOverlay.visibility = View.VISIBLE
                }
            }
            null -> Unit
        }
    }

    private fun bindViews(title: String) {
        playerView = findViewById(R.id.player_view)
        loadingOverlay = findViewById(R.id.player_loading)
        loadingLabel = findViewById(R.id.txt_player_loading)
        hud = findViewById(R.id.player_hud)
        subtitlePanel = findViewById(R.id.subtitle_panel)
        seekBar = findViewById(R.id.seek_bar)
        txtPosition = findViewById(R.id.txt_position)
        txtDuration = findViewById(R.id.txt_duration)
        txtTitle = findViewById(R.id.txt_title)
        txtScrubHint = findViewById(R.id.txt_scrub_hint)
        txtSpeed = findViewById(R.id.txt_speed)
        txtSubPreview = findViewById(R.id.txt_sub_preview)
        btnBack = findViewById(R.id.btn_back)
        btnPlayPause = findViewById(R.id.btn_play_pause)
        btnRw10 = findViewById(R.id.btn_rw10)
        btnFf10 = findViewById(R.id.btn_ff10)
        btnRestart = findViewById(R.id.btn_restart)
        btnSubtitles = findViewById(R.id.btn_subtitles)
        btnSpeed = findViewById(R.id.btn_speed)
        btnNextEpisode = findViewById(R.id.btn_next_episode)
        btnSeeMore = findViewById(R.id.btn_see_more)
        btnSkipSegment = findViewById(R.id.btn_skip_segment)
        nextEpisodeCard = findViewById(R.id.next_episode_card)
        txtNextEpisodeTitle = findViewById(R.id.txt_next_episode_title)
        txtNextEpisodeCountdown = findViewById(R.id.txt_next_episode_countdown)
        btnPlayNextNow = findViewById(R.id.btn_play_next_now)
        btnCancelNextEpisode = findViewById(R.id.btn_cancel_next_episode)
        btnSubDone = findViewById(R.id.btn_sub_done)
        audioTracksContainer = findViewById(R.id.audio_tracks_container)
        tracksContainer = findViewById(R.id.sub_tracks_container)
        sizesContainer = findViewById(R.id.sub_sizes_container)
        colorsContainer = findViewById(R.id.sub_colors_container)
        bgContainer = findViewById(R.id.sub_bg_container)

        txtTitle.text = title

        btnNextEpisode.setOnClickListener { playNextEpisode() }
        btnPlayNextNow.setOnClickListener { playNextEpisode() }
        btnCancelNextEpisode.setOnClickListener { cancelNextAutoplay() }
        btnSkipSegment.setOnClickListener { skipActiveSegment() }
        btnSkipSegment.visibility = View.GONE

        if (seeMoreKind.isNotBlank() && seeMoreId > 0L) {
            btnSeeMore.visibility = View.VISIBLE
            btnSeeMore.setOnClickListener {
                setResult(
                    RESULT_OK,
                    Intent()
                        .putExtra(EXTRA_SEE_MORE_KIND, seeMoreKind)
                        .putExtra(EXTRA_SEE_MORE_ID, seeMoreId),
                )
                finish()
            }
        } else {
            btnSeeMore.visibility = View.GONE
        }

        btnBack.setOnClickListener { finish() }
        btnPlayPause.setOnClickListener {
            togglePlayPause()
            scheduleHudHide()
        }
        btnRw10.setOnClickListener {
            stepSeek(-10_000L)
            scheduleHudHide()
        }
        btnFf10.setOnClickListener {
            stepSeek(10_000L)
            scheduleHudHide()
        }
        btnRestart.setOnClickListener {
            cancelPendingSeek()
            player?.seekTo(0L)
            player?.playWhenReady = true
            updateTimelineUi()
            Toast.makeText(this, "Restarted from beginning", Toast.LENGTH_SHORT).show()
            scheduleHudHide()
        }
        btnSubtitles.setOnClickListener { openSubtitlePanel() }
        btnSpeed.setOnClickListener {
            speedIndex = (speedIndex + 1) % speeds.size
            val spd = speeds[speedIndex]
            player?.playbackParameters = PlaybackParameters(spd)
            txtSpeed.text = if (spd == 1.0f) "1x" else "${spd}x"
            scheduleHudHide()
        }
        btnSubDone.setOnClickListener { closeSubtitlePanel() }

        // Handle touch/mouse drag on SeekBar cleanly, while D-pad is handled in dispatchKeyEvent.
        seekBar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (!fromUser) return
                val dur = player?.duration ?: 0L
                if (dur <= 0L) return
                val target = (dur * progress) / 1000L
                txtPosition.text = formatTime(target)
                txtScrubHint.text = formatTime(target)
                txtScrubHint.visibility = View.VISIBLE
            }

            override fun onStartTrackingTouch(bar: SeekBar?) {
                handler.removeCallbacks(hideHudRunnable)
            }

            override fun onStopTrackingTouch(bar: SeekBar?) {
                val dur = player?.duration ?: 0L
                if (dur > 0L && bar != null) {
                    player?.seekTo((dur * bar.progress) / 1000L)
                }
                txtScrubHint.visibility = View.GONE
                scheduleHudHide()
            }
        })

        // Clicking the video toggles HUD
        playerView.setOnClickListener {
            if (subtitlePanel.visibility == View.VISIBLE) {
                closeSubtitlePanel()
            } else if (hud.visibility == View.VISIBLE) {
                hideHud()
            } else {
                showHud(focusTarget = btnPlayPause)
            }
        }

        rebuildSubtitlePanel()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode

        // 1. Subtitle panel open: Back closes panel, D-pad navigates panel normally.
        if (subtitlePanel.visibility == View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                closeSubtitlePanel()
                return true
            }
            if (code == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_DOWN) {
                return true
            }
            return super.dispatchKeyEvent(event)
        }

        // 1b. Next Episode prompt open while HUD hidden: Back cancels autoplay, Select plays next.
        if (nextEpisodeCard.visibility == View.VISIBLE && hud.visibility != View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_BACK) {
                if (event.action == KeyEvent.ACTION_UP) {
                    cancelNextAutoplay()
                }
                return true
            }
            if ((code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) && event.action == KeyEvent.ACTION_DOWN) {
                playNextEpisode()
                return true
            }
        }

        // 2. Media keys work regardless of HUD state.
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (code) {
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                    togglePlayPause()
                    showHud(focusTarget = btnPlayPause)
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PLAY -> {
                    player?.playWhenReady = true
                    showHud(focusTarget = btnPlayPause)
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                    player?.playWhenReady = false
                    showHud(focusTarget = btnPlayPause)
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_REWIND -> {
                    showHud(focusTarget = seekBar)
                    stepSeek(if (event.repeatCount > 2) -30_000L else -10_000L)
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                    showHud(focusTarget = seekBar)
                    stepSeek(if (event.repeatCount > 2) 30_000L else 10_000L)
                    return true
                }
            }
        }

        // 3. HUD hidden: Netflix-style direct D-pad controls.
        if (hud.visibility != View.VISIBLE) {
            val skipVisible = ::btnSkipSegment.isInitialized && btnSkipSegment.visibility == View.VISIBLE
            if (skipVisible && currentFocus === btnSkipSegment && event.action == KeyEvent.ACTION_DOWN) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        skipActiveSegment()
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_DOWN -> {
                        showHud(focusTarget = btnPlayPause)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        showHud(focusTarget = seekBar)
                        stepSeek(if (event.repeatCount > 2) -30_000L else -10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        showHud(focusTarget = seekBar)
                        stepSeek(if (event.repeatCount > 2) 30_000L else 10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_UP -> {
                        btnSkipSegment.requestFocus()
                        return true
                    }
                }
            }
            if (event.action == KeyEvent.ACTION_DOWN) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        togglePlayPause()
                        showHud(focusTarget = btnPlayPause)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        showHud(focusTarget = seekBar)
                        stepSeek(if (event.repeatCount > 2) -30_000L else -10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        showHud(focusTarget = seekBar)
                        stepSeek(if (event.repeatCount > 2) 30_000L else 10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_UP -> {
                        if (skipVisible) {
                            btnSkipSegment.requestFocus()
                            return true
                        }
                        showHud(focusTarget = seekBar)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_DOWN -> {
                        showHud(focusTarget = btnPlayPause)
                        return true
                    }
                    KeyEvent.KEYCODE_MENU -> {
                        openSubtitlePanel()
                        return true
                    }
                }
            }
            return super.dispatchKeyEvent(event)
        }

        // 4. HUD visible:
        // Back hides HUD first instead of exiting playback accidentally!
        if (code == KeyEvent.KEYCODE_BACK) {
            if (event.action == KeyEvent.ACTION_UP) {
                commitPendingSeek()
                hideHud()
            }
            return true
        }

        // Menu opens Subtitles & Appearance directly.
        if (code == KeyEvent.KEYCODE_MENU && event.action == KeyEvent.ACTION_DOWN) {
            openSubtitlePanel()
            return true
        }

        // While Skip is focused with HUD up, Select skips; Down returns to controls.
        if (::btnSkipSegment.isInitialized &&
            btnSkipSegment.visibility == View.VISIBLE &&
            currentFocus === btnSkipSegment &&
            event.action == KeyEvent.ACTION_DOWN
        ) {
            when (code) {
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                    skipActiveSegment()
                    return true
                }
                KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT -> {
                    btnPlayPause.requestFocus()
                    scheduleHudHide()
                    return true
                }
            }
        }

        // While SeekBar is focused, intercept Left/Right/Center ourselves for smooth,
        // predictable Netflix-style timeline scrubbing without snap-back!
        if (currentFocus === seekBar) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        stepSeek(if (event.repeatCount > 2) -30_000L else -10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        stepSeek(if (event.repeatCount > 2) 30_000L else 10_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_UP -> {
                        if (::btnSkipSegment.isInitialized && btnSkipSegment.visibility == View.VISIBLE) {
                            btnSkipSegment.requestFocus()
                            scheduleHudHide()
                            return true
                        }
                    }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        if (pendingSeekMs != null) {
                            commitPendingSeek()
                        } else {
                            togglePlayPause()
                        }
                        scheduleHudHide()
                        return true
                    }
                }
            }
            if (code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT) {
                return true
            }
        }

        if (event.action == KeyEvent.ACTION_DOWN) {
            scheduleHudHide()
        }
        return super.dispatchKeyEvent(event)
    }

    private fun stepSeek(deltaMs: Long) {
        val exo = player ?: return
        val dur = exo.duration
        val base = pendingSeekMs ?: exo.currentPosition
        val raw = base + deltaMs
        val clamped = if (dur > 0L) raw.coerceIn(0L, (dur - 2_000L).coerceAtLeast(0L)) else raw.coerceAtLeast(0L)
        pendingSeekMs = clamped

        // Update UI immediately so user sees exact target time
        txtPosition.text = formatTime(clamped)
        txtScrubHint.text = formatTime(clamped)
        txtScrubHint.visibility = View.VISIBLE
        if (dur > 0L) {
            seekBar.progress = ((clamped * 1000L) / dur).toInt().coerceIn(0, 1000)
        }

        handler.removeCallbacks(commitSeekRunnable)
        handler.postDelayed(commitSeekRunnable, 350L)
        scheduleHudHide()
    }

    private fun commitPendingSeek() {
        handler.removeCallbacks(commitSeekRunnable)
        val target = pendingSeekMs ?: return
        pendingSeekMs = null
        txtScrubHint.visibility = View.GONE
        player?.seekTo(target)
        updateTimelineUi()
    }

    private fun cancelPendingSeek() {
        handler.removeCallbacks(commitSeekRunnable)
        pendingSeekMs = null
        txtScrubHint.visibility = View.GONE
    }

    private fun togglePlayPause() {
        val exo = player ?: return
        if (exo.isPlaying) {
            exo.pause()
        } else {
            if (exo.playbackState == Player.STATE_ENDED) {
                exo.seekTo(0L)
            }
            exo.play()
        }
        updatePlayPauseIcon()
    }

    private fun updatePlayPauseIcon() {
        val playing = player?.isPlaying == true
        btnPlayPause.setImageResource(
            if (playing) R.drawable.ic_player_pause else R.drawable.ic_player_play,
        )
    }

    private fun showHud(focusTarget: View? = null) {
        hud.visibility = View.VISIBLE
        updatePlayPauseIcon()
        updateTimelineUi()
        focusTarget?.requestFocus()
        scheduleHudHide()
    }

    private fun hideHud() {
        handler.removeCallbacks(hideHudRunnable)
        if (subtitlePanel.visibility == View.VISIBLE) return
        if (player?.isPlaying != true) return
        hud.visibility = View.GONE
    }

    private fun scheduleHudHide() {
        handler.removeCallbacks(hideHudRunnable)
        if (subtitlePanel.visibility == View.VISIBLE) return
        if (player?.isPlaying == true) {
            handler.postDelayed(hideHudRunnable, HUD_HIDE_MS)
        }
    }

    private fun openSubtitlePanel() {
        commitPendingSeek()
        handler.removeCallbacks(hideHudRunnable)
        stopNextAutoplayTicker()
        nextEpisodeCard.visibility = View.GONE
        rebuildSubtitlePanel()
        subtitlePanel.visibility = View.VISIBLE
        // Focus first audio option, subtitle track option, or Done
        val first = audioTracksContainer.getChildAt(0) ?: tracksContainer.getChildAt(0) ?: sizesContainer.getChildAt(0) ?: btnSubDone
        first.requestFocus()
    }

    private fun closeSubtitlePanel() {
        subtitlePanel.visibility = View.GONE
        btnSubtitles.requestFocus()
        scheduleHudHide()
    }

    private fun stopNextAutoplayTicker() {
        handler.removeCallbacks(nextAutoplayTickRunnable)
        nextAutoplaySecondsLeft = 0
    }

    private fun updateNextCountdownLabel() {
        if (nextAutoplaySecondsLeft > 0) {
            txtNextEpisodeCountdown.text = "Playing next in ${nextAutoplaySecondsLeft}s…"
        } else {
            txtNextEpisodeCountdown.text = "UP NEXT"
        }
    }

    private fun onNextAutoplayTick() {
        if (nextEpisodeCard.visibility != View.VISIBLE || nextPromptDismissed) {
            stopNextAutoplayTicker()
            return
        }
        nextAutoplaySecondsLeft -= 1
        updateNextCountdownLabel()
        if (nextAutoplaySecondsLeft <= 0) {
            playNextEpisode()
            return
        }
        handler.postDelayed(nextAutoplayTickRunnable, 1_000L)
    }

    private fun startNextAutoplayCountdown() {
        stopNextAutoplayTicker()
        nextAutoplaySecondsLeft = 10
        updateNextCountdownLabel()
        handler.postDelayed(nextAutoplayTickRunnable, 1_000L)
    }

    private fun cancelNextAutoplay() {
        nextPromptDismissed = true
        stopNextAutoplayTicker()
        txtNextEpisodeCountdown.text = "Autoplay cancelled"
        nextEpisodeCard.visibility = View.GONE
    }

    private fun showNextEpisodePrompt(forceFocus: Boolean = false) {
        val next = nextEpisode ?: return
        if (nextPromptDismissed && !forceFocus) return
        if (subtitlePanel.visibility == View.VISIBLE) return
        txtNextEpisodeTitle.text = next.title
        val newlyShown = nextEpisodeCard.visibility != View.VISIBLE
        if (newlyShown) {
            nextEpisodeCard.visibility = View.VISIBLE
            startNextAutoplayCountdown()
            if (forceFocus || hud.visibility != View.VISIBLE) {
                btnPlayNextNow.requestFocus()
            }
        } else if (forceFocus) {
            // Episode ended: restart countdown and focus Play Next (default Yes).
            startNextAutoplayCountdown()
            btnPlayNextNow.requestFocus()
        }
    }

    private fun playNextEpisode() {
        val next = nextEpisode ?: return
        stopNextAutoplayTicker()
        startActivity(
            Intent(this, PlayerActivity::class.java)
                .putExtra(EXTRA_TITLE, next.title)
                .putExtra(EXTRA_PLAY_URL, next.playUrl)
                .putExtra(EXTRA_KIND, "episode")
                .putExtra(EXTRA_MEDIA_ID, next.id)
                .putExtra(EXTRA_START_AT, 0L),
        )
        finish()
    }

    private fun formatAudioTrackLabel(group: androidx.media3.common.Tracks.Group, index: Int): String {
        val fmt = group.getTrackFormat(0)
        val lang = fmt.language?.takeIf { it.isNotBlank() && !it.equals("und", true) }
            ?.uppercase() ?: "Track ${index + 1}"
        val ch = when (fmt.channelCount) {
            6 -> " 5.1"
            8 -> " 7.1"
            2 -> " 2.0"
            1 -> " 1.0"
            else -> ""
        }
        return "$lang$ch"
    }

    private fun applyAudioTrackSelection(groupIndex: Int) {
        val exo = player ?: return
        val audioGroups = exo.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO && it.length > 0 }
        if (audioGroups.isEmpty()) return
        val safeIdx = groupIndex.coerceIn(0, audioGroups.lastIndex)
        selectedAudioGroupIndex = safeIdx
        val override = TrackSelectionOverride(audioGroups[safeIdx].mediaTrackGroup, 0)
        exo.trackSelectionParameters = exo.trackSelectionParameters
            .buildUpon()
            .setOverrideForType(override)
            .build()
    }

    private fun rebuildSubtitlePanel(refocusContainer: LinearLayout? = null, refocusIndex: Int = -1) {
        val enabled = Prefs.subtitleEnabled(this)
        val sizeIdx = Prefs.subtitleSizeIndex(this).coerceIn(0, sizeLabels.lastIndex)
        val colorIdx = Prefs.subtitleColorIndex(this).coerceIn(0, colorLabels.lastIndex)
        val bgIdx = Prefs.subtitleBgIndex(this).coerceIn(0, bgLabels.lastIndex)

        // Audio tracks row
        audioTracksContainer.removeAllViews()
        val audioGroups = player?.currentTracks?.groups
            ?.filter { it.type == C.TRACK_TYPE_AUDIO && it.length > 0 }
            .orEmpty()
        if (audioGroups.isEmpty()) {
            audioTracksContainer.addView(
                makeOptionPill("Default", selected = true) { /* single/default track */ },
            )
        } else {
            val activeIdx = audioGroups.indexOfFirst { it.isSelected }.takeIf { it >= 0 } ?: selectedAudioGroupIndex
            selectedAudioGroupIndex = activeIdx
            audioGroups.take(4).forEachIndexed { idx, group ->
                audioTracksContainer.addView(
                    makeOptionPill(formatAudioTrackLabel(group, idx), selected = activeIdx == idx) {
                        applyAudioTrackSelection(idx)
                        rebuildSubtitlePanel(audioTracksContainer, idx)
                    },
                )
            }
        }

        // Tracks row
        tracksContainer.removeAllViews()
        tracksContainer.addView(
            makeOptionPill("Off", selected = !enabled) {
                Prefs.setSubtitleEnabled(this, false)
                selectedTrackIndex = -1
                applySubtitleTrackSelection()
                rebuildSubtitlePanel(tracksContainer, 0)
            },
        )
        if (loadedSubtitleTracks.isEmpty()) {
            tracksContainer.addView(
                makeOptionPill("Auto", selected = enabled) {
                    Prefs.setSubtitleEnabled(this, true)
                    selectedTrackIndex = 0
                    applySubtitleTrackSelection()
                    rebuildSubtitlePanel(tracksContainer, 1)
                },
            )
        } else {
            loadedSubtitleTracks.take(3).forEachIndexed { idx, track ->
                tracksContainer.addView(
                    makeOptionPill(track.label, selected = enabled && selectedTrackIndex == idx) {
                        Prefs.setSubtitleEnabled(this, true)
                        selectedTrackIndex = idx
                        applySubtitleTrackSelection()
                        rebuildSubtitlePanel(tracksContainer, idx + 1)
                    },
                )
            }
        }

        // Sizes row
        sizesContainer.removeAllViews()
        sizeLabels.forEachIndexed { idx, label ->
            sizesContainer.addView(
                makeOptionPill(label, selected = sizeIdx == idx) {
                    Prefs.setSubtitleSizeIndex(this, idx)
                    applyCaptionStyle()
                    rebuildSubtitlePanel(sizesContainer, idx)
                },
            )
        }

        // Colors row
        colorsContainer.removeAllViews()
        colorLabels.forEachIndexed { idx, label ->
            colorsContainer.addView(
                makeOptionPill(label, selected = colorIdx == idx, textColorOverride = colorValues[idx]) {
                    Prefs.setSubtitleColorIndex(this, idx)
                    applyCaptionStyle()
                    rebuildSubtitlePanel(colorsContainer, idx)
                },
            )
        }

        // Background row
        bgContainer.removeAllViews()
        bgLabels.forEachIndexed { idx, label ->
            bgContainer.addView(
                makeOptionPill(label, selected = bgIdx == idx) {
                    Prefs.setSubtitleBgIndex(this, idx)
                    applyCaptionStyle()
                    rebuildSubtitlePanel(bgContainer, idx)
                },
            )
        }

        // Live preview inside panel
        txtSubPreview.setTextSize(TypedValue.COMPLEX_UNIT_SP, (sizeSpValues[sizeIdx] * 0.56f).coerceIn(12f, 22f))
        txtSubPreview.setTextColor(colorValues[colorIdx])
        txtSubPreview.setBackgroundColor(if (bgValues[bgIdx] == 0) 0x22000000 else bgValues[bgIdx])

        if (refocusContainer != null && refocusIndex >= 0) {
            refocusContainer.getChildAt(refocusIndex)?.requestFocus()
        }
    }

    private fun makeOptionPill(
        label: String,
        selected: Boolean,
        textColorOverride: Int? = null,
        onClick: () -> Unit,
    ): Button {
        val lp = LinearLayout.LayoutParams(0, dp(32), 1f).apply {
            marginEnd = dp(6)
        }
        return Button(this).apply {
            layoutParams = lp
            text = label
            isAllCaps = false
            isFocusable = true
            isSelected = selected
            gravity = Gravity.CENTER
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(6), 0, dp(6), 0)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(if (selected) Color.WHITE else (textColorOverride ?: Color.WHITE))
            setBackgroundResource(R.drawable.player_pill_bg)
            setOnClickListener { onClick() }
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private fun applyCaptionStyle() {
        val sizeIdx = Prefs.subtitleSizeIndex(this).coerceIn(0, sizeSpValues.lastIndex)
        val colorIdx = Prefs.subtitleColorIndex(this).coerceIn(0, colorValues.lastIndex)
        val bgIdx = Prefs.subtitleBgIndex(this).coerceIn(0, bgValues.lastIndex)

        playerView.subtitleView?.apply {
            setApplyEmbeddedStyles(false)
            setApplyEmbeddedFontSizes(false)
            setFixedTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSpValues[sizeIdx])
            setBottomPaddingFraction(0.10f)
            setStyle(
                CaptionStyleCompat(
                    colorValues[colorIdx],
                    bgValues[bgIdx],
                    0x00000000,
                    CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW,
                    Color.BLACK,
                    null,
                ),
            )
        }
    }

    private fun applySubtitleTrackSelection() {
        val exo = player ?: return
        val enabled = Prefs.subtitleEnabled(this)
        val selection = exo.trackSelectionParameters
            .buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
        if (!enabled || selectedTrackIndex < 0) {
            exo.trackSelectionParameters = selection.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            return
        }

        // A manual override can select tracks that Media3 would normally skip, such as VobSub.
        val playableTextTracks = exo.currentTracks.groups
            .filter { it.type == C.TRACK_TYPE_TEXT }
            .flatMap { group ->
                (0 until group.length).filter { group.isTrackSupported(it) }.map { index ->
                    TrackSelectionOverride(group.mediaTrackGroup, index)
                }
            }
        selection.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        if (playableTextTracks.isNotEmpty()) {
            val index = selectedTrackIndex.coerceIn(0, playableTextTracks.lastIndex)
            selection.setOverrideForType(playableTextTracks[index])
        }
        exo.trackSelectionParameters = selection.build()
    }

    private fun loadSubtitleConfigs(
        kind: String,
        id: Long,
    ): Pair<List<SubtitleTrack>, List<MediaItem.SubtitleConfiguration>> {
        if (id < 0) return emptyList<SubtitleTrack>() to emptyList()
        val api = ApiClient(this)
        val tracks = try {
            api.fetchSubtitles(kind, id)
        } catch (_: Exception) {
            emptyList()
        }
        if (tracks.isEmpty()) return emptyList<SubtitleTrack>() to emptyList()

        val preferred = tracks.firstOrNull { it.preferred }
            ?: tracks.firstOrNull { it.language.equals("en", true) }
            ?: tracks.first()

        val ordered = listOf(preferred) + tracks.filterNot { it.id == preferred.id }
        val configs = ordered.mapNotNull { track ->
            val url = api.absoluteUrl(track.url) ?: return@mapNotNull null
            val mime = when {
                url.contains(".srt", ignoreCase = true) -> MimeTypes.APPLICATION_SUBRIP
                else -> MimeTypes.TEXT_VTT
            }
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(url))
                .setMimeType(mime)
                .setLanguage(track.language ?: "en")
                .setLabel(track.label)
                .setSelectionFlags(
                    if (track.id == preferred.id) C.SELECTION_FLAG_DEFAULT else 0,
                )
                .setRoleFlags(C.ROLE_FLAG_SUBTITLE)
                .build()
        }
        return ordered to configs
    }

    private fun startUiTicker() {
        uiTickerJob?.cancel()
        uiTickerJob = lifecycleScope.launch {
            while (isActive) {
                updateTimelineUi()
                delay(500)
            }
        }
    }

    private fun segmentForKind(kind: String): SkipSegment? {
        val segments = skipSegments ?: return null
        return when (kind) {
            "intro" -> segments.intro
            "recap" -> segments.recap
            "credits" -> segments.credits
            else -> null
        }
    }

    private fun activeSkipCandidate(positionSec: Double): Pair<String, Double>? {
        val durSec = ((player?.duration ?: 0L).coerceAtLeast(0L) / 1000.0)
        for (kind in listOf("recap", "intro", "credits")) {
            if (skipDismissed.contains(kind)) continue
            val seg = segmentForKind(kind) ?: continue
            val endSec = seg.endSec ?: if (durSec > 0.0) durSec else continue
            if (endSec - seg.startSec < 3.0) continue
            if (positionSec >= (seg.startSec - 0.75).coerceAtLeast(0.0) && positionSec < endSec - 1.5) {
                return kind to endSec
            }
        }
        return null
    }

    private fun updateSkipSegmentButton() {
        if (!::btnSkipSegment.isInitialized) return
        val exo = player
        val positionSec = if (exo != null) (pendingSeekMs ?: exo.currentPosition).coerceAtLeast(0L) / 1000.0 else 0.0
        val candidate = activeSkipCandidate(positionSec)
        if (candidate == null) {
            val hadSkipFocus = currentFocus === btnSkipSegment
            activeSkipKind = null
            skipFocusOffered = false
            btnSkipSegment.visibility = View.GONE
            seekBar.nextFocusUpId = View.NO_ID
            btnPlayPause.nextFocusUpId = R.id.seek_bar
            // Never leave focus on a GONE skip button or a control inside a hidden HUD —
            // that makes the Fire Stick remote feel completely dead.
            if (hadSkipFocus) restorePlaybackFocus()
            return
        }
        val (kind, _) = candidate
        val label = when (kind) {
            "recap" -> "Skip Recap"
            "credits" -> "Skip Credits"
            else -> "Skip Intro"
        }
        val becameVisible = btnSkipSegment.visibility != View.VISIBLE || activeSkipKind != kind
        btnSkipSegment.text = label
        btnSkipSegment.visibility = View.VISIBLE
        seekBar.nextFocusUpId = R.id.btn_skip_segment
        btnPlayPause.nextFocusUpId = R.id.btn_skip_segment
        btnSkipSegment.nextFocusDownId = R.id.btn_play_pause
        activeSkipKind = kind
        // Offer focus once when the button appears so Select works immediately.
        if (becameVisible && !skipFocusOffered) {
            skipFocusOffered = true
            btnSkipSegment.post { btnSkipSegment.requestFocus() }
        }
    }

    private fun restorePlaybackFocus() {
        if (hud.visibility == View.VISIBLE) {
            btnPlayPause.requestFocus()
            return
        }
        // HUD hidden: keep focus on the skip button's parent root so DPAD still
        // hits our dispatchKeyEvent Netflix-style handlers (not a GONE control).
        val root = findViewById<View>(R.id.player_root)
        root?.isFocusable = true
        root?.isFocusableInTouchMode = true
        root?.requestFocus()
    }

    private fun skipActiveSegment() {
        val kind = activeSkipKind ?: return
        val seg = segmentForKind(kind) ?: return
        skipDismissed.add(kind)
        activeSkipKind = null
        btnSkipSegment.visibility = View.GONE
        val durMs = player?.duration?.coerceAtLeast(0L) ?: 0L
        val endSec = seg.endSec ?: if (durMs > 0L) (durMs / 1000.0) - 1.0 else return
        val targetMs = ((endSec + 0.25) * 1000.0).toLong().coerceAtLeast(0L)
        player?.seekTo(if (durMs > 0L) targetMs.coerceAtMost(durMs - 500L) else targetMs)
        restorePlaybackFocus()
        updateTimelineUi()
        scheduleHudHide()
    }

    private fun updateTimelineUi() {
        val exo = player ?: return
        val dur = exo.duration.coerceAtLeast(0L)
        val pos = pendingSeekMs ?: exo.currentPosition.coerceAtLeast(0L)
        val buf = exo.bufferedPosition.coerceAtLeast(0L)

        txtPosition.text = formatTime(pos)
        txtDuration.text = if (dur > 0L) formatTime(dur) else "--:--"
        updateSkipSegmentButton()
        if (dur > 0L) {
            seekBar.progress = ((pos * 1000L) / dur).toInt().coerceIn(0, 1000)
            seekBar.secondaryProgress = ((buf * 1000L) / dur).toInt().coerceIn(0, 1000)
            if (nextEpisode != null && dur > 60_000L && dur - pos <= 35_000L) {
                showNextEpisodePrompt()
            }
        }
    }

    private fun formatTime(ms: Long): String {
        val totalSec = (ms / 1000L).coerceAtLeast(0L)
        val h = totalSec / 3600L
        val m = (totalSec % 3600L) / 60L
        val s = totalSec % 60L
        return if (h > 0L) {
            String.format("%d:%02d:%02d", h, m, s)
        } else {
            String.format("%d:%02d", m, s)
        }
    }

    private fun startProgressLoop() {
        if (mediaId < 0) return
        progressJob?.cancel()
        progressJob = lifecycleScope.launch {
            while (isActive) {
                delay(8_000)
                val exo = player ?: continue
                if (!exo.isPlaying) continue
                val position = exo.currentPosition / 1000.0
                val duration = if (exo.duration > 0) exo.duration / 1000.0 else null
                try {
                    withContext(Dispatchers.IO) {
                        ApiClient(this@PlayerActivity).postProgress(
                            kind = mediaKind,
                            id = mediaId,
                            positionSeconds = position,
                            durationSeconds = duration,
                        )
                    }
                } catch (_: Exception) {
                    /* progress is best-effort */
                }
            }
        }
    }

    override fun onStop() {
        handler.removeCallbacksAndMessages(null)
        uiTickerJob?.cancel()
        progressJob?.cancel()
        player?.let { exo ->
            if (mediaId >= 0) {
                val position = exo.currentPosition / 1000.0
                val duration = if (exo.duration > 0) exo.duration / 1000.0 else null
                lifecycleScope.launch(Dispatchers.IO) {
                    try {
                        ApiClient(this@PlayerActivity).postProgress(
                            kind = mediaKind,
                            id = mediaId,
                            positionSeconds = position,
                            durationSeconds = duration,
                        )
                    } catch (_: Exception) {
                    }
                }
            }
            exo.release()
        }
        player = null
        super.onStop()
    }

    companion object {
        private const val HUD_HIDE_MS = 4500L
        private const val SUBTITLE_WAIT_MS = 1500L
        const val EXTRA_TITLE = "title"
        const val EXTRA_PLAY_URL = "play_url"
        const val EXTRA_KIND = "kind"
        const val EXTRA_MEDIA_ID = "media_id"
        const val EXTRA_START_AT = "start_at"
        const val EXTRA_SEE_MORE_KIND = "see_more_kind"
        const val EXTRA_SEE_MORE_ID = "see_more_id"
    }
}
