package com.vibewatch.wallaby.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import android.os.Build
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Pin
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.TextButton
import com.vibewatch.wallaby.core.api.AccountSignIn
import com.vibewatch.wallaby.core.api.AddressException
import com.vibewatch.wallaby.core.api.SignInStep
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.instanceAddress
import kotlinx.coroutines.launch

/**
 * Connects to an instance: by signing in with the account (and its two-step code), which makes a
 * token for this phone, or with a personal API token made on the web. Both are checked before saving.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectScreen(notice: String? = null, initialAddress: String = "", onConnected: (Connection) -> Unit) {
    var address by rememberSaveable(initialAddress) { mutableStateOf(initialAddress) }
    var withToken by rememberSaveable { mutableStateOf(false) }
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<SignInStep.NeedsCode?>(null) }
    var token by remember { mutableStateOf("") }
    var showToken by remember { mutableStateOf(false) }
    var error by remember(notice) { mutableStateOf(notice) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    /** Signs in with the account, then with the two-step code when one is asked for. */
    fun signIn() {
        error = null
        val base = try { instanceAddress(address) } catch (problem: AddressException) { error = problem.message; return }
        busy = true
        scope.launch {
            try {
                val client = AccountSignIn(base, "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL} (Android app)")
                val waiting = pending
                when (val step = if (waiting != null) client.confirm(waiting, code) else client.signIn(username, password)) {
                    is SignInStep.Connected -> { password = ""; onConnected(step.connection) }
                    is SignInStep.NeedsCode -> { pending = step; code = "" }
                }
            } catch (problem: Exception) {
                error = problem.message ?: "Could not sign in."
            } finally {
                busy = false
            }
        }
    }

    fun connect() {
        if (!withToken) { signIn(); return }
        error = null
        val connection = try {
            Connection(instanceAddress(address), token.trim())
        } catch (problem: AddressException) {
            error = problem.message
            return
        }
        if (connection.token.isEmpty()) { error = "Paste the API token you created in Wallaby's Settings."; return }
        busy = true
        scope.launch {
            try {
                WallabyApi(connection).verify()
                onConnected(connection)
            } catch (problem: Exception) {
                error = problem.message ?: "Could not connect."
            } finally {
                busy = false
            }
        }
    }

    Box(
        Modifier.fillMaxSize().background(
            Brush.verticalGradient(0f to MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f), 0.45f to MaterialTheme.colorScheme.background),
        ),
    ) {
        Column(
            Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(Modifier.height(24.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                BrandMark(44.dp)
                Text("wallaby", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(8.dp))
            Text("Your reading,\nin your pocket.", style = MaterialTheme.typography.displaySmall)
            Text(
                "Connect to your own Wallaby to read saved articles anywhere, and save new ones from any app.",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                SegmentedButton(selected = !withToken, onClick = { withToken = false; error = null }, shape = SegmentedButtonDefaults.itemShape(0, 2)) { Text("Your account") }
                SegmentedButton(selected = withToken, onClick = { withToken = true; error = null; pending = null }, shape = SegmentedButtonDefaults.itemShape(1, 2)) { Text("API token") }
            }
            if (withToken) {
                Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainerLow, shadowElevation = 2.dp) {
                    Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Step(1, "Open Settings → API access in Wallaby and create a token for this phone.")
                        Step(2, "Scan the QR code it shows with your camera to connect in one step.")
                        Step(3, "Or enter the address and paste the token below.")
                    }
                }
            }

            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                label = { Text("Instance address") },
                placeholder = { Text("read.example.com") },
                leadingIcon = { Icon(Icons.Rounded.Language, null) },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                modifier = Modifier.fillMaxWidth().testTag("address"),
            )
            val waiting = pending
            if (!withToken && waiting == null) {
                OutlinedTextField(
                    value = username,
                    onValueChange = { username = it },
                    label = { Text("Username or email") },
                    leadingIcon = { Icon(Icons.Rounded.Person, null) },
                    singleLine = true,
                    shape = MaterialTheme.shapes.medium,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    modifier = Modifier.fillMaxWidth().testTag("username"),
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("Password") },
                    leadingIcon = { Icon(Icons.Rounded.Key, null) },
                    singleLine = true,
                    shape = MaterialTheme.shapes.medium,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (!busy) connect() }),
                    modifier = Modifier.fillMaxWidth().testTag("password"),
                )
            }
            if (!withToken && waiting != null) {
                Text(
                    if (waiting.byEmail) "Enter the code we emailed to ${waiting.destination ?: "you"}." else "Enter the code from your authenticator app, or one of your recovery codes.",
                    style = MaterialTheme.typography.bodyLarge,
                )
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it },
                    label = { Text("Code") },
                    leadingIcon = { Icon(Icons.Rounded.Pin, null) },
                    singleLine = true,
                    shape = MaterialTheme.shapes.medium,
                    keyboardOptions = KeyboardOptions(keyboardType = if (waiting.byEmail) KeyboardType.NumberPassword else KeyboardType.Ascii, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { if (!busy) connect() }),
                    modifier = Modifier.fillMaxWidth().testTag("code"),
                )
                TextButton(onClick = { pending = null; code = ""; error = null }) { Text("Start again") }
            }
            if (withToken) OutlinedTextField(
                value = token,
                onValueChange = { token = it },
                label = { Text("API token") },
                leadingIcon = { Icon(Icons.Rounded.Key, null) },
                trailingIcon = {
                    IconButton(onClick = { showToken = !showToken }) {
                        Icon(if (showToken) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (showToken) "Hide token" else "Show token")
                    }
                },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                visualTransformation = if (showToken) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (!busy) connect() }),
                modifier = Modifier.fillMaxWidth().testTag("token"),
            )
            error?.let {
                Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.errorContainer) {
                    Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Icon(Icons.Rounded.ErrorOutline, null, tint = MaterialTheme.colorScheme.onErrorContainer)
                        Text(it, color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            Button(onClick = ::connect, enabled = !busy, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth().height(56.dp)) {
                if (busy) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp, color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.width(12.dp))
                    Text("Checking your instance…")
                } else {
                    Text(if (withToken) "Connect" else if (pending != null) "Verify" else "Sign in", fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.width(8.dp))
                    Icon(Icons.AutoMirrored.Rounded.ArrowForward, null)
                }
            }
            Text(
                if (withToken) "Your token is encrypted with a key kept in this phone's secure hardware."
                else "Signing in makes a token for this phone, listed under Settings → API access, where you can revoke it. Your password isn't kept.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }
}

@Composable
private fun Step(number: Int, text: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.size(26.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary), contentAlignment = Alignment.Center) {
            Text("$number", color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        }
        Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 3.dp))
    }
}
