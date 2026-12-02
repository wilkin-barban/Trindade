package com.trindade.app.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The QR encoder, tested as what it is: a string in, a matrix of modules out.
 *
 * No Compose, no Android graphics, no device -- the screen only paints what this returns, so the size and
 * the shape of the symbol can be asserted here, where a wrong answer is cheap to find.
 */
class ShareQrCodeTest {

    /** The link the iPhone choice hands a camera: the deployment's own address, 32 bytes. */
    private val webTarget = "https://trindademasas.duckdns.org"

    @Test
    fun `a known destination produces a code of the expected size`() {
        val code = requireNotNull(encodeShareQrCode(webTarget)) { "a real link must encode" }

        // 32 bytes in byte mode at correction level M do not fit a version 2 symbol (26 bytes of capacity)
        // and fit a version 3 one (42), whose side is 17 + 4 * 3 modules. The number is the symbology's and
        // not ours: an encoder that chose another version would be a different, less reliable code.
        assertEquals(29, code.size)
        assertEquals("a square symbol has size * size modules", 29 * 29, code.moduleCount())
    }

    @Test
    fun `the matrix is a QR symbol, finder patterns included`() {
        val code = requireNotNull(encodeShareQrCode(webTarget))

        // The three finder patterns are what a camera locks onto. Their absence is the difference between a
        // grid of dark squares and a code somebody can scan.
        assertFinderPattern(code, left = 0, top = 0)
        assertFinderPattern(code, left = code.size - 7, top = 0)
        assertFinderPattern(code, left = 0, top = code.size - 7)
    }

    @Test
    fun `an empty destination produces no code`() {
        assertNull(encodeShareQrCode(""))
        assertNull(encodeShareQrCode("   "))
    }

    @Test
    fun `the symbol grows with the content, in the steps the standard allows`() {
        val small = requireNotNull(encodeShareQrCode(webTarget))
        val large = requireNotNull(encodeShareQrCode("$webTarget/api/app/download-apk"))

        assertTrue("saw ${small.size} and ${large.size}", large.size > small.size)
        assertEquals("every QR side is 21 + 4n", 0, (large.size - 21) % 4)
    }

    @Test
    fun `content too long to encode produces no code instead of throwing`() {
        assertNull(encodeShareQrCode("a".repeat(5000)))
    }

    /** The 7x7 ring-and-core every QR symbol carries in three of its corners. */
    private fun assertFinderPattern(code: ShareQrCode, left: Int, top: Int) {
        for (y in 0 until 7) {
            for (x in 0 until 7) {
                val ring = x == 0 || y == 0 || x == 6 || y == 6
                val core = x in 2..4 && y in 2..4
                assertEquals(
                    "module ${left + x},${top + y} of the finder at $left,$top",
                    ring || core,
                    code.isDark(left + x, top + y),
                )
            }
        }
    }
}
