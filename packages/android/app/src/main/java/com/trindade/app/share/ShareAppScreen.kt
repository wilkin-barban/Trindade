package com.trindade.app.share

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.trindade.app.R
import com.trindade.app.export.openExternalUri
import com.trindade.app.ui.BrazilianPhoneVisualTransformation
import com.trindade.app.ui.components.ActionResultDialog
import com.trindade.app.ui.components.HelpSection
import com.trindade.app.ui.components.ModuleHelpButton
import com.trindade.app.ui.components.ModuleHelpDialog
import com.trindade.app.ui.components.SectionCard
import com.trindade.app.ui.filterPhoneDigits
import com.trindade.app.ui.resolve
import kotlinx.coroutines.launch

@Composable
fun ShareAppScreen(
    providedViewModel: ShareAppViewModel? = null,
) {
    val viewModel: ShareAppViewModel = providedViewModel ?: hiltViewModel(key = com.trindade.app.ui.LocalSessionKey.current + "-share")
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    var usersMenuExpanded by remember { mutableStateOf(false) }
    var showHelpDialog by remember { mutableStateOf(false) }
    var showResetConfirm by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // The module's own header, not a help button with a paragraph under it. The title was in the tab and
        // only in the tab, so the top of this screen was a narrow button at the right of an empty row and a
        // sentence that named nothing. The title and what the screen does now sit where they belong, and the
        // help keeps the corner it had.
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.nav_share),
                    style = MaterialTheme.typography.headlineSmall,
                )
                Text(
                    text = stringResource(R.string.share_subtitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            ModuleHelpButton(onClick = { showHelpDialog = true })
        }

        // The web's own action, in the place the web gives it: prepare the package this deployment serves,
        // so the operator does not need the store, a cable or a download to put the app on a second phone.
        // It prepares on the server and shows what was prepared; it no longer downloads or shares the file.
        if (state.platform != SharePlatform.IOS) {
            Button(
                onClick = { viewModel.prepareApk() },
                enabled = !state.preparingApk,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_share),
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.size(8.dp))
                Text(
                    text = if (state.preparingApk) {
                        stringResource(R.string.share_preparing_apk)
                    } else {
                        stringResource(R.string.share_send_apk)
                    },
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }

        // Platform selection card
        SectionCard {
            Text(stringResource(R.string.share_platform_label), style = MaterialTheme.typography.titleSmall)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip(
                    selected = state.platform == SharePlatform.ANDROID,
                    onClick = { viewModel.onPlatformSelect(SharePlatform.ANDROID) },
                    label = { Text(stringResource(R.string.share_platform_android)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = MaterialTheme.colorScheme.primary,
                        selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ),
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                )
                FilterChip(
                    selected = state.platform == SharePlatform.IOS,
                    onClick = { viewModel.onPlatformSelect(SharePlatform.IOS) },
                    label = { Text(stringResource(R.string.share_platform_iphone)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = MaterialTheme.colorScheme.primary,
                        selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ),
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                )
                FilterChip(
                    selected = state.platform == SharePlatform.BOTH,
                    onClick = { viewModel.onPlatformSelect(SharePlatform.BOTH) },
                    label = { Text(stringResource(R.string.share_platform_both)) },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = MaterialTheme.colorScheme.primary,
                        selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                        labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    ),
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                )
            }
        }

        // Credentials card (Administrator only)
        if (state.isAdmin) {
            SectionCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(stringResource(R.string.share_credentials_title), style = MaterialTheme.typography.titleSmall)
                    Switch(
                        checked = state.includeCredentials,
                        onCheckedChange = { viewModel.onIncludeCredentialsToggle(it) },
                    )
                }

                if (state.includeCredentials) {
                    // Two ways to hand over an account, never both: a new worker, or one that already exists.
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        FilterChip(
                            selected = state.credentialMode == ShareCredentialMode.CREATE,
                            onClick = { viewModel.onCredentialModeSelect(ShareCredentialMode.CREATE) },
                            label = { Text(stringResource(R.string.share_mode_create)) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = MaterialTheme.colorScheme.primary,
                                selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            ),
                            modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                        )
                        FilterChip(
                            selected = state.credentialMode == ShareCredentialMode.EXISTING,
                            onClick = { viewModel.onCredentialModeSelect(ShareCredentialMode.EXISTING) },
                            label = { Text(stringResource(R.string.share_mode_existing)) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = MaterialTheme.colorScheme.primary,
                                selectedLabelColor = MaterialTheme.colorScheme.onPrimary,
                                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                labelColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            ),
                            modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                        )
                    }

                    if (state.credentialMode == ShareCredentialMode.CREATE) {
                        OutlinedTextField(
                            value = state.quickName,
                            onValueChange = { viewModel.onQuickNameChange(it) },
                            label = { Text(stringResource(R.string.share_display_name)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )

                        OutlinedTextField(
                            value = state.quickUsername,
                            onValueChange = { viewModel.onQuickUsernameChange(it) },
                            label = { Text(stringResource(R.string.profile_username)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            stringResource(R.string.share_quick_username_hint),
                            style = MaterialTheme.typography.bodySmall,
                        )

                        // Read-only on purpose: this screen creates workers, and a control here would be a
                        // quiet way to hand out an admin account.
                        OutlinedTextField(
                            value = stringResource(R.string.share_role_worker),
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(stringResource(R.string.share_role)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )

                        // La temporal la genera el servidor al cadastrar: antes de eso no hay
                        // contraseña que mostrar ni que prometer en la vista previa.
                        Text(
                            stringResource(R.string.share_temporary_password_hint),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        viewModel.currentTemporaryPassword()?.let { temporary ->
                            OutlinedTextField(
                                value = temporary,
                                onValueChange = {},
                                readOnly = true,
                                label = { Text(stringResource(R.string.share_initial_password)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        Button(
                            onClick = { viewModel.createWorker() },
                            enabled = !state.creating,
                            modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
                        ) {
                            Text(
                                text = stringResource(R.string.share_create_button),
                                style = MaterialTheme.typography.labelLarge,
                            )
                        }

                    } else {
                        // User selection
                        Text(stringResource(R.string.share_select_user), style = MaterialTheme.typography.bodySmall)
                        Box(modifier = Modifier.fillMaxWidth()) {
                            OutlinedButton(
                                onClick = { usersMenuExpanded = true },
                                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
                            ) {
                                val label = if (state.displayName.isNotBlank()) {
                                    state.displayName
                                } else {
                                    stringResource(R.string.share_select_user_placeholder)
                                }
                                Text(label)
                            }
                            DropdownMenu(
                                expanded = usersMenuExpanded,
                                onDismissRequest = { usersMenuExpanded = false },
                            ) {
                                state.users.forEach { user ->
                                    DropdownMenuItem(
                                        text = { Text("${user.displayName} (${user.username})") },
                                        onClick = {
                                            viewModel.onUserSelect(user.id)
                                            usersMenuExpanded = false
                                        },
                                    )
                                }
                            }
                        }

                        // Read-only username
                        OutlinedTextField(
                            value = state.username,
                            onValueChange = {},
                            readOnly = true,
                            label = { Text(stringResource(R.string.profile_username)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )

                        // Sin contraseña precargada ni editable: la temporal nace del
                        // restablecimiento explícito, y la actual deja de valer en ese acto.
                        Text(
                            stringResource(R.string.share_temporary_password_hint),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        viewModel.currentTemporaryPassword()?.let { temporary ->
                            OutlinedTextField(
                                value = temporary,
                                onValueChange = {},
                                readOnly = true,
                                label = { Text(stringResource(R.string.share_initial_password)) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        OutlinedButton(
                            onClick = { showResetConfirm = true },
                            enabled = state.selectedUserId != null && !state.resettingPassword,
                            modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
                        ) {
                            Text(
                                text = stringResource(R.string.share_reset_password_button),
                                style = MaterialTheme.typography.labelLarge,
                            )
                        }
                    }
                }
            }
        }

        // Destination phone field with mask
        OutlinedTextField(
            value = state.phone,
            onValueChange = { viewModel.onPhoneChange(filterPhoneDigits(it)) },
            visualTransformation = BrazilianPhoneVisualTransformation(),
            label = { Text(stringResource(R.string.share_target_whatsapp)) },
            placeholder = { Text(stringResource(R.string.whatsapp_phone_placeholder)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )

        // Preview of the message
        SectionCard {
            Text(stringResource(R.string.share_preview_label), style = MaterialTheme.typography.titleSmall)
            Text(viewModel.message(), style = MaterialTheme.typography.bodySmall)
        }

        HorizontalDivider()

        // Actions
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedButton(
                onClick = {
                    // The account has to exist before its credentials leave the phone.
                    scope.launch {
                        if (!viewModel.ensureWorkerCreated()) return@launch
                        clipboard.setText(AnnotatedString(viewModel.message()))
                        viewModel.showFeedback(R.string.share_note_copied, isSuccess = true)
                    }
                },
                enabled = !state.creating && !state.resettingPassword && viewModel.canShareCredentials(),
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.export_copy),
                    style = MaterialTheme.typography.labelLarge,
                )
            }

            Button(
                onClick = {
                    scope.launch {
                        if (!viewModel.ensureWorkerCreated()) return@launch
                        val link = viewModel.whatsappLink()
                        if (link == null) {
                            viewModel.showFeedback(R.string.share_note_invalid_phone, isSuccess = false)
                        } else if (!openExternalUri(context, link)) {
                            viewModel.showFeedback(R.string.open_app_failed, isSuccess = false)
                        }
                    }
                },
                enabled = viewModel.whatsappLink() != null && !state.creating &&
                    !state.resettingPassword && viewModel.canShareCredentials(),
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.share_send_whatsapp),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }

        // La tarjeta del QR, debajo de las acciones. Lleva solo el enlace de descarga de la
        // plataforma elegida -- nunca la conversación de WhatsApp ni credenciales, ni siquiera con
        // un teléfono escrito: el mensaje con la temporal sale por el botón de enviar, a un número
        // concreto, y un código en pantalla lo fotografía cualquiera que pase al lado.
        SectionCard {
            Text(
                text = stringResource(R.string.share_qr_code_title),
                style = MaterialTheme.typography.titleSmall,
            )
            // El QR lleva solo el enlace de descarga/web: nunca la conversación ni credenciales,
            // que viajan por el botón de enviar al número que el administrador escribió.
            val target = qrTarget(state.platform, state.release)
            // Keyed on the destination, so the code is rebuilt when the link changes and not on every
            // keystroke elsewhere in the form.
            val qrCode = remember(target) { encodeShareQrCode(target) }
            Text(
                text = stringResource(R.string.share_qr_without_phone),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (qrCode != null) {
                    QrCodeCanvas(
                        code = qrCode,
                        description = stringResource(R.string.share_qr_code_alt),
                        modifier = Modifier.size(SHARE_QR_SIZE),
                    )
                } else {
                    // The sentence the web shows when it cannot produce the image, in the same place the
                    // square would be: a code nobody could read is worse than saying there is none.
                    Box(
                        modifier = Modifier
                            .size(SHARE_QR_SIZE)
                            .background(MaterialTheme.colorScheme.errorContainer, RoundedCornerShape(12.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = stringResource(R.string.share_qr_code_error),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
            }
        }

        val modalFeedback: Pair<String, Boolean>? = when {
            state.actionFeedback != null ->
                state.actionFeedback!!.message.resolve() to state.actionFeedback!!.isSuccess
            state.createSuccess ->
                stringResource(R.string.share_create_success) to true
            state.createError != null -> when (state.createError) {
                ShareCreateError.NAME_REQUIRED -> stringResource(R.string.share_create_name_required)
                ShareCreateError.USERNAME_REQUIRED -> stringResource(R.string.share_create_username_required)
                ShareCreateError.DUPLICATED -> stringResource(R.string.share_create_duplicated)
                ShareCreateError.REFUSED -> stringResource(R.string.share_create_refused)
                ShareCreateError.UNREACHABLE -> stringResource(R.string.share_create_unreachable)
                ShareCreateError.CREATION_REQUIRED -> stringResource(R.string.share_create_required)
                ShareCreateError.ALREADY_EXISTS -> stringResource(R.string.share_create_already_exists)
                null -> ""
            } to false
            // The prepared release, with the four facts the server left on disk.
            state.preparedApk != null -> preparedApkFeedback(state.preparedApk!!) to true
            // A refusal is drawn from its code, never from the server's English message.
            state.apkPrepareError != null -> stringResource(state.apkPrepareError!!.message) to false
            state.note.isNotEmpty() ->
                state.note to true
            else -> null
        }
        modalFeedback?.let { (message, isSuccess) ->
            ActionResultDialog(
                message = message,
                isSuccess = isSuccess,
                onDismiss = viewModel::dismissFeedback,
            )
        }

        if (showResetConfirm) {
            androidx.compose.material3.AlertDialog(
                onDismissRequest = { showResetConfirm = false },
                title = { Text(stringResource(R.string.share_reset_confirm_title)) },
                text = { Text(stringResource(R.string.share_reset_confirm_body)) },
                confirmButton = {
                    Button(
                        onClick = {
                            showResetConfirm = false
                            viewModel.resetExistingPassword()
                        },
                    ) {
                        Text(stringResource(R.string.share_reset_password_button))
                    }
                },
                dismissButton = {
                    androidx.compose.material3.TextButton(onClick = { showResetConfirm = false }) {
                        Text(stringResource(R.string.users_cancel))
                    }
                },
            )
        }

        if (showHelpDialog) {
            ModuleHelpDialog(
                title = stringResource(R.string.help_share_title),
                description = stringResource(R.string.help_share_desc),
                sections = listOf(
                    HelpSection(
                        title = stringResource(R.string.help_share_platforms_title),
                        description = stringResource(R.string.help_share_platforms_desc),
                    ),
                    HelpSection(
                        title = stringResource(R.string.help_share_whatsapp_title),
                        description = stringResource(R.string.help_share_whatsapp_desc),
                    ),
                ),
                onDismissRequest = { showHelpDialog = false },
            )
        }
    }
}

/**
 * What the dialog says when the server prepared a release.
 *
 * The dialog's own title is the generic "Resultado"; the first line here names what was prepared, and the
 * body carries the version, the build, the size and the digest — the four things that let an operator tell
 * one binary from another without downloading it.
 */
@Composable
private fun preparedApkFeedback(prepared: PreparedApk): String =
    stringResource(R.string.share_apk_prepared_title) + "\n\n" + stringResource(
        R.string.share_apk_prepared_body,
        prepared.version,
        prepared.buildNumber,
        formatApkSize(prepared.size),
        prepared.sha256,
    )

/** The square the code is drawn in: the web's own 220 px, so the two screens show the same size symbol. */
private val SHARE_QR_SIZE = 220.dp

/**
 * Modules of white around the symbol -- the web's `margin: 2`.
 *
 * A scanner reads a code against its surroundings, so the quiet zone is part of the code rather than whitespace
 * somebody chose to add: the same two modules the browser draws keep the two screens showing the same symbol.
 */
private const val SHARE_QR_QUIET_ZONE_MODULES = 2

/**
 * Paints a [ShareQrCode] as the code itself: white paper, black modules, and the margin around them.
 *
 * The matrix arrives ready. Nothing is encoded here, which is the point: the part that can be wrong -- the symbol
 * -- is a pure value with its own test, and this function's only job is that every dark module reaches the screen
 * as a square in the right place.
 */
@Composable
private fun QrCodeCanvas(
    code: ShareQrCode,
    description: String,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.semantics { contentDescription = description }) {
        // Drawn rather than inherited from the theme: a code is read by a camera, and on a dark theme an
        // inverted one is not read at all.
        drawRect(color = Color.White)
        val side = code.size + 2 * SHARE_QR_QUIET_ZONE_MODULES
        val cell = size.minDimension / side
        for (y in 0 until code.size) {
            for (x in 0 until code.size) {
                if (!code.isDark(x, y)) continue
                drawRect(
                    color = Color.Black,
                    topLeft = Offset(
                        (x + SHARE_QR_QUIET_ZONE_MODULES) * cell,
                        (y + SHARE_QR_QUIET_ZONE_MODULES) * cell,
                    ),
                    size = Size(cell, cell),
                )
            }
        }
    }
}
