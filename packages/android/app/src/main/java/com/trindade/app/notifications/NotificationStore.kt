package com.trindade.app.notifications

import android.content.Context
import androidx.core.content.edit
import com.trindade.app.auth.TokenStore
import com.trindade.app.auth.UserLocalState
import com.trindade.app.network.NotificationItemDto
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Estado local del buzón, por usuario (Fase 3): cursor de sondeo, caché del centro,
 * avisos diferidos por horas de silencio, recordatorios ya enviados, petición de
 * permiso ya mostrada y última versión de app ya notificada (I4).
 *
 * Vive en `SharedPreferences` con claves namespaced por [UserLocalState] — el mismo
 * mecanismo que usan la cola de Saída, la cola Aero y los acks — así que sin sesión
 * (o sesión legacy sin id) no se lee ni se escribe nada de nadie: fail-closed.
 * El buzón del servidor sigue siendo la verdad; esto es solo el cursor y la memoria
 * de lo ya mostrado en ESTE teléfono.
 */
interface NotificationStore {
    fun cursor(): Int
    fun saveCursor(value: Int)
    fun cachedItems(): List<NotificationItemDto>
    fun saveCachedItems(items: List<NotificationItemDto>)
    fun deferredIds(): Set<Int>
    fun saveDeferredIds(ids: Set<Int>)
    fun remindedIds(): Set<Int>
    fun saveRemindedIds(ids: Set<Int>)
    fun permissionPromptShown(): Boolean
    fun savePermissionPromptShown(shown: Boolean)
    fun lastUpdateNotifiedVersion(): String?
    fun saveLastUpdateNotifiedVersion(version: String)
}

object NotificationStoreKeys {
    const val CURSOR = "notif:cursor"
    const val CACHE = "notif:cache"
    const val DEFERRED = "notif:deferred"
    const val REMINDED = "notif:reminded"
    const val PERMISSION_PROMPT = "notif:permission_prompt_shown"
    const val UPDATE_VERSION = "notif:update_version"

    fun keyFor(userId: Int?, name: String): String? = UserLocalState.key(userId, name)
}

@Singleton
class SharedPrefsNotificationStore @Inject constructor(
    context: Context,
    private val tokenStore: TokenStore,
) : NotificationStore {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    private fun key(name: String): String? = NotificationStoreKeys.keyFor(tokenStore.userId(), name)

    override fun cursor(): Int = key(NotificationStoreKeys.CURSOR)?.let { prefs.getInt(it, 0) } ?: 0

    override fun saveCursor(value: Int) {
        val k = key(NotificationStoreKeys.CURSOR) ?: return
        if (value > cursor()) prefs.edit { putInt(k, value) }
    }

    override fun cachedItems(): List<NotificationItemDto> {
        val k = key(NotificationStoreKeys.CACHE) ?: return emptyList()
        val raw = prefs.getString(k, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<NotificationItemDto>>(raw) }.getOrDefault(emptyList())
    }

    override fun saveCachedItems(items: List<NotificationItemDto>) {
        val k = key(NotificationStoreKeys.CACHE) ?: return
        // La caché alimenta el recordatorio de inciertos y la publicación diferida;
        // con los últimos 200 avisos sobra y no crece sin límite.
        val trimmed = items.sortedByDescending { it.id }.take(MAX_CACHE)
        prefs.edit { putString(k, json.encodeToString(trimmed)) }
    }

    override fun deferredIds(): Set<Int> {
        val k = key(NotificationStoreKeys.DEFERRED) ?: return emptySet()
        return prefs.getStringSet(k, emptySet()).orEmpty().mapNotNull { it.toIntOrNull() }.toSet()
    }

    override fun saveDeferredIds(ids: Set<Int>) {
        val k = key(NotificationStoreKeys.DEFERRED) ?: return
        prefs.edit { putStringSet(k, ids.map { it.toString() }.toSet()) }
    }

    override fun remindedIds(): Set<Int> {
        val k = key(NotificationStoreKeys.REMINDED) ?: return emptySet()
        return prefs.getStringSet(k, emptySet()).orEmpty().mapNotNull { it.toIntOrNull() }.toSet()
    }

    override fun saveRemindedIds(ids: Set<Int>) {
        val k = key(NotificationStoreKeys.REMINDED) ?: return
        prefs.edit { putStringSet(k, ids.map { it.toString() }.toSet()) }
    }

    override fun permissionPromptShown(): Boolean =
        key(NotificationStoreKeys.PERMISSION_PROMPT)?.let { prefs.getBoolean(it, false) } ?: true

    override fun savePermissionPromptShown(shown: Boolean) {
        val k = key(NotificationStoreKeys.PERMISSION_PROMPT) ?: return
        prefs.edit { putBoolean(k, shown) }
    }

    override fun lastUpdateNotifiedVersion(): String? =
        key(NotificationStoreKeys.UPDATE_VERSION)?.let { prefs.getString(it, null) }

    override fun saveLastUpdateNotifiedVersion(version: String) {
        val k = key(NotificationStoreKeys.UPDATE_VERSION) ?: return
        prefs.edit { putString(k, version) }
    }

    companion object {
        const val PREFS = "trindade_notifications"
        const val MAX_CACHE = 200
    }
}
