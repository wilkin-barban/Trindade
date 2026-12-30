package com.trindade.app.network

import com.trindade.app.contract.models.CreateReportRequestTemperaturesInner
import com.trindade.app.contract.models.ReportDetailTemperaturesInner
import com.trindade.app.contract.models.ReportTemperatureDetail
import com.trindade.app.di.NetworkModule
import java.math.BigDecimal
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Direct JSON serialization and deserialization contracts using the application's [Json] serializer.
 *
 * Exercises the serializer provided by [NetworkModule.provideJson] to verify:
 * 1. Temperature model decoding with [BigDecimal] values.
 */
class JsonSerializationTest {

    private val appJson: Json = NetworkModule.provideJson()

    @Test
    fun `ReportTemperatureDetail decodes value with BigDecimal using app json`() {
        val rawJson = """{"location":"Baú","location_es":"Caja","readingIndex":1,"value":4.5}"""
        val decoded = appJson.decodeFromString(ReportTemperatureDetail.serializer(), rawJson)

        assertEquals("Baú", decoded.location)
        assertEquals("Caja", decoded.locationEs)
        assertEquals(1, decoded.readingIndex)
        assertEquals(BigDecimal("4.5"), decoded.value)
    }

    @Test
    fun `ReportDetailTemperaturesInner decodes decimal temperature with BigDecimal using app json`() {
        val rawJson = """{"location":"Câmara Fria","location_es":"Cámara Fría","readingIndex":2,"value":-18.5}"""
        val decoded = appJson.decodeFromString(ReportDetailTemperaturesInner.serializer(), rawJson)

        assertEquals("Câmara Fria", decoded.location)
        assertEquals("Cámara Fría", decoded.locationEs)
        assertEquals(2, decoded.readingIndex)
        assertEquals(BigDecimal("-18.5"), decoded.value)
    }

    @Test
    fun `CreateReportRequestTemperaturesInner decodes value with BigDecimal using app json`() {
        val rawJson = """{"location":"Baú","readingIndex":1,"value":5.0}"""
        val decoded = appJson.decodeFromString(CreateReportRequestTemperaturesInner.serializer(), rawJson)

        assertEquals("Baú", decoded.location)
        assertEquals(1, decoded.readingIndex)
        assertEquals(BigDecimal("5.0"), decoded.value)
    }

    @Test
    fun `MassasLaunchDayView decodes a launch with user_id null after a definitive deletion`() {
        // Tras la exclusión definitiva el backend emite user_id: null y la autoría en display_name:
        // antes el DTO escrito a mano lo exigía no nulo y el día entero dejaba de cargar.
        val rawJson = """{"date":"2026-12-30","products":[],"launches":[{"id":7,"launch_date":"2026-12-30","product_code":"1045","product_name":"MASSA CASEIRA","boxes":2,"units":20,"user_id":null,"username":"Gabriel Teste","display_name":"Gabriel Teste"}],"totalBoxes":2,"totalUnits":20}"""
        val decoded = appJson.decodeFromString(MassasLaunchDayView.serializer(), rawJson)
        assertEquals(1, decoded.launches.size)
        assertNull(decoded.launches[0].userId)
        assertEquals("Gabriel Teste", decoded.launches[0].displayName)
    }

    @Test
    fun `SalidaMovement decodes a movement with user_id null after a definitive deletion`() {
        val rawJson = """{"id":9,"movement_date":"2026-12-30","user_id":null,"username":"Gabriel Teste","display_name":"Gabriel Teste","created_at":"2026-12-30T10:00:00Z","items":[],"photos":[],"total_units":0,"reconciliation":{"status":"pending","ent_lans":[],"matched_item_ids":[]},"erp":null,"erp_uncertain_item_ids":[],"erp_blocked_item_ids":[],"erp_verified_absent_item_ids":[]}"""
        val decoded = appJson.decodeFromString(com.trindade.app.contract.models.SalidaMovement.serializer(), rawJson)
        assertNull(decoded.userId)
        assertEquals("Gabriel Teste", decoded.displayName)
    }

    @Test
    fun `ReportUser decodes an anonymized author with id null`() {
        val rawJson = """{"id":null,"display_name":"Gabriel Teste"}"""
        val decoded = appJson.decodeFromString(com.trindade.app.contract.models.ReportUser.serializer(), rawJson)
        assertNull(decoded.id)
        assertEquals("Gabriel Teste", decoded.displayName)
    }

    @Test
    fun `CreateReportRequestTemperaturesInner encodes BigDecimal as unquoted numeric JSON literal`() {
        val model = CreateReportRequestTemperaturesInner(location = "Baú", readingIndex = 2, value = BigDecimal("5.0"))
        val encoded = appJson.encodeToString(CreateReportRequestTemperaturesInner.serializer(), model)
        assertEquals("""{"location":"Baú","value":5.0,"readingIndex":2}""", encoded)
    }
}
