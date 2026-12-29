package com.trindade.app.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * El login que el nombre sugiere y el mensaje que lleva la temporal del servidor.
 *
 * Ya no hay contraseña derivada del login: la genera el servidor al crear o restablecer, y este
 * cliente solo la transporta en el mensaje, con la línea de cambio obligatorio. Sin temporal, el
 * mensaje no promete ninguna contraseña.
 */
class SharePasswordTest {

    @Test
    fun `derives the login from the name, without accents, capitals or dots`() {
        assertEquals("joaodasilva", deriveUsername("João da Silva"))
        assertEquals("mariajose", deriveUsername("María José"))
        assertEquals("pedro", deriveUsername("  Pedro  "))
        assertEquals("anapaula", deriveUsername("Ana Paula!"))
        assertEquals("joaosilva2", deriveUsername("joao.silva_2"))
        // The ERP writes the operator on the seat, and that name is how the account gets created.
        assertEquals("joaoh", deriveUsername("JOAO H"))
        assertEquals("jefferson", deriveUsername("JEFFERSON"))
    }

    @Test
    fun `the message carries the server temporary and the mandatory change line`() {
        val message = buildShareMessage(
            ShareMessageParams(
                credentials = ShareCredentials(
                    enabled = true,
                    displayName = "Pedro",
                    username = "pedro",
                    password = "TempDoServidor123",
                ),
            ),
        )

        assertTrue(message.contains("Usuário: *pedro*"))
        assertTrue(message.contains("Senha temporária: *TempDoServidor123*"))
        assertTrue(message.contains("No primeiro acesso, você deverá trocar esta senha."))
    }

    @Test
    fun `without a temporary the message promises no password`() {
        val message = buildShareMessage(
            ShareMessageParams(
                credentials = ShareCredentials(enabled = false, displayName = "Pedro"),
            ),
        )

        assertFalse(message.contains("Senha"))
        assertFalse(message.contains("Credenciais"))
    }
}
