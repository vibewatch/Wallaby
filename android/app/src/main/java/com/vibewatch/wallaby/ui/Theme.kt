package com.vibewatch.wallaby.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// The web app's palette: a terracotta accent on warm paper, and its dark counterpart.
private val Terracotta = Color(0xFFB74E32)
private val TerracottaLight = Color(0xFFE8876B)

private val LightColors = lightColorScheme(
    primary = Terracotta,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFF7DED5),
    onPrimaryContainer = Color(0xFF3A1206),
    background = Color(0xFFF5F4ED),
    onBackground = Color(0xFF22211D),
    surface = Color(0xFFFBFAF5),
    onSurface = Color(0xFF22211D),
    surfaceVariant = Color(0xFFEBE8DD),
    onSurfaceVariant = Color(0xFF5C5A52),
    outline = Color(0xFFCFCBBE),
    outlineVariant = Color(0xFFE2DED2),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF8F7F1),
    surfaceContainer = Color(0xFFF2F0E8),
    surfaceContainerHigh = Color(0xFFEEECE3),
    surfaceContainerHighest = Color(0xFFE9E6DC),
)

private val DarkColors = darkColorScheme(
    primary = TerracottaLight,
    onPrimary = Color(0xFF3A1206),
    primaryContainer = Color(0xFF5A2414),
    onPrimaryContainer = Color(0xFFF7DED5),
    background = Color(0xFF181816),
    onBackground = Color(0xFFE9E6DC),
    surface = Color(0xFF201F1C),
    onSurface = Color(0xFFE9E6DC),
    surfaceVariant = Color(0xFF2C2B27),
    onSurfaceVariant = Color(0xFFB9B5A8),
    outline = Color(0xFF4A4842),
    outlineVariant = Color(0xFF34332E),
    surfaceContainerLowest = Color(0xFF131311),
    surfaceContainerLow = Color(0xFF1D1C19),
    surfaceContainer = Color(0xFF22211E),
    surfaceContainerHigh = Color(0xFF292825),
    surfaceContainerHighest = Color(0xFF33322E),
)

@Composable
fun WallabyTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) DarkColors else LightColors, content = content)
}
