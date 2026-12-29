package com.trindade.app.ui

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D1 regression: with the system in dark mode the status-bar icons turned white over the app's forced
 * light theme and the clock/battery were invisible. The bars are pinned light (dark icons) in
 * `MainActivity.onCreate`, whatever the system mode is.
 *
 * A source scan, like [M3TokenHygieneTest]: the property is how the window is configured, and a frame
 * capture would need a device in dark mode to say the same thing.
 */
class LightSystemBarsTest {

    @Test
    fun `system bars stay light so their icons read on the forced light theme`() {
        val mainActivity = findSourceRoot().resolve("com/trindade/app/MainActivity.kt")
        assertTrue("MainActivity.kt not found under ${mainActivity.path}", mainActivity.isFile)
        val source = mainActivity.readText()

        assertTrue(
            "status bar must use SystemBarStyle.light",
            source.contains("statusBarStyle = SystemBarStyle.light("),
        )
        assertTrue(
            "navigation bar must use SystemBarStyle.light",
            source.contains("navigationBarStyle = SystemBarStyle.light("),
        )
        assertFalse(
            "bare enableEdgeToEdge() follows the system dark mode and whitens the icons",
            source.contains("enableEdgeToEdge()"),
        )
    }

    private fun findSourceRoot(): File {
        var directory: File? = File(System.getProperty("user.dir") ?: ".")
        while (directory != null) {
            val candidate = File(directory, "src/main/java")
            if (candidate.isDirectory) return candidate
            directory = directory.parentFile
        }
        error("Could not find src/main/java from ${System.getProperty("user.dir")}")
    }
}
