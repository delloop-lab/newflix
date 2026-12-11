package com.newflix.tv

import android.os.Bundle
import android.widget.Toast
import androidx.fragment.app.FragmentActivity
import androidx.preference.EditTextPreference
import androidx.preference.PreferenceFragmentCompat

class SettingsActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        if (savedInstanceState == null) {
            supportFragmentManager.beginTransaction()
                .replace(R.id.main_container, SettingsPrefsFragment())
                .commit()
        }
    }
}

class SettingsPrefsFragment : PreferenceFragmentCompat() {
    override fun onCreatePreferences(savedInstanceState: Bundle?, rootKey: String?) {
        setPreferencesFromResource(R.xml.preferences, rootKey)
        val pref = findPreference<EditTextPreference>("server_base_url")
        pref?.text = Prefs.baseUrl(requireContext())
        pref?.setOnPreferenceChangeListener { _, newValue ->
            val url = newValue?.toString().orEmpty().trim().trimEnd('/')
            Prefs.setBaseUrl(requireContext(), url)
            Toast.makeText(requireContext(), "Server: $url", Toast.LENGTH_SHORT).show()
            true
        }
    }
}
