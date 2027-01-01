package com.trindade.app.salida

import com.trindade.app.contract.models.SalidaMovementLock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Clasificación de la negativa del servidor al borrar: absoluta, sorteable o override prohibido. */
class SalidaDeleteClassificationTest {
    @Test
    fun `a locked movement with absolute true is classified as absolute`() {
        val body = """{"code":"erp.locked","error":"locked","details":{"reasons":["erp-confirmed"],"absolute":true}}"""
        assertEquals(SalidaDeleteOutcome.AbsoluteLocked, salidaDeleteFailure(409, body))
    }

    @Test
    fun `a locked movement without absolute remains overridable`() {
        val body = """{"code":"erp.locked","error":"locked","details":{"reasons":["claim-active"],"absolute":false}}"""
        assertEquals(SalidaDeleteOutcome.Locked, salidaDeleteFailure(409, body))
    }

    @Test
    fun `an override requested by a non administrator is forbidden`() {
        val body = """{"code":"erp.override_forbidden","error":"forbidden"}"""
        assertEquals(SalidaDeleteOutcome.OverrideForbidden, salidaDeleteFailure(403, body))
    }

    @Test
    fun `another failure is left for the generic message`() {
        assertNull(salidaDeleteFailure(409, """{"code":"SALIDA_NOT_FOUND","error":"missing"}"""))
        assertNull(salidaDeleteFailure(500, """{"code":"erp.locked"}"""))
    }

    @Test
    fun `the contract carries the lock summary and its absolute marker`() {
        val lock = SalidaMovementLock(SalidaMovementLock.Reason.reconciledMinusPartial, absolute = true)
        assertEquals("reconciled-partial", lock.reason.value)
        assertEquals(true, lock.absolute)
    }
}
