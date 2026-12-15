package com.trindade.app.salida

import android.content.Context
import androidx.core.content.edit

/**
 * La baja que todavía no llegó al ERP, como intención pendiente.
 *
 * Fase 2: la cola guarda `itemIds` y los attempts del plan, nunca payloads ERP. Al reintentar se
 * reclama de nuevo y el servidor reconstruye los cuerpos desde las filas locales; un payload
 * guardado por una versión anterior jamás se reenvía: se migra por código de producto a itemIds
 * del movimiento y, si no mapea exactamente, no viaja.
 */
data class SalidaOutbox(
    val movementId: Int,
    val date: String,
    val itemIds: List<Int> = emptyList(),
    /** Attempt del último plan que intentó esta baja; el siguiente viaje lo presenta si renueva. */
    val attemptId: String? = null,
    /** Read-attempt de auto-lectura de ese plan. */
    val readAttemptId: String? = null,
    /** Códigos ERP de una cola legacy con payloads, pendientes de mapear a itemIds. */
    val legacyProductCodes: List<String> = emptyList(),
) {
    val pendingCount: Int get() = itemIds.size + legacyProductCodes.size
    val isComplete: Boolean get() = pendingCount == 0
}

/**
 * Lo que el repositorio necesita de la cola.
 *
 * Una interfaz y no la clase concreta porque el reenvío se prueba con una cola en memoria: el viaje al ERP y
 * el veredicto que se escribe en Trindade son la regla que hay que sostener, no las preferencias de Android.
 */
interface SalidaOutboxPort {
    fun save(outbox: SalidaOutbox)
    fun load(): SalidaOutbox?
    fun loadFor(movementId: Int): SalidaOutbox? = load()?.takeIf { it.movementId == movementId }
    fun clear()
    fun clearFor(movementId: Int) {
        if (load()?.movementId == movementId) clear()
    }
    fun advance(outbox: SalidaOutbox): SalidaOutbox?
}

/**
 * El almacén de la cola.
 *
 * Guarda el JSON en preferencias y lo lee con la misma forma: un archivo a medio escribir no puede dejar la app
 * con una cola que no se puede interpretar, así que una lectura fallida se trata como "no hay nada pendiente" y
 * el operario puede volver a lanzar.
 */
class SalidaOutboxStore(private val context: Context) : SalidaOutboxPort {

    private fun prefs() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun keyFor(movementId: Int): String = "${KEY}_$movementId"

    private fun decodeLegacy(): SalidaOutbox? =
        prefs().getString(KEY, null)?.let(::decode)

    override fun save(outbox: SalidaOutbox) {
        val removeLegacy = decodeLegacy()?.movementId == outbox.movementId
        prefs().edit {
            putString(keyFor(outbox.movementId), encode(outbox))
            if (removeLegacy) remove(KEY)
        }
    }

    override fun load(): SalidaOutbox? {
        val all = prefs().all
        val keyed = all.keys
            .filter { it.startsWith("${KEY}_") }
            .sorted()
            .firstNotNullOfOrNull { key -> (all[key] as? String)?.let(::decode) }
        return keyed ?: decodeLegacy()
    }

    override fun loadFor(movementId: Int): SalidaOutbox? =
        prefs().getString(keyFor(movementId), null)?.let(::decode)
            ?: decodeLegacy()?.takeIf { it.movementId == movementId }

    override fun clearFor(movementId: Int) {
        val removeLegacy = decodeLegacy()?.movementId == movementId
        prefs().edit {
            remove(keyFor(movementId))
            if (removeLegacy) remove(KEY)
        }
    }

    override fun clear() {
        val keys = prefs().all.keys.filter { it == KEY || it.startsWith("${KEY}_") }
        prefs().edit {
            keys.forEach { remove(it) }
        }
    }

    /** Marca un viaje (hasta 8 items) como confirmado; si ya no queda ninguno, la cola se vacía. */
    override fun advance(outbox: SalidaOutbox): SalidaOutbox? {
        val next = outbox.copy(itemIds = outbox.itemIds.drop(8))
        return if (next.isComplete) {
            clearFor(outbox.movementId)
            null
        } else {
            save(next)
            next
        }
    }

