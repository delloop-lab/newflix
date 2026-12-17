package com.newflix.tv

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class ApiClient(private val context: Context) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    private fun base(): String = Prefs.baseUrl(context)

    fun absoluteUrl(pathOrUrl: String?): String? {
        if (pathOrUrl.isNullOrBlank()) return null
        if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) return pathOrUrl
        return base() + if (pathOrUrl.startsWith("/")) pathOrUrl else "/$pathOrUrl"
    }

    fun fetchHome(): HomeResponse {
        val json = getJson("/api/tv/home")
        val hero = json.optJSONObject("hero")?.let { parseItem(it) }
        val rows = mutableListOf<CatalogRow>()
        val rowsJson = json.optJSONArray("rows") ?: JSONArray()
        for (i in 0 until rowsJson.length()) {
            val row = rowsJson.getJSONObject(i)
            val itemsJson = row.optJSONArray("items") ?: JSONArray()
            val items = mutableListOf<CatalogItem>()
            for (j in 0 until itemsJson.length()) {
                items += parseItem(itemsJson.getJSONObject(j))
            }
            if (items.isNotEmpty()) {
                rows += CatalogRow(
                    id = row.optString("id"),
                    title = row.optString("title"),
                    items = items,
                )
            }
        }
        return HomeResponse(hero = hero, rows = rows)
    }

    fun fetchSeries(id: Long): SeriesDetail {
        val json = getJson("/api/tv/series/$id")
        val episodesJson = json.optJSONArray("episodes") ?: JSONArray()
        val episodes = mutableListOf<CatalogItem>()
        for (i in 0 until episodesJson.length()) {
            val ep = episodesJson.getJSONObject(i)
            episodes += CatalogItem(
                id = ep.getLong("id"),
                type = "episode",
                title = ep.optNullableString("title") ?: "Episode",
                overview = ep.optNullableString("overview"),
                playUrl = ep.optNullableString("playUrl"),
                season = ep.optInt("season"),
                episode = ep.optInt("episode"),
                seriesId = json.getLong("id"),
                resumePositionSeconds = ep.optDouble("resumePositionSeconds", 0.0),
                subtitle = "S${ep.optInt("season").toString().padStart(2, '0')}E${ep.optInt("episode").toString().padStart(2, '0')}",
            )
        }
        return SeriesDetail(
            id = json.getLong("id"),
            title = json.optNullableString("title").orEmpty(),
            overview = json.optNullableString("overview"),
            posterUrl = json.optNullableString("posterUrl"),
            episodes = episodes,
        )
    }

    fun fetchMovie(id: Long): CatalogItem {
        return parseItem(getJson("/api/tv/movies/$id"))
    }

    fun fetchSubtitles(kind: String, id: Long): List<SubtitleTrack> {
        val path = when (kind) {
            "episode" -> "/api/tv/episodes/$id/subtitles"
            else -> "/api/tv/movies/$id/subtitles"
        }
        val json = getJson(path)
        val items = json.optJSONArray("items") ?: JSONArray()
        val out = mutableListOf<SubtitleTrack>()
        for (i in 0 until items.length()) {
            val row = items.getJSONObject(i)
            val url = row.optNullableString("url") ?: continue
            out += SubtitleTrack(
                id = row.optLong("id"),
                language = row.optNullableString("language"),
                label = row.optNullableString("label")
                    ?: row.optNullableString("language")
                    ?: "Subtitles",
                url = url,
                preferred = row.optBoolean("preferred", false),
            )
        }
        return out
    }

    fun fetchNextEpisode(episodeId: Long): NextEpisodeInfo? {
        val json = getJson("/api/tv/episodes/$episodeId/next")
        val next = json.optJSONObject("next") ?: return null
        val playUrl = next.optNullableString("playUrl") ?: return null
        return NextEpisodeInfo(
            id = next.optLong("id"),
            title = next.optNullableString("title") ?: "Next Episode",
            episodeTitle = next.optNullableString("episodeTitle") ?: "Next Episode",
            playUrl = playUrl,
        )
    }

    fun fetchSkipSegments(kind: String, id: Long): SkipSegments {
        val path = when (kind) {
            "episode" -> "/api/tv/episodes/$id/skip-segments"
            else -> "/api/tv/movies/$id/skip-segments"
        }
        return try {
            val json = getJson(path)
            SkipSegments(
                intro = parseSkipSegment(json.optJSONObject("intro")),
                recap = parseSkipSegment(json.optJSONObject("recap")),
                credits = parseSkipSegment(json.optJSONObject("credits")),
            )
        } catch (_: Exception) {
            SkipSegments()
        }
    }

    private fun parseSkipSegment(obj: JSONObject?): SkipSegment? {
        if (obj == null) return null
        val start = obj.optDouble("startSec", Double.NaN)
        if (!start.isFinite()) return null
        if (!obj.has("endSec") || obj.isNull("endSec")) {
            return SkipSegment(startSec = start.coerceAtLeast(0.0), endSec = null)
        }
        val end = obj.optDouble("endSec", Double.NaN)
        if (!end.isFinite() || end - start < 3.0) return null
        return SkipSegment(startSec = start.coerceAtLeast(0.0), endSec = end.coerceAtLeast(0.0))
    }

    fun postProgress(kind: String, id: Long, positionSeconds: Double, durationSeconds: Double?) {
        val bodyJson = JSONObject()
            .put("positionSeconds", positionSeconds)
            .put("durationSeconds", durationSeconds)
        val mediaType = "application/json; charset=utf-8".toMediaType()
        val path = when (kind) {
            "episode" -> "/api/tv/episodes/$id/progress"
            else -> "/api/tv/movies/$id/progress"
        }
        val request = Request.Builder()
            .url(base() + path)
            .post(bodyJson.toString().toRequestBody(mediaType))
            .build()
        http.newCall(request).execute().use { /* ignore body */ }
    }

    private fun getJson(path: String): JSONObject {
        val request = Request.Builder().url(base() + path).get().build()
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IllegalStateException("HTTP ${response.code} for $path")
            }
            val text = response.body?.string().orEmpty()
            return JSONObject(text)
        }
    }

    private fun parseItem(json: JSONObject): CatalogItem {
        return CatalogItem(
            id = json.optLong("id"),
            type = json.optNullableString("type") ?: "movie",
            title = json.optNullableString("title").orEmpty(),
            year = if (json.has("year") && !json.isNull("year")) json.optInt("year") else null,
            overview = json.optNullableString("overview"),
            genres = json.optNullableString("genres"),
            posterUrl = json.optNullableString("posterUrl"),
            backdropUrl = json.optNullableString("backdropUrl"),
            playUrl = json.optNullableString("playUrl"),
            subtitle = json.optNullableString("subtitle"),
            season = if (json.has("season") && !json.isNull("season")) json.optInt("season") else null,
            episode = if (json.has("episode") && !json.isNull("episode")) json.optInt("episode") else null,
            seriesId = if (json.has("seriesId") && !json.isNull("seriesId")) json.optLong("seriesId") else null,
            resumePositionSeconds = if (json.has("resumePositionSeconds") && !json.isNull("resumePositionSeconds")) {
                json.optDouble("resumePositionSeconds")
            } else {
                null
            },
            isDownloading = json.optBoolean("isDownloading", false),
            progressPercent = if (json.has("progressPercent") && !json.isNull("progressPercent")) {
                json.optInt("progressPercent")
            } else {
                null
            },
        )
    }
}

/** JSONObject.optString returns the literal "null" for JSON null — treat those as missing. */
private fun JSONObject.optNullableString(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = optString(key).trim()
    return value.takeIf { it.isNotEmpty() && !it.equals("null", ignoreCase = true) }
}
