package com.trindade.app.aero

import android.content.Context
import com.trindade.app.auth.TokenStore
import com.trindade.app.auth.UserLocalState
import com.trindade.app.security.KeystoreCipher
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The plant's address and this phone's ERP credentials, at rest on the device.
 *
 * One encrypted blob rather than four keys, because the four values are only meaningful together and a
 * half-written set is worse than none: a wrong address with yesterday's password would be retried instead
 * of corrected.
 *
 * Encryption is [KeystoreCipher], the same AES/GCM-with-a-Keystore-key arrangement the session store uses
 * and with its own alias. Nothing here is a secret when it is written: the ciphertext is what lands in
 * SharedPreferences, and the key that reads it cannot leave the device.
 */
/**
 * The integration's two device-owned facts, as the view model needs them.
 *
 * A port rather than the store itself, so a JVM test can drive the screen's decisions without a Context and so
 * the Android coupling stays in one class. [AeroSettingsStore] is the only implementation that ships.
 */
interface AeroSettingsPort {
    fun load(): AeroSettings
    fun save(settings: AeroSettings)
    fun isConfigured(): Boolean
    fun syncedAt(date: String): String?
    fun markSynced(date: String, at: String)

    /** Borra la credencial ERP local (logout): queda la dirección fijada, nunca el secreto. */
    fun clearCredential() = Unit
}

@Singleton
class AeroSettingsStore @Inject constructor(
    @ApplicationContext context: Context,
    private val tokenStore: TokenStore,
) : AeroSettingsPort {

    private fun settingsKey(): String? = UserLocalState.key(tokenStore.userId(), KEY_SETTINGS)

    /** La clave legacy sin namespace no se hereda: no se sabe de quién era la credencial. */
    private fun dropLegacy() {
        if (prefs.contains(KEY_SETTINGS)) prefs.edit().remove(KEY_SETTINGS).apply()
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val cipher = KeystoreCipher(KEY_ALIAS)

    /** The stored settings, or the defaults. Never throws: a blob this build cannot read is not a setting. */
    override fun load(): AeroSettings {
        dropLegacy()
        val key = settingsKey() ?: return AeroSettings()
        val stored = prefs.getString(key, null) ?: return AeroSettings()
        val plain = cipher.decrypt(stored) ?: return AeroSettings()
        return AeroSettingsCodec.decode(plain)
    }

    override fun save(settings: AeroSettings) {
        dropLegacy()
        val key = settingsKey() ?: return
        prefs.edit()
            .putString(key, cipher.encrypt(AeroSettingsCodec.encode(settings)))
            .apply()
    }

    override fun clearCredential() {
        dropLegacy()
        val key = settingsKey() ?: return
        val current = load()
        // Solo la dirección fijada sobrevive al logout; usuario/clave ERP se borran del dispositivo.
        prefs.edit()
            .putString(
                key,
                cipher.encrypt(AeroSettingsCodec.encode(AeroSettings(wsUrl = current.wsUrl))),
            )
            .apply()
    }

    /**
     * Whether anything is on disk at all.
     *
     * The screen uses it to decide between "first run, here are the defaults" and "you already configured
     * this, here is what you typed", which is a different sentence even when the values coincide.
     */
    override fun isConfigured(): Boolean = settingsKey()?.let { prefs.contains(it) } == true

    fun clear() {
        dropLegacy()
        settingsKey()?.let { prefs.edit().remove(it).apply() }
    }

    /**
     * When this device last asked the plant about a day.
     *
     * Stored per day and never derived from the snapshot's own timestamps: the operator asking "when did I
     * last sync?" means this phone, not when some other tablet happened to store a seat.
     */
    override fun syncedAt(date: String): String? = syncKey(date)?.let { prefs.getString(it, null) }

    override fun markSynced(date: String, at: String) {
        syncKey(date)?.let { prefs.edit().putString(it, at).apply() }
    }

    fun clearSyncedAt(date: String) {
        syncKey(date)?.let { prefs.edit().remove(it).apply() }
    }

    private fun syncKey(date: String): String? = UserLocalState.key(tokenStore.userId(), "synced_at:$date")

    private companion object {
        const val PREFS_NAME = "trindade.aero"
        const val KEY_SETTINGS = "settings"

        /** Deliberately not the session store's alias: two secrets, two keys. */
        const val KEY_ALIAS = "trindade.aero.key"
    }
}
