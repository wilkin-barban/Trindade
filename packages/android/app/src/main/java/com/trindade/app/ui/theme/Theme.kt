package com.trindade.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Brand palette drawn from Variant F visual identity ("cinta dinâmica"):
// - Primary: Brand red #B42025 (matching launcher background, site theme-color, and logomarca)
// - Secondary: Warm gold #855400 (derived from ribbon/wheat dynamic accents)
// - Warm neutrals: Off-white background/surface #FFF8F6 with warm tint #F4DDDA surfaceVariant
// - Contrast: onPrimary #FFFFFF provides 6.6:1 WCAG AA contrast over primary #B42025
val BrandRed = Color(0xFFB42025)

/** El verde de WhatsApp, para la acción de compartir: es una marca, no un rol del tema. */
val BrandWhatsApp = Color(0xFF15803D) // White label: 5.02:1 contrast.
val BrandOnPrimary = Color(0xFFFFFFFF)
val BrandPrimaryContainer = Color(0xFFFFDAD6)
val BrandOnPrimaryContainer = Color(0xFF410005)

val BrandGold = Color(0xFF855400)
val BrandOnSecondary = Color(0xFFFFFFFF)
val BrandSecondaryContainer = Color(0xFFFFDDB3)
val BrandOnSecondaryContainer = Color(0xFF2B1700)

val BrandTertiary = Color(0xFF775653)
val BrandOnTertiary = Color(0xFFFFFFFF)
val BrandTertiaryContainer = Color(0xFFFFDAD6)
val BrandOnTertiaryContainer = Color(0xFF2D1513)

val BrandBackground = Color(0xFFFFF8F6)
val BrandOnBackground = Color(0xFF221919)
val BrandSurface = Color(0xFFFFF8F6)
val BrandOnSurface = Color(0xFF221919)
val BrandSurfaceVariant = Color(0xFFF4DDDA)
val BrandOnSurfaceVariant = Color(0xFF534341)

val BrandOutline = Color(0xFF857371)
// D3: oscurecido desde #D8C2BF (1,62:1 sobre el fondo, casi invisible en tarjetas/chips) a
// #A98A85: 3,0:1 sobre BrandBackground y 2,72:1 sobre surfaceContainer, el mínimo no textual.
val BrandOutlineVariant = Color(0xFFA98A85)

val BrandError = Color(0xFFBA1A1A)
val BrandOnError = Color(0xFFFFFFFF)
val BrandErrorContainer = Color(0xFFFFDAD6)
val BrandOnErrorContainer = Color(0xFF410002)

// The help action's amber. It is not a role of the scheme -- M3 has no "aside" colour -- and it stays
// outside `primary`/`secondary` because help is not part of the flow it explains. It lives here, with the
// rest of the palette, and not as a literal inside a component, so the whole app keeps one rule: a hex
// colour exists in this file and nowhere else.
// D3: oscurecido desde #D97706 (3,04:1 sobre el fondo claro, insuficiente para el icono/texto
// pequeño de Ayuda) a #92400E: 6,76:1 sobre BrandBackground y 6,13:1 sobre surfaceContainer,
// AA en ambas superficies donde la Ayuda se dibuja.
val HelpAmber = Color(0xFF92400E)
val SuccessGreen = Color(0xFF2E7D32)

val BrandSurfaceContainerLowest = Color(0xFFFFFFFF)
val BrandSurfaceContainerLow = Color(0xFFFFF1EE)
val BrandSurfaceContainer = Color(0xFFFBEBE8)
val BrandSurfaceContainerHigh = Color(0xFFF5E5E2)
val BrandSurfaceContainerHighest = Color(0xFFEFE0DC)

