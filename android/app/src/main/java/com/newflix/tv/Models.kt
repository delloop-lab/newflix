package com.newflix.tv

data class CatalogItem(
    val id: Long,
    val type: String,
    val title: String,
    val year: Int? = null,
    val overview: String? = null,
    val genres: String? = null,
    val posterUrl: String? = null,
    val backdropUrl: String? = null,
    val playUrl: String? = null,
    val subtitle: String? = null,
    val season: Int? = null,
    val episode: Int? = null,
    val seriesId: Long? = null,
    val resumePositionSeconds: Double? = null,
    val isDownloading: Boolean = false,
    val progressPercent: Int? = null,
)

data class CatalogRow(
    val id: String,
    val title: String,
    val items: List<CatalogItem>,
)

data class HomeResponse(
    val hero: CatalogItem?,
    val rows: List<CatalogRow>,
)

data class SeriesDetail(
    val id: Long,
    val title: String,
    val overview: String?,
    val posterUrl: String?,
    val episodes: List<CatalogItem>,
)

data class SubtitleTrack(
    val id: Long,
    val language: String?,
    val label: String,
    val url: String,
    val preferred: Boolean,
)

data class NextEpisodeInfo(
    val id: Long,
    val title: String,
    val episodeTitle: String,
    val playUrl: String,
)

data class SkipSegment(
    val startSec: Double,
    /** Null means the segment runs to the end of the file (common for credits). */
    val endSec: Double?,
)

data class SkipSegments(
    val intro: SkipSegment? = null,
    val recap: SkipSegment? = null,
    val credits: SkipSegment? = null,
)
