package com.newflix.tv

import android.content.Context
import androidx.preference.PreferenceManager

object Prefs {
    private const val KEY_BASE_URL = "server_base_url"
    private const val KEY_SUB_ENABLED = "sub_enabled"
    private const val KEY_SUB_SIZE = "sub_size_index"
    private const val KEY_SUB_COLOR = "sub_color_index"
    private const val KEY_SUB_BG = "sub_bg_index"

    fun baseUrl(context: Context): String {
        val prefs = PreferenceManager.getDefaultSharedPreferences(context)
        val raw = prefs.getString(KEY_BASE_URL, null)?.trim().orEmpty()
        val fallback = BuildConfig.DEFAULT_BASE_URL
        val value = if (raw.isBlank()) fallback else raw
        return value.trimEnd('/')
    }

    fun setBaseUrl(context: Context, url: String) {
        PreferenceManager.getDefaultSharedPreferences(context)
            .edit()
            .putString(KEY_BASE_URL, url.trim().trimEnd('/'))
            .apply()
    }

    fun subtitleEnabled(context: Context): Boolean =
        PreferenceManager.getDefaultSharedPreferences(context).getBoolean(KEY_SUB_ENABLED, true)

    fun setSubtitleEnabled(context: Context, enabled: Boolean) {
        PreferenceManager.getDefaultSharedPreferences(context)
            .edit()
            .putBoolean(KEY_SUB_ENABLED, enabled)
            .apply()
    }

    fun subtitleSizeIndex(context: Context): Int =
        PreferenceManager.getDefaultSharedPreferences(context).getInt(KEY_SUB_SIZE, 1)

    fun setSubtitleSizeIndex(context: Context, index: Int) {
        PreferenceManager.getDefaultSharedPreferences(context)
            .edit()
            .putInt(KEY_SUB_SIZE, index)
            .apply()
    }

    fun subtitleColorIndex(context: Context): Int =
        PreferenceManager.getDefaultSharedPreferences(context).getInt(KEY_SUB_COLOR, 0)

    fun setSubtitleColorIndex(context: Context, index: Int) {
        PreferenceManager.getDefaultSharedPreferences(context)
            .edit()
            .putInt(KEY_SUB_COLOR, index)
            .apply()
    }

    fun subtitleBgIndex(context: Context): Int =
        PreferenceManager.getDefaultSharedPreferences(context).getInt(KEY_SUB_BG, 1)

    fun setSubtitleBgIndex(context: Context, index: Int) {
        PreferenceManager.getDefaultSharedPreferences(context)
            .edit()
            .putInt(KEY_SUB_BG, index)
            .apply()
    }
}
