package com.trindade.app.auth

import com.trindade.app.ui.components.DeveloperCredit
import androidx.annotation.StringRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.trindade.app.R

/**
 * The login form, stateless.
 *
 * State comes in and events go out, which is what lets this be rendered from a test without a
 * ViewModel, an Activity or a server. The alternative -- reading the ViewModel here -- would put the
 * screen's behaviour out of reach of anything but an instrumented test.
 *
 * The branding block at the top is the web login's own block, in the web's order -- mark, then name,
 * then tagline -- and the mark is the brand's own asset rather than a redraw of it, so the two
 * clients present the same logo at the same size: the 280.dp ceiling here is the web's `max-w-[280px]`.
 * The source asset is 300x131, so it is upscaled on a high-density screen; the web shares that limit,
 * because the repository holds no larger export.
 *
 * That block gives this screen a fixed height, and this screen is the one an operator meets on a short
 * viewport -- landscape above all -- where the branding plus the fields plus the button can exceed what
 * is available. The column therefore sits inside a scroll container, so a viewport too short to hold
 * its children scrolls to them instead of measuring a later child against shrinking space and squeezing
 * the password field or the submit button to nothing.
 *
 * The centring is kept rather than traded away for that scroll, with a minimum height equal to the
 * viewport on the content inside the container: short content still centres, tall content grows past the
 * viewport and scrolls. The web login centres this same branding-and-form block (`min-h-screen flex
 * items-center justify-center`), so matching it is part of matching the web at all.
 */
@Composable
fun LoginScreen(
    state: LoginViewModel.UiState,
    onUsernameChange: (String) -> Unit,
    onPasswordChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onRegisterClick: () -> Unit = {},
    /** El aviso de vuelta tras el cambio obligatorio: la contraseña ya es la nueva, falta entrar. */
    noticeRes: Int? = null,
    modifier: Modifier = Modifier,
) {
    // The scroll container is the column's own `verticalScroll`: that modifier is what clips and
    // scrolls, and being outermost in the chain it is also what the other two wrap. `BoxWithConstraints`
    // is here for exactly one reason -- it is what exposes `maxHeight`, the viewport height the column
    // needs as its minimum -- and it takes no part in the scrolling itself.
    //
    // The order of the three modifiers is therefore the fix, not a detail: `verticalScroll` is outermost
    // so it owns the clipping, and `heightIn(min = maxHeight)` applies to the content *inside* it.
    // Giving the column at least the viewport's height is what keeps `Arrangement.Center` centring when
    // the content is short, and the same minimum is what lets the content grow past the viewport and
    // scroll when it is not.
    BoxWithConstraints(modifier = modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .heightIn(min = maxHeight)
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // The mark, then the name, then the tagline: the web's order for this block. The heading stays
            // even though the mark carries the name, because the web deliberately draws both.
            Image(
                painter = painterResource(R.drawable.logomarca),
                // The web needs its `alt` because there the image is the only machine-readable name. Here,
                // the heading directly below already reads "Trindade Massas" to a screen reader, so a
                // description would make that name arrive twice.
                contentDescription = null,
                // Full width up to the web's `max-w-[280px]`, with the box pinned to the source's own
                // 300x131 ratio. The ratio is written out rather than left to the painter's intrinsic
                // height because this drawable lives in `drawable-nodpi`, where one pixel is one dp: an
                // `Image` measured only by `fillMaxWidth` would take the intrinsic 131dp as its height,
                // and `Fit` would then letterbox the mark inside a box taller than the mark. With the
                // ratio set, the laid-out box *is* the mark's shape and the spacers below measure against
                // the mark itself.
                modifier = Modifier.widthIn(max = 280.dp).fillMaxWidth().aspectRatio(300f / 131f),
                contentScale = ContentScale.Fit,
            )
            // Room above the heading, so the column does not start flush against the top padding.
            Spacer(Modifier.height(16.dp))
            Text(
                text = stringResource(R.string.login_title),
                style = MaterialTheme.typography.headlineMedium,
            )
            // The tagline under the name, in the muted tone this app already uses for its own lines rather
            // than a new colour.
            Spacer(Modifier.height(4.dp))
            Text(
                text = stringResource(R.string.login_tagline),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(32.dp))

            if (noticeRes != null) {
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = stringResource(noticeRes),
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(12.dp),
                    )
                }
                Spacer(Modifier.height(12.dp))
            }

            OutlinedTextField(
                value = state.username,
                onValueChange = onUsernameChange,
                label = { Text(stringResource(R.string.login_username)) },
                singleLine = true,
                enabled = !state.submitting,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))

            var passwordVisible by rememberSaveable { mutableStateOf(false) }

            OutlinedTextField(
                value = state.password,
                onValueChange = onPasswordChange,
                label = { Text(stringResource(R.string.login_password)) },
                singleLine = true,
                enabled = !state.submitting,
                visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                trailingIcon = {
                    TextButton(
                        onClick = { passwordVisible = !passwordVisible },
                        enabled = !state.submitting,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
                    ) {
                        Text(
                            text = stringResource(
                                if (passwordVisible) R.string.login_password_hide else R.string.login_password_show
                            ),
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )

            // Failures remain split by origin. Only the server's exact known credential refusal is
            // translated here; other server text is preserved verbatim. The app's own sentences cover everything
            // else: a timeout, a failed secure transport and an unreadable reply each have one of their own;
            // a host with no route to it gets the network sentence, "Sem conexão com o servidor", because
            // that is the one failure a network explains; and a Throwable this taxonomy could not name gets a
            // sentence that names no cause at all, because nothing has shown such a failure to involve a
            // network. Which case is which is decided by the view model, not here: this screen renders what it
            // is handed, looks at no cause, and asks `appSentenceOf` for the resource.
            state.message?.let { message ->
                Spacer(Modifier.height(12.dp))
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "⚠",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            text = when (message) {
                                is LoginMessage.FromServer -> when {
                                    message.text == "Invalid credentials" || message.text == "Usuário ou senha inválidos." ->
                                        stringResource(R.string.login_invalid_credentials)
                                    else -> AuthRepository.normalizeServerAuthError(message.text) ?: message.text
                                }
                                else -> stringResource(appSentenceOf(message))
                            },
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.semantics {
                                liveRegion = LiveRegionMode.Assertive
                            },
                        )
                    }
                }
            }

            Spacer(Modifier.height(24.dp))
            Button(
                onClick = onSubmit,
                enabled = state.canSubmit,
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp),
            ) {
                if (state.submitting) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                        Text(
                            text = stringResource(R.string.login_submit),
                            style = MaterialTheme.typography.labelLarge,
                        )
                    }
                } else {
                    Text(
                        text = stringResource(R.string.login_submit),
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }

            // The one way into worker registration from this screen. An outlined button rather than a plain
            // text button, so the form provides an accessible >=48dp touch target and clear interactive
            // affordance while keeping the filled button as the primary sign-in action.
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = onRegisterClick,
                enabled = !state.submitting,
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.login_register_link),
                    style = MaterialTheme.typography.labelLarge,
                )
            }

            // El crédito va como último hijo del Column y no como hermano suyo: un Box ubica a sus hijos
            // superpuestos desde arriba, así que fuera del Column aparecía sobre el logo en vez del pie.
            Spacer(Modifier.height(16.dp))
            DeveloperCredit()
        }
    }
}

