package com.newflix.tv

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.widget.Toast
import androidx.fragment.app.FragmentActivity
import androidx.preference.EditTextPreference
import androidx.preference.Preference
import androidx.preference.PreferenceFragmentCompat
import kotlin.system.exitProcess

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

        findPreference<Preference>("action_refresh")?.setOnPreferenceClickListener {
            MainActivity.pendingRefresh = true
            Toast.makeText(requireContext(), R.string.refreshing_app, Toast.LENGTH_SHORT).show()
            requireActivity().finish()
            true
        }

        findPreference<Preference>("action_restart")?.setOnPreferenceClickListener {
            val ctx = requireContext().applicationContext
            Toast.makeText(ctx, R.string.restarting_app, Toast.LENGTH_SHORT).show()
            val restartIntent = Intent.makeRestartActivityTask(
                ComponentName(ctx, MainActivity::class.java),
            )
            ctx.startActivity(restartIntent)
            requireActivity().finishAffinity()
            Handler(Looper.getMainLooper()).postDelayed({
                Process.killProcess(Process.myPid())
            }, 150)
            true
        }

        findPreference<Preference>("action_stop")?.setOnPreferenceClickListener {
            Toast.makeText(requireContext(), R.string.stopping_app, Toast.LENGTH_SHORT).show()
            requireActivity().finishAffinity()
            Handler(Looper.getMainLooper()).postDelayed({
                Process.killProcess(Process.myPid())
                exitProcess(0)
            }, 150)
            true
        }

        val pref = findPreference<EditTextPreference>("server_base_url")
        pref?.text = Prefs.baseUrl(requireContext())
        pref?.setOnPreferenceChangeListener { _, newValue ->
            val url = newValue?.toString().orEmpty().trim().trimEnd('/')
            Prefs.setBaseUrl(requireContext(), url)
            MainActivity.pendingRefresh = true
            Toast.makeText(requireContext(), "Server: $url", Toast.LENGTH_SHORT).show()
            true
        }
    }
}