    companion object {
        private const val PREFS = "trindade_salida_outbox"
        private const val KEY = "pending"

        fun encode(outbox: SalidaOutbox): String = buildString {
            append("{\"movementId\":").append(outbox.movementId)
            append(",\"date\":\"").append(escape(outbox.date)).append('"')
            append(",\"itemIds\":[")
            append(outbox.itemIds.joinToString(","))
            append(']')
            outbox.attemptId?.let { append(",\"attemptId\":\"").append(escape(it)).append('"') }
            outbox.readAttemptId?.let { append(",\"readAttemptId\":\"").append(escape(it)).append('"') }
            if (outbox.legacyProductCodes.isNotEmpty()) {
                append(",\"legacyProductCodes\":[")
                append(outbox.legacyProductCodes.joinToString(",") { "\"" + escape(it) + "\"" })
                append(']')
            }
            append('}')
        }

        fun decode(raw: String): SalidaOutbox? = runCatching {
            val root = miniJson(raw) as? Map<*, *> ?: return null
            val movementId = (root["movementId"] as? Number)?.toInt() ?: return null
            val date = root["date"] as? String ?: return null
            val itemIds = (root["itemIds"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() }
                ?: emptyList()
            val legacyCodes = (root["legacyProductCodes"] as? List<*>)
                ?.mapNotNull { it as? String }
                ?: legacyTripCodes(root)
            SalidaOutbox(
                movementId = movementId,
                date = date,
                itemIds = itemIds,
                attemptId = root["attemptId"] as? String,
                readAttemptId = root["readAttemptId"] as? String,
                legacyProductCodes = legacyCodes,
            )
        }.getOrNull()

        /**
         * Cola legacy con payloads: solo se rescatan los códigos de producto de los viajes no
         * confirmados. Los cuerpos se descartan; nunca se reenvía un payload guardado.
         */
        private fun legacyTripCodes(root: Map<*, *>): List<String> {
            val done = (root["done"] as? Number)?.toInt() ?: 0
            val trips = root["trips"] as? List<*> ?: return emptyList()
            return trips.drop(done).flatMap { trip ->
                (trip as? List<*>)?.mapNotNull { entry ->
                    (entry as? Map<*, *>)?.get("PRO_COD") as? String
                } ?: emptyList()
            }
        }

        private fun escape(value: String) = value.replace("\\", "\\\\").replace("\"", "\\\"")

        /**
         * Un lector mínimo de JSON para esta forma.
         *
         * La cola es un objeto con números, listas y textos; traer una librería para eso sería otra dependencia en
         * el camino crítico de una baja que no llegó. El lector se limita a lo que [encode] escribe y devuelve
         * `null` ante cualquier otra cosa, que es la respuesta segura.
         */
        private fun miniJson(raw: String): Any? = runCatching { MiniJsonParser(raw).parse() }.getOrNull()

        private class MiniJsonParser(private val text: String) {
            private var index = 0

            fun parse(): Any? {
                val value = readValue()
                skipWhitespace()
                return value
            }

            private fun readValue(): Any? {
                skipWhitespace()
                if (index >= text.length) return null
                return when (text[index]) {
                    '{' -> readObject()
                    '[' -> readArray()
                    '"' -> readString()
                    't' -> readLiteral("true", true)
                    'f' -> readLiteral("false", false)
                    'n' -> readLiteral("null", null)
                    else -> readNumber()
                }
            }

            private fun readObject(): Map<String, Any?> {
                val map = LinkedHashMap<String, Any?>()
                expect('{')
                skipWhitespace()
                if (peek() == '}') { index++; return map }
                while (true) {
                    skipWhitespace()
                    val key = readString()
                    skipWhitespace()
                    expect(':')
                    map[key] = readValue()
                    skipWhitespace()
                    when (peek()) {
                        ',' -> { index++; continue }
                        '}' -> { index++; return map }
                        else -> error("unexpected")
                    }
                }
            }

            private fun readArray(): List<Any?> {
                val list = mutableListOf<Any?>()
                expect('[')
                skipWhitespace()
                if (peek() == ']') { index++; return list }
                while (true) {
                    list.add(readValue())
                    skipWhitespace()
                    when (peek()) {
                        ',' -> { index++; continue }
                        ']' -> { index++; return list }
                        else -> error("unexpected")
                    }
                }
            }

            private fun readString(): String {
                expect('"')
                val builder = StringBuilder()
                while (index < text.length) {
                    val char = text[index++]
                    when (char) {
                        '"' -> return builder.toString()
                        '\\' -> {
                            when (val escaped = text[index++]) {
                                'n' -> builder.append('\n')
                                't' -> builder.append('\t')
                                'r' -> builder.append('\r')
                                else -> builder.append(escaped)
                            }
                        }
                        else -> builder.append(char)
                    }
                }
                error("unterminated")
            }

            private fun readNumber(): Number {
                val start = index
                while (index < text.length && (text[index].isDigit() || text[index] == '-' || text[index] == '.')) {
                    index++
                }
                val literal = text.substring(start, index)
                return literal.toLongOrNull() ?: literal.toDoubleOrNull() ?: error("unexpected")
            }

            private fun readLiteral(literal: String, value: Any?): Any? {
                if (!text.startsWith(literal, index)) error("unexpected")
                index += literal.length
                return value
            }

            private fun skipWhitespace() {
                while (index < text.length && text[index].isWhitespace()) index++
            }

            private fun peek(): Char? = text.getOrNull(index)

            private fun expect(char: Char) {
                if (peek() != char) error("expected $char")
                index++
            }
        }
    }
}
