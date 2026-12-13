package com.vibewatch.wallaby.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// The web app's palette: a terracotta accent on warm paper, and its dark counterpart.
internal val Terracotta = Color(0xFFB74E32)
internal val TerracottaLight = Color(0xFFEE9A7C)
internal val Ochre = Color(0xFFD49A3A)
internal val Sage = Color(0xFF5E7D63)

private val LightColors = lightColorScheme(
    primary = Terracotta,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFFADCD0),
    onPrimaryContainer = Color(0xFF3A1206),
    secondary = Sage,
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFDCE8DA),
    onSecondaryContainer = Color(0xFF17301C),
    tertiary = Ochre,
    onTertiary = Color(0xFF2B1B00),
    tertiaryContainer = Color(0xFFF8E3BC),
    onTertiaryContainer = Color(0xFF3B2A00),
    background = Color(0xFFF7F4EC),
    onBackground = Color(0xFF211F1A),
    surface = Color(0xFFF7F4EC),
    onSurface = Color(0xFF211F1A),
    surfaceVariant = Color(0xFFECE7DA),
    onSurfaceVariant = Color(0xFF5E5A50),
    outline = Color(0xFFCBC5B6),
    outlineVariant = Color(0xFFE3DED1),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFFFDF8),
    surfaceContainer = Color(0xFFF1EDE3),
    surfaceContainerHigh = Color(0xFFEBE6DA),
    surfaceContainerHighest = Color(0xFFE4DFD2),
    inverseSurface = Color(0xFF2E2C27),
    inverseOnSurface = Color(0xFFF4F0E6),
    inversePrimary = TerracottaLight,
)

private val DarkColors = darkColorScheme(
    primary = TerracottaLight,
    onPrimary = Color(0xFF3A1206),
    primaryContainer = Color(0xFF5E2615),
    onPrimaryContainer = Color(0xFFFADCD0),
    secondary = Color(0xFFA9C7AA),
    onSecondary = Color(0xFF17301C),
    secondaryContainer = Color(0xFF2F4733),
    onSecondaryContainer = Color(0xFFDCE8DA),
    tertiary = Color(0xFFEBC27A),
    onTertiary = Color(0xFF3B2A00),
    tertiaryContainer = Color(0xFF574012),
    onTertiaryContainer = Color(0xFFF8E3BC),
    background = Color(0xFF161513),
    onBackground = Color(0xFFECE7DC),
    surface = Color(0xFF161513),
    onSurface = Color(0xFFECE7DC),
    surfaceVariant = Color(0xFF2C2A26),
    onSurfaceVariant = Color(0xFFBDB7AA),
    outline = Color(0xFF4D4A43),
    outlineVariant = Color(0xFF34322D),
    surfaceContainerLowest = Color(0xFF100F0E),
    surfaceContainerLow = Color(0xFF1E1D1A),
    surfaceContainer = Color(0xFF22211E),
    surfaceContainerHigh = Color(0xFF2A2925),
    surfaceContainerHighest = Color(0xFF35332F),
    inverseSurface = Color(0xFFECE7DC),
    inverseOnSurface = Color(0xFF2E2C27),
    inversePrimary = Terracotta,
)

/** Headlines and article titles are set in a serif, like a magazine; everything else is the system sans. */
private val Display = FontFamily.Serif
private val base = Typography()
private val WallabyTypography = Typography(
    displaySmall = base.displaySmall.copy(fontFamily = Display, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineLarge = base.headlineLarge.copy(fontFamily = Display, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
    headlineMedium = base.headlineMedium.copy(fontFamily = Display, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.25).sp),
    headlineSmall = base.headlineSmall.copy(fontFamily = Display, fontWeight = FontWeight.SemiBold),
    titleLarge = base.titleLarge.copy(fontFamily = Display, fontWeight = FontWeight.SemiBold),
    titleMedium = TextStyle(fontFamily = Display, fontWeight = FontWeight.SemiBold, fontSize = 18.sp, lineHeight = 24.sp),
    labelSmall = base.labelSmall.copy(fontWeight = FontWeight.Medium, letterSpacing = 0.4.sp),
)

private val WallabyShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(32.dp),
)

@Composable
fun WallabyTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) DarkColors else LightColors,
        typography = WallabyTypography,
        shapes = WallabyShapes,
        content = content,
    )
}
