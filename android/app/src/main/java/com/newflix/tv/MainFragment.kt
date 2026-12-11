package com.newflix.tv

import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.View
import android.widget.Toast
import androidx.leanback.app.RowsSupportFragment
import androidx.leanback.widget.ArrayObjectAdapter
import androidx.leanback.widget.HeaderItem
import androidx.leanback.widget.ListRow
import androidx.leanback.widget.ListRowPresenter
import androidx.leanback.widget.OnItemViewClickedListener
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Home rows only — brand chrome is in MainActivity. */
class MainFragment : RowsSupportFragment() {
    private val rowsAdapter = ArrayObjectAdapter(ListRowPresenter())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        adapter = rowsAdapter
        onItemViewClickedListener = OnItemViewClickedListener { _, item, _, _ ->
            if (item !is CatalogItem) return@OnItemViewClickedListener
            when {
                item.type == "action" && item.id == ACTION_SETTINGS -> {
                    startActivity(Intent(requireContext(), SettingsActivity::class.java))
                }
                item.type == "action" && item.id == ACTION_RETRY -> loadHome()
                item.type == "series" -> startActivity(
                    Intent(requireContext(), SeriesActivity::class.java)
                        .putExtra(SeriesActivity.EXTRA_SERIES_ID, item.id),
                )
                item.type == "episode" || item.type == "movie" -> openPlayer(item)
                else -> if (!item.isDownloading) openPlayer(item)
            }
        }
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        // Give rows breathing room under the custom brand bar.
        view.setPadding(0, 8, 0, 24)
    }

    override fun onStart() {
        super.onStart()
        loadHome()
    }

    private fun openPlayer(item: CatalogItem) {
        val playUrl = item.playUrl ?: return
        startActivity(
            Intent(requireContext(), PlayerActivity::class.java)
                .putExtra(PlayerActivity.EXTRA_TITLE, item.title)
                .putExtra(PlayerActivity.EXTRA_PLAY_URL, playUrl)
                .putExtra(PlayerActivity.EXTRA_KIND, item.type)
                .putExtra(PlayerActivity.EXTRA_MEDIA_ID, item.id)
                .putExtra(
                    PlayerActivity.EXTRA_START_AT,
                    (item.resumePositionSeconds ?: 0.0).toLong(),
                ),
        )
    }

    private fun loadHome() {
        lifecycleScope.launch {
            try {
                val base = Prefs.baseUrl(requireContext())
                Log.i(TAG, "Loading home from $base")
                val home = withContext(Dispatchers.IO) { ApiClient(requireContext()).fetchHome() }
                Log.i(TAG, "Home rows=${home.rows.size}")

                rowsAdapter.clear()
                val cardPresenter = CardPresenter()
                if (home.rows.isEmpty()) {
                    rowsAdapter.add(statusRow(cardPresenter, empty = true))
                } else {
                    home.rows.forEach { row ->
                        val list = ArrayObjectAdapter(cardPresenter)
                        row.items.forEach { list.add(it) }
                        rowsAdapter.add(ListRow(HeaderItem(0, row.title), list))
                    }
                }
            } catch (error: Exception) {
                Log.e(TAG, "Home load failed", error)
                rowsAdapter.clear()
                rowsAdapter.add(statusRow(CardPresenter(), empty = false, error.message))
                Toast.makeText(
                    requireContext(),
                    "${getString(R.string.error_load)}: ${error.message}",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    private fun statusRow(
        cardPresenter: CardPresenter,
        empty: Boolean,
        detail: String? = null,
    ): ListRow {
        val list = ArrayObjectAdapter(cardPresenter)
        list.add(
            CatalogItem(
                id = ACTION_RETRY,
                type = "action",
                title = if (empty) getString(R.string.empty_library) else getString(R.string.error_load),
                subtitle = detail?.take(100) ?: getString(R.string.error_load_hint),
            ),
        )
        list.add(
            CatalogItem(
                id = ACTION_SETTINGS,
                type = "action",
                title = getString(R.string.open_settings),
                subtitle = Prefs.baseUrl(requireContext()),
            ),
        )
        val header = if (empty) "Library" else "Connection"
        return ListRow(HeaderItem(header), list)
    }

    companion object {
        private const val TAG = "NewflixHome"
        private const val ACTION_SETTINGS = -1L
        private const val ACTION_RETRY = -2L
    }
}
