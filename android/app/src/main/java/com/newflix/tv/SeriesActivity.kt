package com.newflix.tv

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.fragment.app.FragmentActivity
import androidx.leanback.app.VerticalGridSupportFragment
import androidx.leanback.widget.ArrayObjectAdapter
import androidx.leanback.widget.VerticalGridPresenter
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class SeriesActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        val seriesId = intent.getLongExtra(EXTRA_SERIES_ID, -1L)
        if (seriesId < 0) {
            finish()
            return
        }
        if (savedInstanceState == null) {
            supportFragmentManager.beginTransaction()
                .replace(R.id.main_container, SeriesFragment.newInstance(seriesId))
                .commit()
        }
    }

    companion object {
        const val EXTRA_SERIES_ID = "series_id"
    }
}

class SeriesFragment : VerticalGridSupportFragment() {
    private val cards = ArrayObjectAdapter(CardPresenter())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val gridPresenter = VerticalGridPresenter().apply { numberOfColumns = 1 }
        setGridPresenter(gridPresenter)
        adapter = cards

        setOnItemViewClickedListener { _, item, _, _ ->
            if (item !is CatalogItem) return@setOnItemViewClickedListener
            val label = listOfNotNull(item.subtitle, item.title).joinToString(" — ")
            startActivity(
                Intent(requireContext(), PlayerActivity::class.java)
                    .putExtra(PlayerActivity.EXTRA_TITLE, label)
                    .putExtra(PlayerActivity.EXTRA_PLAY_URL, item.playUrl)
                    .putExtra(PlayerActivity.EXTRA_KIND, "episode")
                    .putExtra(PlayerActivity.EXTRA_MEDIA_ID, item.id)
                    .putExtra(
                        PlayerActivity.EXTRA_START_AT,
                        (item.resumePositionSeconds ?: 0.0).toLong(),
                    ),
            )
        }
    }

    override fun onActivityCreated(savedInstanceState: Bundle?) {
        super.onActivityCreated(savedInstanceState)
        val seriesId = requireArguments().getLong(ARG_ID)
        lifecycleScope.launch {
            try {
                val detail = withContext(Dispatchers.IO) {
                    ApiClient(requireContext()).fetchSeries(seriesId)
                }
                title = detail.title
                cards.clear()
                detail.episodes.forEach { cards.add(it) }
            } catch (error: Exception) {
                Toast.makeText(requireContext(), error.message ?: "Failed", Toast.LENGTH_LONG).show()
                requireActivity().finish()
            }
        }
    }

    companion object {
        private const val ARG_ID = "id"
        fun newInstance(id: Long) = SeriesFragment().apply {
            arguments = Bundle().apply { putLong(ARG_ID, id) }
        }
    }
}
