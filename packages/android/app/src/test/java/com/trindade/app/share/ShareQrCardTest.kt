package com.trindade.app.share

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The two things the screen has to keep, checked on its source: the card exists, and what it says when a code
 * cannot be produced is a translated sentence rather than a literal typed into the composable.
 *
 * The behaviour of the card is asserted on a rendered screen in `testDebug`; this test costs a file read and
 * guards the copy, which is the part a refactor of the layout would silently lose.
 */
class ShareQrCardTest {

    private val source: String by lazy {
        val file = File("src/main/java/com/trindade/app/share/ShareAppScreen.kt")
        assertTrue("ShareAppScreen.kt must be readable from the module directory", file.exists())
        file.readText()
    }

    @Test
    fun `the screen draws the QR card`() {
        assertTrue(
            "the card titled like the web's is what makes the module's code findable",
            source.contains("stringResource(R.string.share_qr_code_title)"),
        )
    }

    @Test
    fun `the QR failure sentence comes from a string resource`() {
        assertTrue(
            "the failure must read from share_qr_code_error, so both locales say it",
            source.contains("stringResource(R.string.share_qr_code_error)"),
        )
    }

    @Test
    fun `the QR card is drawn from the matrix the pure encoder returns`() {
        assertTrue(
            "the screen paints a matrix computed outside Compose, not a bitmap from a library inside it",
            source.contains("encodeShareQrCode("),
        )
    }
}
