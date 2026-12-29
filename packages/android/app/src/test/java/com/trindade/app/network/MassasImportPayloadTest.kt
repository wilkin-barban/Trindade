package com.trindade.app.network

import com.trindade.app.di.NetworkModule
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * El cuerpo de la importación de un asiento, tal como viaja por la red.
 *
 * Fase 2: solo identidad (`date`, `ent_lan`). Producto, cajas y operador los deriva el servidor
 * del espejo con procedencia; mandarlos solo puede contradecirlo y el esquema estricto rechaza
 * claves de más. El lanzamiento manual sigue viajando con items.
 */
class MassasImportPayloadTest {

    private val appJson: Json = NetworkModule.provideBackendJson(NetworkModule.provideJson())

    @Test
    fun `an imported seat travels with identity only`() {
        val body = appJson.encodeToString(
            CreateMassasLaunchRequest.serializer(),
            CreateMassasLaunchRequest(date = "2026-10-30", entLan = 35937, items = null),
        )

        assertEquals("""{"date":"2026-10-30","ent_lan":35937}""", body)
    }

    @Test
    fun `a manual batch names each line operator and no seat`() {
        val body = appJson.encodeToString(
            CreateMassasLaunchRequest.serializer(),
            CreateMassasLaunchRequest(
                date = "2026-10-30",
                items = listOf(
                    CreateMassasLaunchItem("5000", 27, operatorName = "ALICE"),
                    CreateMassasLaunchItem("22", 3, operatorName = "BOB"),
                ),
            ),
        )

        val json = appJson.parseToJsonElement(body).jsonObject
        assertFalse(json.containsKey("ent_lan"))
        assertFalse(json.containsKey("operator_name"))
        val items = json.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals("ALICE", items[0].getValue("operator_name").jsonPrimitive.content)
        assertEquals("BOB", items[1].getValue("operator_name").jsonPrimitive.content)
    }

    @Test
    fun `a line with no operator sends no key at all`() {
        val body = appJson.encodeToString(
            CreateMassasLaunchRequest.serializer(),
            CreateMassasLaunchRequest(
                date = "2026-10-30",
                items = listOf(
                    CreateMassasLaunchItem("22", 3),
                    CreateMassasLaunchItem("5000", 27, operatorName = "BOB"),
                ),
            ),
        )

        val items = appJson.parseToJsonElement(body).jsonObject
            .getValue("items").jsonArray.map { it.jsonObject }
        assertFalse(items[0].containsKey("operator_name"))
        assertEquals("BOB", items[1].getValue("operator_name").jsonPrimitive.content)
    }
}