/**
 * The screen with its ViewModel attached and its one navigation event handled.
 *
 * [onSignedIn] fires once per successful sign-in. `signedIn` is an event the view model hands over rather
 * than a state the caller reads, and this effect consumes it as soon as it has reported it, so the effect
 * can never be handed the same sign-in twice and the next one is a false -> true change again.
 */
@Composable
fun LoginRoute(
    onSignedIn: () -> Unit,
    onNavigateToRegister: () -> Unit = {},
    noticeRes: Int? = null,
    viewModel: LoginViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    LaunchedEffect(state.signedIn) {
        // The guard is what makes the hand-over below safe. Consuming restarts this effect with a false
        // key, and the restarted body returns here, before the callback, instead of calling the caller
        // a second time. Neither call suspends, so there is no point at which this screen tearing down
        // could strand the flag as true on the way to the next sign-in.
        if (!state.signedIn) return@LaunchedEffect
        onSignedIn()
        viewModel.consumeSignIn()
    }

    LoginScreen(
        state = state,
        onUsernameChange = viewModel::onUsernameChange,
        onPasswordChange = viewModel::onPasswordChange,
        onSubmit = viewModel::submit,
        onRegisterClick = onNavigateToRegister,
        noticeRes = noticeRes,
    )
}

/**
 * The app's own sentence for a message, as a resource id.
 *
 * One map rather than a `when` buried in the composable, because this is the part a JVM test can
 * reach: the `LoginMessage` values are asserted in `LoginViewModelTest`, but the sentence each one
 * renders was asserted nowhere until this existed. With the mapping here, swapping two ids is a
 * failing test instead of a screen that quietly says the wrong thing.
 *
 * [LoginMessage.FromServer] has no generic resource by construction -- except for the exact
 * credential refusal localized at the presentation boundary, server text is rendered verbatim. Asking for one is a
 * programming error and says so rather than returning something plausible.
 */
@StringRes
internal fun appSentenceOf(message: LoginMessage): Int = when (message) {
    LoginMessage.Timeout -> R.string.login_timeout
    LoginMessage.Tls -> R.string.login_tls
    LoginMessage.UnreadableBody -> R.string.login_unreadable_body
    LoginMessage.Unreachable -> R.string.login_unreachable
    LoginMessage.Unknown -> R.string.login_unknown
    is LoginMessage.FromServer ->
        error("LoginMessage.FromServer carries the server's own sentence; it has no resource")
}