val TrindadeLightColorScheme: ColorScheme = lightColorScheme(
    primary = BrandRed,
    onPrimary = BrandOnPrimary,
    primaryContainer = BrandPrimaryContainer,
    onPrimaryContainer = BrandOnPrimaryContainer,
    secondary = BrandGold,
    onSecondary = BrandOnSecondary,
    secondaryContainer = BrandSecondaryContainer,
    onSecondaryContainer = BrandOnSecondaryContainer,
    tertiary = BrandTertiary,
    onTertiary = BrandOnTertiary,
    tertiaryContainer = BrandTertiaryContainer,
    onTertiaryContainer = BrandOnTertiaryContainer,
    error = BrandError,
    onError = BrandOnError,
    errorContainer = BrandErrorContainer,
    onErrorContainer = BrandOnErrorContainer,
    background = BrandBackground,
    onBackground = BrandOnBackground,
    surface = BrandSurface,
    onSurface = BrandOnSurface,
    surfaceVariant = BrandSurfaceVariant,
    onSurfaceVariant = BrandOnSurfaceVariant,
    outline = BrandOutline,
    outlineVariant = BrandOutlineVariant,
    surfaceContainerLowest = BrandSurfaceContainerLowest,
    surfaceContainerLow = BrandSurfaceContainerLow,
    surfaceContainer = BrandSurfaceContainer,
    surfaceContainerHigh = BrandSurfaceContainerHigh,
    surfaceContainerHighest = BrandSurfaceContainerHighest,
    // D4: los roles que faltaban caian al lavanda por defecto de Material (el fondo
    // del drawer era el caso visible). Todos salen de la misma paleta calida.
    surfaceDim = BrandSurfaceContainerHighest,
    surfaceBright = BrandSurface,
    surfaceTint = BrandRed,
    inverseSurface = BrandOnSurface,
    inverseOnSurface = BrandSurface,
    inversePrimary = BrandPrimaryContainer,
    scrim = Color(0xFF000000),
)

/**
 * La escala de radios de toda la app (D3): un solo sistema para tarjetas, botones, campos,
 * superficies internas y diálogos, declarado en el tema y no como literales en cada pantalla.
 *
 * - `extraSmall` 8dp: superficies internas pequeñas (chips de estado, miniaturas, filas de tabla).
 * - `small` 12dp: botones con forma explícita y campos de texto.
 * - `medium` 12dp: tarjetas (la forma que `Card` toma del tema).
 * - `large` 16dp: superficies grandes dentro de diálogos personalizados.
 * - `extraLarge` 24dp: diálogos ([com.trindade.app.ui.components.AppAlertDialog] y los
 *   `BasicAlertDialog` de ayuda/picker).
 *
 * Sin esto los radios eran el default de la librería o un `RoundedCornerShape(...)` suelto por
 * pantalla (6/8/10/12dp conviviendo); el test de higiene D3 prohíbe el literal fuera de aquí.
 * Los botones M3 sin forma explícita conservan su píldora completa, que es la forma de botón
 * del sistema; quien necesite otra usa `MaterialTheme.shapes.small`.
 */
val TrindadeShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

/**
 * Las sombras de la app (D3): Compose no tiene token de elevación en `MaterialTheme`, así que
 * viven aquí junto a la paleta. Tarjeta en reposo, barra inferior de guardado y diálogo son los
 * tres únicos niveles; una pantalla no inventa el suyo.
 */
object TrindadeElevation {
    val card = 1.dp
    val bottomBar = 8.dp
    val dialog = 6.dp
}

/**
 * Piso de microtexto (D3): ningún estilo baja de 12sp. El baseline M3 trae `labelSmall` en
 * 11sp y el crédito del pie estaba en 10sp, ilegible en planta con luz fuerte; ambos suben a
 * 12sp. El resto de la escala queda como el baseline.
 */
val TrindadeTypography = Typography(
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, letterSpacing = 0.4.sp),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.5.sp,
    ),
    labelSmall = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.5.sp,
    ),
)

@Composable
fun TrindadeTheme(content: @Composable () -> Unit) {
    // D2: piso táctil de 48dp para todo control interactivo diario (chips, radios, switches,
    // botones de texto), también con guantes/manos mojadas en planta.
    CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides 48.dp) {
        MaterialTheme(
            colorScheme = TrindadeLightColorScheme,
            shapes = TrindadeShapes,
            typography = TrindadeTypography,
            content = content,
        )
    }
}
