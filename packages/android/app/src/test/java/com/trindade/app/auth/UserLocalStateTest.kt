package com.trindade.app.auth

import com.trindade.app.aero.AeroSettings
import com.trindade.app.network.ErpLockOverride
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UserLocalStateTest {

    @Test
    fun `keys are namespaced by user and another user resolves a different key`() {
        assertEquals("u7:aero_queue", UserLocalState.key(7, "aero_queue"))
        assertEquals("u8:aero_queue", UserLocalState.key(8, "aero_queue"))
        assertEquals("u7:", UserLocalState.prefix(7))
    }

    @Test
    fun `without a session there is no key and nothing is inherited`() {
        assertNull(UserLocalState.key(null, "aero_queue"))
        assertNull(UserLocalState.key(0, "aero_queue"))
        assertNull(UserLocalState.prefix(null))
    }

    @Test
    fun `erp settings never print the credential`() {
        val settings = AeroSettings(
            wsUrl = "http://192.168.25.250/api",
            username = "operator",
            password = "s3cr3t-value",
            userCode = "42",
        )
        assertFalse(settings.toString().contains("s3cr3t-value"))
        assertTrue(settings.toString().contains("<redacted>"))
    }

    @Test
    fun `an override without a reason is no override`() {
        assertNull(ErpLockOverride.of("   "))
        assertNull(ErpLockOverride.of(null))
        val override = ErpLockOverride.of("  correcao autorizada  ")
        assertEquals("true", override?.headerValue)
        assertEquals("correcao autorizada", override?.reasonHeader)
    }
}
