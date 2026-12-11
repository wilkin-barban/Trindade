package com.trindade.app.massas

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.network.MassaHistoryDay
import com.trindade.app.network.MassasApi
import com.trindade.app.ui.theme.TrindadeTheme
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/**
 * La puerta de vuelta del archivo de Masas.
 *
 * Lanzar termina en el histórico, así que sin este botón volver al lanzamiento eran dos gestos: la barra superior o
 * el cajón. El archivo y el lanzamiento comparten pestaña, así que lo que se prueba es que el toque avisa a quien
 * navega; que ese aviso cierre el archivo lo decide `MainActivity`.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "es-w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MassasHistoryLaunchButtonTest {

    @get:Rule
    val compose = createComposeRule()

    /** Un repositorio que no toca la red: este caso es del botón, no de la lectura del archivo. */
    private class EmptyHistoryRepository(api: MassasApi) : MassasRepository(api) {
        override suspend fun history(): List<MassaHistoryDay>? = emptyList()
    }

    @Test
    fun `the history offers a way back to the launch in one click`() {
        val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
        val retrofit = Retrofit.Builder()
            .baseUrl("http://localhost/")
            .client(OkHttpClient())
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()
        val viewModel = MassasHistoryViewModel(EmptyHistoryRepository(retrofit.create(MassasApi::class.java)))

        var opened = 0
        compose.setContent {
            TrindadeTheme {
                MassasHistoryScreen(
                    viewModel = viewModel,
                    onSelectDate = {},
                    onOpenLaunch = { opened += 1 },
                )
            }
        }

        compose.onNodeWithTag("massas-history-open-launch").assertIsDisplayed().performClick()

        assertEquals("the button reports the way back once per click", 1, opened)
    }
}
