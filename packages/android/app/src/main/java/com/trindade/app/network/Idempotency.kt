package com.trindade.app.network

import java.security.MessageDigest
import java.util.UUID
import okhttp3.Interceptor
import okhttp3.Response
import okio.Buffer

/**
 * Idempotencia de creaciones críticas (Fase 3).
 *
 * Una clave UUID por intención: la intención se identifica por usuario + método + ruta + huella del
 * cuerpo. Reintentar el mismo cuerpo (timeout, doble toque, respuesta perdida) reutiliza la clave y
 * el servidor deduplica; un éxito confirmado renueva (la siguiente creación idéntica es otra
 * intención y lleva clave nueva); cambiar el cuerpo es otra intención y también renueva.
 *
 * Vive en un interceptor del cliente backend y no en cada pantalla por dos razones: cubre todas las
 * creaciones operativas (Masas, Salida, reportes, carga, catálogos admin, fotos) sin que una
 * superficie nueva pueda olvidarla, y el reintento por 401 de [com.trindade.app.auth.AuthInterceptor]
 * reemite la misma petición con la misma clave. El cliente ERP es otro OkHttp y nunca ve esto.
 *
 * No se registra ni la clave ni el cuerpo: la huella es un hash y la clave solo viaja en la cabecera.
 */
class IdempotencyKeyStore(
    private val newKey: () -> String = { UUID.randomUUID().toString() },
) {
    private val keys = mutableMapOf<String, String>()

    @Synchronized
    fun keyFor(fingerprint: String): String = keys.getOrPut(fingerprint) { newKey() }

    /** Éxito confirmado: la próxima intención, aunque el cuerpo sea idéntico, lleva clave nueva. */
    @Synchronized
    fun confirmSuccess(fingerprint: String) {
        keys.remove(fingerprint)
    }

    /** Al cambiar de usuario ninguna clave del anterior se hereda. */
    @Synchronized
    fun clear() = keys.clear()
}

/** Rutas de creación operativa que llevan `Idempotency-Key`. Todo lo demás viaja como antes. */
internal fun isIdempotentCreation(method: String, path: String): Boolean {
    if (method != "POST") return false
    val clean = path.trimEnd('/').ifBlank { "/" }
    return when {
        clean == "/api/massas-launch" -> true
        clean == "/api/salida" -> true
        clean == "/api/reports" -> true
        clean == "/api/loading/drivers" -> true
        clean == "/api/loading/schedules" -> true
        clean in setOf(
            "/api/admin/categories",
            "/api/admin/drivers",
            "/api/admin/tasks",
            "/api/admin/vehicles",
            "/api/admin/users",
        ) -> true
        // Fotos: crear evidencia también duplica si la respuesta se pierde y se reintenta.
        Regex("^/api/(salida|reports)/\\d+/photos$").matches(clean) -> true
        else -> false
    }
}

class IdempotencyInterceptor(
    private val store: IdempotencyKeyStore,
    private val currentUserId: () -> Int?,
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val path = request.url.encodedPath
        if (!isIdempotentCreation(request.method, path) ||
            request.header(HEADER) != null
        ) {
            return chain.proceed(request)
        }
        val fingerprint = fingerprint(request.method, path, bodyBytes(request), currentUserId())
        val keyed = request.newBuilder().header(HEADER, store.keyFor(fingerprint)).build()
        val response = chain.proceed(keyed)
        if (response.isSuccessful) store.confirmSuccess(fingerprint)
        return response
    }

    private fun bodyBytes(request: okhttp3.Request): ByteArray {
        val body = request.body ?: return ByteArray(0)
        if (body.isOneShot() || body.isDuplex()) return ByteArray(0)
        val buffer = Buffer()
        body.writeTo(buffer)
        var bytes = buffer.readByteArray()
        // Multipart: el boundary cambia en cada reintento y no es parte de la intención; se retira
        // para que la misma foto reintentada produzca la misma huella.
        val contentType = body.contentType()?.toString().orEmpty()
        if (contentType.startsWith("multipart/")) {
            val boundary = contentType.substringAfter("boundary=", "").trim().trim('"')
            if (boundary.isNotBlank()) {
                bytes = String(bytes, Charsets.ISO_8859_1)
                    .replace(boundary, "")
                    .toByteArray(Charsets.ISO_8859_1)
            }
        }
        return bytes
    }

    companion object {
        const val HEADER = "Idempotency-Key"

        internal fun fingerprint(method: String, path: String, body: ByteArray, userId: Int?): String {
            val digest = MessageDigest.getInstance("SHA-256")
            digest.update("u${userId ?: 0}|$method|$path|".toByteArray(Charsets.UTF_8))
            digest.update(body)
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}

/**
 * Override administrativo de un bloqueo ERP (`409 erp.locked`): solo con motivo explícito.
 * Sin motivo no hay override; las cabeceras viajan juntas o no viajan.
 */
data class ErpLockOverride(val reason: String) {
    val headerValue: String get() = "true"
    val reasonHeader: String get() = reason.trim()

    companion object {
        const val HEADER = "X-Admin-Override"
        const val REASON_HEADER = "X-Override-Reason"
        const val LOCKED_CODE = "erp.locked"
        const val OVERRIDE_FORBIDDEN_CODE = "erp.override_forbidden"

        fun of(reason: String?): ErpLockOverride? =
            reason?.trim()?.takeIf { it.isNotBlank() }?.let(::ErpLockOverride)
    }
}

internal fun isErpLocked(statusCode: Int, errorCode: String?): Boolean =
    statusCode == 409 && errorCode == ErpLockOverride.LOCKED_CODE

internal fun isErpOverrideForbidden(statusCode: Int, errorCode: String?): Boolean =
    (statusCode == 403 || statusCode == 409) && errorCode == ErpLockOverride.OVERRIDE_FORBIDDEN_CODE
