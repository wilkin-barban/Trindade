import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import QRCode from 'qrcode';
import {
  Share2,
  Smartphone,
  Globe,
  Layers,
  MessageCircle,
  QrCode,
  KeyRound,
  Download,
  UserPlus,
  CheckCircle2,
} from 'lucide-react';
import { api, ApiClientError } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { waMeLink } from '../lib/whatsapp';
import { ModuleHelpModal } from '../components/ui/ModuleHelpModal';
import { MessageDialog } from '../components/ui/message-dialog';
import { InlineMessage } from '../components/ui/inline-message';
import { isNetworkError } from '../lib/api-error-normalizer';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import {
  formatPhoneMask,
  toWhatsAppNumber,
  buildShareMessage,
  deriveUsername,
  QUICK_WORKER_ROLE_ID,
  type SharePlatform,
  type ShareReleaseInfo,
} from '../lib/share-app';
import { activeWorkerCandidates } from '../lib/share-credentials';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { PasswordInput } from '../components/ui/password-input';
import { useIdempotencyIntent, useSyncGuard } from '../lib/use-submission-guard';

interface UserOptionItem {
  id: number;
  display_name: string;
  username?: string;
  /** Returned by `/api/admin/users`; the existing mode filters on these two. */
  role_name?: string;
  is_active?: number;
  must_change_password?: boolean;
}

/**
 * The temporary password the server just issued, bound to the account it belongs to.
 *
 * It exists only in this state, only after a create or a reset returned it, and only for the exact
 * name/mode/worker it was issued to: touching any of those clears it, so the message can never carry
 * a password for a different person than the one on screen.
 */
interface IssuedTemporary {
  mode: 'create' | 'existing';
  userId: number;
  username: string;
  displayName: string;
  password: string;
}

/** What creating or resetting answers: the account, and the one-time temporary password. */
interface TemporaryPasswordResponse {
  user: { id: number; username: string; display_name?: string; must_change_password?: boolean };
  temporary_password: string;
}

function defaultRelease(): ShareReleaseInfo {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
  return {
    version: 'v0.5.0',
    apkUrl: origin ? `${origin}/api/app/download-apk` : '',
    webUrl: origin,
  };
}

/**
 * Lo que acaba de pasar en el módulo, en una sola forma.
 *
 * El diálogo necesita un título que nombre la acción y un texto que diga el hecho. Tenerlo tipado en un solo estado
 * es lo que impide que un rechazo vuelva a dibujarse suelto en la página: quien rechaza tiene que abrir el diálogo.
 */
interface ShareFeedback {
  tone: 'ok' | 'error';
  title: string;
  text: string;
}

/**
 * Lo que el endpoint de preparación deja servido.
 *
 * Es la misma forma del sidecar que el backend escribe: la página no decide nada, sólo informa lo que el servidor
 * verificó y guardó.
 */
interface PreparedApkInfo {
  version: string;
  buildNumber: number;
  fileName: string;
  sha256: string;
  size: number;
  preparedAt: string;
}

/**
 * Las causas de una preparación fallida, cada una con su frase.
 *
 * El backend manda un `code` estable además de la oración: el código es lo que sobrevive a una traducción y a un
 * cambio de redacción, y sin él la pantalla mostraría el texto del servidor en un idioma que no es el de la planta.
 */
const APK_PREPARE_ERRORS: Record<string, { key: string; fallback: string }> = {
  // Los tres del canal interno, que es lo que la API lee ahora: el canal no existe o GitHub no contestó, el canal
  // existe pero no publica los tres archivos, o el `build.json` anuncia un build que su propio APK desmiente.
  APK_CHANNEL_UNREACHABLE: {
    key: 'share.apkPrepareChannelUnreachable',
    fallback:
      'Não foi possível ler o canal interno: ele pode não existir ou o servidor não conseguiu falar com o GitHub. Verifique a publicação e a conexão e tente novamente; nada foi substituído.',
  },
  APK_CHANNEL_INCOMPLETE: {
    key: 'share.apkPrepareChannelIncomplete',
    fallback:
      'O canal interno não publica os três arquivos que a preparação precisa (trindade.apk, o .sha256 e o build.json), ou o build.json não é confiável. Corrija a publicação e tente novamente; nada foi substituído.',
  },
  APK_BUILD_DISAGREES: {
    key: 'share.apkPrepareBuildDisagrees',
    fallback:
      'O build.json do canal anuncia um número de build e o APK baixado traz outro. Nada foi substituído: publique o APK que o build.json descreve.',
  },
  // Los dos de `releases/latest`, que esta API ya no emite. Se quedan para una pantalla que hable con un servidor
  // viejo: borrarlos sería cambiar más de lo que esta tajada necesita.
  APK_RELEASE_UNREACHABLE: {
    key: 'share.apkPrepareUnreachable',
    fallback: 'Não foi possível consultar a última versão no GitHub. Verifique a conexão do servidor e tente novamente.',
  },
  APK_ASSET_MISSING: {
    key: 'share.apkPrepareAssetMissing',
    fallback: 'A release não publica o APK ou o arquivo .sha256. Corrija a publicação e tente novamente; nada foi substituído.',
  },
  APK_CHECKSUM_MISSING: {
    key: 'share.apkPrepareChecksumMissing',
    fallback: 'O arquivo .sha256 da release não traz o hash. Sem ele não é possível verificar o download, e nada foi substituído.',
  },
  APK_CHECKSUM_MISMATCH: {
    key: 'share.apkPrepareChecksumMismatch',
    fallback: 'O APK baixado não confere com o hash publicado. Nada foi substituído: a versão anterior continua no ar.',
  },
  APK_VERSION_CODE_UNREADABLE: {
    key: 'share.apkPrepareVersionUnreadable',
    fallback: 'Não foi possível ler o build (versionCode) do APK baixado. Nada foi substituído; gere o APK de novo e publique.',
  },
  APK_PREPARE_BUSY: {
    key: 'share.apkPrepareBusy',
    fallback:
      'Outra preparação está em andamento nesta pasta. Espere alguns minutos e tente novamente; nada foi alterado.',
  },
  APK_TARGET_BUSY: {
    key: 'share.apkPrepareTargetBusy',
    fallback:
      'A pasta de download já tem um arquivo com o nome deste binário e outro conteúdo, então nada foi substituído. Alguém alterou o arquivo servido: confira a pasta antes de preparar de novo.',
  },
  APK_RELEASE_NOT_NEWER: {
    key: 'share.apkPrepareNotNewer',
    fallback:
      'A release publicada não é mais nova que o build já servido, então nada foi substituído. Publique um build maior antes de preparar de novo.',
  },
  APK_WRITE_FAILED: {
    key: 'share.apkPrepareWriteFailed',
    fallback: 'O APK foi baixado e verificado, mas não pôde ser gravado na pasta de download. Verifique as permissões do servidor.',
  },
};

export function ShareAppPage() {
  const { t, i18n } = useTranslation();
  const { user: currentUser } = useAuth();
  const isAdmin = currentUser?.role === 'Administrador';

  const userSelectId = useId();
  const usernameInputId = useId();
  const passwordInputId = useId();
  const phoneInputId = useId();
  const credToggleId = useId();
  const quickNameInputId = useId();
  const quickUsernameInputId = useId();
  const quickPasswordInputId = useId();

  const [platform, setPlatform] = useState<SharePlatform>('android');
  const [release, setRelease] = useState<ShareReleaseInfo>(() => defaultRelease());
  const [users, setUsers] = useState<UserOptionItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [displayName, setDisplayName] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  /** La temporal que el servidor devolvió, ligada a su cuenta; sin ella no hay credenciales que enviar. */
  const [temporary, setTemporary] = useState<IssuedTemporary | null>(null);
  const [resetting, setResetting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<ShareFeedback | null>(null);
  const [includeCredentials, setIncludeCredentials] = useState<boolean>(true);
  /**
   * A worker is created from this screen by default: the admin already knows the person's name, and asking them
   * to leave, open the admin panel and come back is where the sharing stops happening. Picking an account that
   * already exists stays one tap away for the case that already had a user.
   */
  const [credentialMode, setCredentialMode] = useState<'create' | 'existing'>('create');
  const [quickName, setQuickName] = useState<string>('');
  const [quickUsername, setQuickUsername] = useState<string>('');
  /** The login is derived from the name until the admin types over it, and never after. */
  const [usernameEdited, setUsernameEdited] = useState<boolean>(false);
  /** The login whose account was already created in this visit, so sharing twice does not create twice. */
  const [createdUsername, setCreatedUsername] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);
  const [phone, setPhone] = useState<string>('');
  const [preparingApk, setPreparingApk] = useState<boolean>(false);
  const createGuard = useSyncGuard();
  const resetGuard = useSyncGuard();
  const prepareGuard = useSyncGuard();
  const createIntent = useIdempotencyIntent();
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [releaseError, setReleaseError] = useState(false);
  const [qrError, setQrError] = useState(false);
  const [usersError, setUsersError] = useState(false);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let active = true;
    setReleaseError(false);
    void api.get<{ version: string; apkUrl: string; webUrl: string }>('/app/latest-release')
      .then((data) => {
        if (active && data?.apkUrl) {
          const fallback = defaultRelease();
          setRelease({
            version: data.version || fallback.version,
            apkUrl: data.apkUrl || fallback.apkUrl,
            webUrl: data.webUrl || fallback.webUrl,
          });
        }
      })
      .catch(() => { if (active) setReleaseError(true); });
    return () => { active = false; };
  }, [reloadToken]);

  useEffect(() => {
    let active = true;
    if (!isAdmin) return;
    const fetchUsers = async () => {
      try {
        const res = await api.get<{ users: UserOptionItem[] }>('/admin/users');
        if (active && Array.isArray(res?.users)) {
          setUsers(res.users);
          setUsersLoaded(true);
          return;
        }
      } catch {}
      try {
        const res = await api.get<{ users: UserOptionItem[] }>('/users/options');
        if (active && Array.isArray(res?.users)) {
          // El fallback no trae rol ni estado: no sirve para credenciales. Se conserva para no romper otras
          // vistas, pero el modo existente queda cerrado y avisado.
          setUsers(res.users);
          setUsersError(true);
        }
      } catch {
        if (active) {
          setUsers([]);
          setUsersError(true);
        }
      }
    };
    setUsersError(false);
    void fetchUsers();
    return () => { active = false; };
  }, [isAdmin]);

  const quickLogin = quickUsername || deriveUsername(quickName);

  /** Any change to who the credentials are for retires the issued temporary password. */
  const invalidateTemporary = () => {
    setTemporary(null);
    setCreatedUsername(null);
  };

  const handleQuickNameChange = (value: string) => {
    invalidateTemporary();
    setQuickName(value);
    if (!usernameEdited) setQuickUsername(deriveUsername(value));
  };

  const handleQuickUsernameChange = (value: string) => {
    invalidateTemporary();
    setUsernameEdited(true);
    setQuickUsername(deriveUsername(value));
  };

  const handleSelectUser = (idStr: string) => {
    invalidateTemporary();
    setSelectedUserId(idStr);
    if (!idStr) {
      setDisplayName('');
      setUsername('');
      return;
    }
    const found = users.find((u) => String(u.id) === idStr);
    if (found) {
      setDisplayName(found.display_name);
      const derived = found.username || found.display_name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '.');
      setUsername(derived);
      // No password is preloaded or invented here: the account keeps its current one until the
      // administrator explicitly resets it and the server answers with the temporary.
    }
  };

  const currentLocale = (i18n.resolvedLanguage || i18n.language || 'pt-BR').startsWith('es') ? 'es' : 'pt';

  /** Los títulos del diálogo: nombran la acción a la que pertenece el aviso. */
  const titles = {
    worker: t('share.feedbackWorkerTitle', 'Registro de operário'),
    password: t('share.feedbackPasswordTitle', 'Senha do trabalhador'),
    whatsapp: t('share.feedbackWhatsAppTitle', 'Abrir WhatsApp'),
    apk: t('share.feedbackApkTitle', 'Arquivo APK'),
  };

  /**
   * The issued temporary, only while it still names the person on screen.
   *
   * Invalidation on every edit should already guarantee this; checking the binding again here is what
   * makes a stale state unable to put one worker's password in another worker's message.
   */
  const validTemporary: IssuedTemporary | null =
    temporary &&
    includeCredentials &&
    temporary.mode === credentialMode &&
    (credentialMode === 'create'
      ? temporary.username === quickLogin.trim().toLowerCase() &&
        temporary.displayName === quickName.trim()
      : temporary.userId === Number(selectedUserId) && temporary.username === username)
      ? temporary
      : null;

  /** Without credentials, or with the issued temporary in hand, the message may leave. Not before. */
  const credentialsReady = !isAdmin || !includeCredentials || validTemporary !== null;

  const message = useMemo(() => buildShareMessage({
    platform,
    release,
    credentials: isAdmin && includeCredentials ? {
      // Before the server issues a temporary there is no credentials block to preview: the greeting
      // may name the person, but no username/password pair is promised.
      enabled: validTemporary !== null,
      displayName: credentialMode === 'create' ? quickName : displayName,
      username: validTemporary?.username,
      password: validTemporary?.password,
    } : { enabled: false },
    locale: currentLocale,
  }), [
    platform,
    release,
    isAdmin,
    includeCredentials,
    credentialMode,
    quickName,
    displayName,
    validTemporary,
    currentLocale,
  ]);

  /** Solo trabajadores activos: ni administradores ni inactivos. */
  const candidates = useMemo(() => activeWorkerCandidates(users), [users]);

  const describePasswordError = (err: unknown): string => {
    if (isNetworkError(err)) return t('share.passwordNetworkError', 'Servidor inalcançável. Verifique sua conexão e tente novamente.');
    if (err instanceof ApiClientError) {
      if (err.status === 403) return t('share.passwordForbiddenError', 'Sem permissão para alterar a senha deste trabalhador.');
      if (err.status === 404) return t('share.passwordNotFoundError', 'O trabalhador não existe mais. Atualize a lista.');
    }
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return t('share.passwordServerError', 'Não foi possível gerar a senha temporária.') + detail;
  };

  const rawDialDigits = toWhatsAppNumber(phone);
  const waLink = useMemo(() => rawDialDigits ? waMeLink(rawDialDigits, message) : null, [rawDialDigits, message]);

  /**
   * El QR es solo el código de descarga.
   *
   * Su destino es siempre el enlace de la plataforma -- el APK o la web --, nunca la conversación de
   * WhatsApp: esa conversación lleva el mensaje, y el mensaje puede llevar la contraseña temporal.
   * Un QR pegado en la pared no puede ser una credencial.
   */
  useEffect(() => {
    let active = true;
    const qrTarget = platform === 'android' ? release.apkUrl : release.webUrl;
    setQrError(false);
    setQrDataUrl('');
    void QRCode.toDataURL(qrTarget, { width: 220, margin: 2 })
      .then((url) => { if (active) setQrDataUrl(url); })
      .catch(() => { if (active) setQrError(true); });
    return () => { active = false; };
  }, [platform, release, reloadToken]);

  /**
   * Creates the worker when the administrator clicks the create button, and only then.
   *
   * No password travels from here: the server issues the temporary and returns it once, bound to the
   * account it just made. The role is fixed -- this screen hands out workers, and a select here would
   * be a quiet way to grant an admin.
   */
  const handleCreateWorker = async (): Promise<void> => {
    if (!isAdmin || !includeCredentials || credentialMode !== 'create') return;
    const display_name = quickName.trim();
    const username = quickLogin.trim().toLowerCase();
    if (!display_name) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createNameRequired', 'Informe o nome de exibição do novo operário.') });
      return;
    }
    if (!username) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUsernameRequired', 'Informe o nome de usuário do novo operário.') });
      return;
    }
    if (usersError || !usersLoaded) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.passwordUsersUnavailable') });
      return;
    }
    const existing = users.find((u) => u.username?.toLowerCase() === username);
    if (existing) {
      // Never a silent reset behind a create: an account that already exists gets its temporary from
      // the existing mode, where resetting is the explicit action.
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUserAlreadyExistsReset', 'Este nome de usuário já está em uso. Selecione a conta existente e restabeleça a senha temporária.') });
      return;
    }
    if (!createGuard.tryAcquire()) return;
    setCreating(true);
    setFeedback(null);
    try {
      const userBody = {
        username,
        display_name,
        role_id: QUICK_WORKER_ROLE_ID,
      };
      const created = await api.post<TemporaryPasswordResponse>('/admin/users', userBody, {
        headers: createIntent.headersFor(userBody),
      });
      createIntent.succeed();
      if (!created?.temporary_password || !created.user) {
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.temporaryMissing', 'A conta foi criada, mas o servidor não devolveu a senha temporária. Selecione a conta existente e restabeleça a senha.') });
        return;
      }
      setTemporary({
        mode: 'create',
        userId: created.user.id,
        username: created.user.username || username,
        displayName: display_name,
        password: created.temporary_password,
      });
      setCreatedUsername(username);
      setUsers((current) => [
        ...current,
        {
          id: created.user.id,
          display_name,
          username: created.user.username || username,
          role_name: 'Trabalhador',
          is_active: 1,
          must_change_password: true,
        },
      ]);
    } catch (err) {
      if (isNetworkError(err)) {
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createNetworkError', 'Servidor inalcançável. Verifique sua conexão e tente novamente.') });
      } else if (
        err instanceof ApiClientError &&
        (err.status === 409 ||
          err.status === 400 ||
          err.message.includes('userAlreadyExists') ||
          err.message.includes('UNIQUE') ||
          err.message.toLowerCase().includes('already'))
      ) {
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUserAlreadyExistsReset', 'Este nome de usuário já está em uso. Selecione a conta existente e restabeleça a senha temporária.') });
      } else {
        const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createServerError', 'Não foi possível cadastrar o operário.') + detail });
      }
    } finally {
      setCreating(false);
      createGuard.release();
    }
  };

  /**
   * Resets an existing worker's password when the administrator clicks the reset button, and only then.
   *
   * The server issues the temporary, revokes the worker's sessions and returns the password once; it
   * is kept bound to this worker until anything about the recipient changes.
   */
  const handleResetPassword = async (): Promise<void> => {
    if (!isAdmin || !includeCredentials || credentialMode !== 'existing') return;
    if (!selectedUserId) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.resetSelectUser', 'Selecione o trabalhador antes de restabelecer a senha.') });
      return;
    }
    if (usersError) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordUsersUnavailable', 'Não foi possível carregar os trabalhadores. Atualize a página antes de compartilhar credenciais.') });
      return;
    }
    if (!resetGuard.tryAcquire()) return;
    setResetting(true);
    setFeedback(null);
    try {
      const reset = await api.post<TemporaryPasswordResponse>(`/admin/users/${selectedUserId}/reset-password`);
      if (!reset?.temporary_password || !reset.user) {
        setFeedback({ tone: 'error', title: titles.password, text: t('share.temporaryMissingReset', 'O servidor não devolveu a senha temporária. Tente restabelecer novamente.') });
        return;
      }
      setTemporary({
        mode: 'existing',
        userId: reset.user.id,
        username: reset.user.username || username,
        displayName: reset.user.display_name || displayName,
        password: reset.temporary_password,
      });
    } catch (err) {
      setFeedback({ tone: 'error', title: titles.password, text: describePasswordError(err) });
    } finally {
      setResetting(false);
      resetGuard.release();
    }
  };

  const handleOpenWhatsApp = () => {
    if (usersError && credentialMode === 'existing' && includeCredentials) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordUsersUnavailable', 'Não foi possível carregar os trabalhadores. Atualize a página antes de compartilhar credenciais.') });
      return;
    }
    // The button is disabled without a number, but reaching here without a link still gets a sentence.
    if (!waLink) {
      setFeedback({ tone: 'error', title: titles.whatsapp, text: t('share.waNoLink', 'Informe o celular do destinatário para abrir o chat do WhatsApp.') });
      return;
    }
    // Sending never creates an account or resets a password: without the issued temporary there are
    // no credentials to send, and inventing the step here would hide it inside a share button.
    if (!credentialsReady) {
      setFeedback({
        tone: 'error',
        title: titles.whatsapp,
        text: credentialMode === 'create'
          ? t('share.createRequiredBeforeSend', 'Cadastre o operário antes de compartilhar o acesso.')
          : t('share.resetRequiredBeforeSend', 'Restabeleça a senha temporária antes de compartilhar o acesso.'),
      });
      return;
    }
    window.open(waLink, '_blank', 'noopener,noreferrer');
  };

  /** Mega bytes with one decimal: the size the operator compares against what the phone reports. */
  const formatMegabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  /** La frase de un fallo de preparación, con el código del servidor como primera fuente. */
  const describePrepareError = (err: unknown): string => {
    if (isNetworkError(err)) {
      return t('share.apkPrepareNetworkError', 'Servidor inalcançável. Verifique sua conexão e tente novamente; nada foi alterado.');
    }
    if (err instanceof ApiClientError) {
      const known = err.code ? APK_PREPARE_ERRORS[err.code] : undefined;
      if (known) return t(known.key, known.fallback);
      if (err.status === 403) {
        return t('share.apkPrepareForbidden', 'Somente o Administrador pode preparar o APK. Entre com uma conta de administrador e tente novamente.');
      }
      if (err.message) return err.message;
    }
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return t('share.apkPrepareFailed', 'Não foi possível preparar o APK.') + detail;
  };

  /** Lo que se lee cuando la preparación salió bien: versión, build, tamaño y hash, tal como quedaron en el servidor. */
  const describePreparedApk = (prepared: PreparedApkInfo): string => [
    `${t('share.apkPreparedVersion', 'Versão')}: ${prepared.version}`,
    `${t('share.apkPreparedBuild', 'Build')}: ${prepared.buildNumber}`,
    `${t('share.apkPreparedSize', 'Tamanho')}: ${formatMegabytes(prepared.size)}`,
    `${t('share.apkPreparedChecksum', 'SHA-256')}: ${prepared.sha256}`,
    t('share.apkPreparedDesc', 'O arquivo já está no link de download. Abra o WhatsApp e envie o APK ao operário.'),
  ].join('\n');

  /**
   * Prepara el APK en el servidor: no descarga, no comparte y no toca ninguna cuenta.
   *
   * El botón decía «compartir» y por detrás creaba el operario y reescribía su contraseña, porque el archivo viajaba
   * junto al mensaje con credenciales. Preparar no comparte nada: crear la cuenta y restablecer la clave son sus
   * propios botones, y dejar esos efectos acá sería un reinicio silencioso de contraseñas detrás de una acción
   * que no lo anuncia.
   */
  const handlePrepareApk = async () => {
    if (!prepareGuard.tryAcquire()) return;
    setPreparingApk(true);
    setFeedback(null);
    try {
      const prepared = await api.post<PreparedApkInfo>('/app/prepare-apk', {});
      setFeedback({ tone: 'ok', title: t('share.apkPreparedTitle', 'APK preparado'), text: describePreparedApk(prepared) });
      // El anuncio y el destino del QR cambiaron: la página vuelve a leer lo que el servidor sirve ahora.
      setReloadToken((n) => n + 1);
    } catch (err) {
      setFeedback({ tone: 'error', title: titles.apk, text: describePrepareError(err) });
    } finally {
      setPreparingApk(false);
      prepareGuard.release();
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
              <Share2 className="h-6 w-6 text-blue-600" />
              {t('share.title', 'Compartilhar Trindade')}
            </h1>
            <ModuleHelpModal
              title={t('moduleHelp.share.title')}
              subtitle={t('moduleHelp.share.subtitle')}
              description={t('moduleHelp.share.description')}
              sections={t('moduleHelp.share.sections', { returnObjects: true }) as any}
            />
          </div>
          <p className="text-sm text-gray-500 mt-1">
            {t('share.subtitle', 'Envie acessos e credenciais por WhatsApp para operadores e motoristas')}
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-50 text-blue-700 text-xs font-semibold rounded-full border border-blue-200 self-start sm:self-auto">
          <span>{release.version}</span>
        </div>
      </div>

      {releaseError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
        >
          <span>{t('share.releaseError')}</span>
          <Button variant="outline" size="sm" onClick={() => setReloadToken((n) => n + 1)}>
            {t('ui.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-6">
          {/* 1. Platform */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-3">
            <label className="text-sm font-semibold text-gray-800 block">
              {t('share.platformLabel', '1. Plataforma de Acesso')}
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setPlatform('android')}
                className={`flex flex-col items-center justify-center p-3 rounded-lg border text-center transition-all ${
                  platform === 'android' ? 'border-blue-600 bg-blue-50/70 text-blue-800 font-semibold shadow-xs' : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                }`}
              >
                <Smartphone className="h-5 w-5 mb-1.5 text-emerald-600" />
                <span className="text-xs">Android (APK)</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatform('ios')}
                className={`flex flex-col items-center justify-center p-3 rounded-lg border text-center transition-all ${
                  platform === 'ios' ? 'border-blue-600 bg-blue-50/70 text-blue-800 font-semibold shadow-xs' : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                }`}
              >
                <Globe className="h-5 w-5 mb-1.5 text-blue-600" />
                <span className="text-xs">iPhone / Web</span>
              </button>
              <button
                type="button"
                onClick={() => setPlatform('both')}
                className={`flex flex-col items-center justify-center p-3 rounded-lg border text-center transition-all ${
                  platform === 'both' ? 'border-blue-600 bg-blue-50/70 text-blue-800 font-semibold shadow-xs' : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                }`}
              >
                <Layers className="h-5 w-5 mb-1.5 text-purple-600" />
                <span className="text-xs">{t('share.bothPlatforms', 'Ambos (Híbrido)')}</span>
              </button>
            </div>
          </div>

          {/* 2. Phone */}
          <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-3">
            <label htmlFor={phoneInputId} className="text-sm font-semibold text-gray-800 block">
              {t('share.phoneLabel', '2. Telefone WhatsApp do Destinatário')}
            </label>
            <Input
              id={phoneInputId}
              type="tel"
              placeholder="(11) 9XXXX-XXXX"
              value={phone}
              onChange={(e) => setPhone(formatPhoneMask(e.target.value))}
              className="h-11 text-base pl-3 font-mono"
            />
            <p className="text-xs text-gray-500">
              {t('share.phoneHint', 'Com DDD brasileiro. Digite o número para abrir o chat direto no WhatsApp.')}
            </p>
          </div>

          {/* 3. Credentials (ADMIN ONLY, ReadOnly) */}
          {isAdmin && (
            <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <label htmlFor={credToggleId} className="text-sm font-semibold text-gray-800 flex items-center gap-2 cursor-pointer">
                  <KeyRound className="h-4 w-4 text-amber-600" />
                  {t('share.includeCredentials', '3. Incluir Credenciais na Mensagem')}
                </label>
                <input
                  id={credToggleId}
                  type="checkbox"
                  checked={includeCredentials}
                  onChange={(e) => { invalidateTemporary(); setIncludeCredentials(e.target.checked); }}
                  className="h-5 w-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
              </div>

              {includeCredentials && (
                <div className="space-y-4 pt-2 border-t border-gray-100">
                  {/* Two ways to hand over an account, never both: a new worker, or one that already exists. */}
                  <div role="radiogroup" aria-label={t('share.credentialMode', 'Modo das credenciais')} className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={credentialMode === 'create'}
                      onClick={() => { if (credentialMode !== 'create') invalidateTemporary(); setCredentialMode('create'); }}
                      className={`min-h-[44px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                        credentialMode === 'create'
                          ? 'border-blue-600 bg-blue-50/70 text-blue-800'
                          : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                      }`}
                      data-testid="share-credential-mode-create"
                    >
                      {t('share.modeCreate', 'Criar Novo Operário')}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={credentialMode === 'existing'}
                      onClick={() => { if (credentialMode !== 'existing') invalidateTemporary(); setCredentialMode('existing'); }}
                      className={`min-h-[44px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                        credentialMode === 'existing'
                          ? 'border-blue-600 bg-blue-50/70 text-blue-800'
                          : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                      }`}
                      data-testid="share-credential-mode-existing"
                    >
                      {t('share.modeExisting', 'Selecionar Existente')}
                    </button>
                  </div>

                  {credentialMode === 'create' ? (
                    <div className="space-y-3" data-testid="share-quick-create">
                      <div>
                        <label htmlFor={quickNameInputId} className="text-xs font-medium text-gray-600 block mb-1">
                          {t('share.displayName', 'Nome de Exibição')}
                        </label>
                        <Input
                          id={quickNameInputId}
                          type="text"
                          value={quickName}
                          onChange={(e) => handleQuickNameChange(e.target.value)}
                          placeholder="Pedro"
                          className="h-11 text-sm border-gray-300"
                          data-testid="share-quick-name"
                        />
                      </div>
                      <div>
                        <label htmlFor={quickUsernameInputId} className="text-xs font-medium text-gray-600 block mb-1">
                          {t('share.username', 'Usuário de Login')}
                        </label>
                        <Input
                          id={quickUsernameInputId}
                          type="text"
                          value={quickUsername}
                          onChange={(e) => handleQuickUsernameChange(e.target.value)}
                          placeholder="pedro"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          className="h-11 text-sm font-mono border-gray-300"
                          data-testid="share-quick-username"
                        />
                        <p className="text-xs text-gray-500 mt-1">
                          {t('share.quickUsernameHint', 'Sugerido a partir do nome; você pode corrigir.')}
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <span className="text-xs font-medium text-gray-600 block mb-1">
                            {t('share.role', 'Função')}
                          </span>
                          {/* Fixed on purpose: this screen creates workers, and a control here would be a quiet
                              way to hand out an admin account. */}
                          <div className="flex h-11 items-center rounded-lg border border-gray-200 bg-gray-50 px-3 text-sm text-gray-700" data-testid="share-quick-role">
                            {t('share.roleWorker', 'Trabalhador')}
                          </div>
                        </div>
                        <div>
                          <label htmlFor={quickPasswordInputId} className="text-xs font-medium text-gray-600 block mb-1">
                            {t('share.password', 'Senha Temporária')}
                          </label>
                          <PasswordInput
                            id={quickPasswordInputId}
                            readOnly
                            value={validTemporary?.password ?? ''}
                            placeholder={t('share.temporaryPending', 'Será gerada pelo servidor ao cadastrar')}
                            className="h-11 text-sm font-mono bg-gray-50 text-gray-700 cursor-not-allowed border-gray-200"
                            data-testid="share-temporary-password"
                          />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500" data-testid="share-create-before-send">
                        {t('share.createBeforeSend', 'Cadastre o operário primeiro: o servidor gera a senha temporária e ela aparece aqui uma única vez, para enviar junto com as instruções.')}
                      </p>
                      <Button
                        type="button"
                        onClick={() => void handleCreateWorker()}
                        disabled={creating || validTemporary !== null || !quickName.trim() || !quickLogin.trim()}
                        className="min-h-[44px] w-full"
                        data-testid="share-create-worker-btn"
                      >
                        <UserPlus className="h-4 w-4" />
                        {creating
                          ? t('share.creatingWorker', 'Criando operário...')
                          : t('share.createWorkerAction', '+ Cadastrar Operário')}
                      </Button>


                      {createdUsername === quickLogin.trim().toLowerCase() && (
                        <div
                          role="status"
                          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
                          data-testid="share-create-success"
                        >
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                          <span>{t('share.createSuccess', 'Operário cadastrado! Envie a senha temporária acima: ela só aparece agora e deverá ser trocada ao entrar.')}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                  <>
                  <div>
                    <label htmlFor={userSelectId} className="text-xs font-medium text-gray-600 block mb-1">
                      {t('share.selectUser', 'Selecionar Usuário Cadastrado')}
                    </label>
                    <select
                      id={userSelectId}
                      value={selectedUserId}
                      onChange={(e) => handleSelectUser(e.target.value)}
                      className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">{t('share.customOrNewUser', '-- Escolher da lista --')}</option>
                      {candidates.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.display_name} {u.username ? `(@${u.username})` : ''}
                        </option>
                      ))}
                    </select>
                    {usersError && (
                      <InlineMessage tone="error" className="mt-1">
                        {t('share.usersError')}
                      </InlineMessage>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-medium text-gray-600 block mb-1">
                        {t('share.displayName', 'Nome de Exibição')}
                      </label>
                      <Input
                        type="text"
                        readOnly
                        value={displayName}
                        placeholder="--"
                        className="h-10 text-sm bg-gray-50 text-gray-700 cursor-not-allowed border-gray-200"
                      />
                    </div>
                    <div>
                      <label htmlFor={usernameInputId} className="text-xs font-medium text-gray-600 block mb-1">
                        {t('share.username', 'Usuário de Login')}
                      </label>
                      <Input
                        id={usernameInputId}
                        type="text"
                        readOnly
                        value={username}
                        placeholder="--"
                        className="h-10 text-sm bg-gray-50 text-gray-700 cursor-not-allowed border-gray-200"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor={passwordInputId} className="text-xs font-medium text-gray-600 block mb-1">
                      {t('share.password', 'Senha Temporária')}
                    </label>
                    <PasswordInput
                      id={passwordInputId}
                      readOnly
                      value={validTemporary?.password ?? ''}
                      placeholder={t('share.temporaryPendingReset', 'Será gerada pelo servidor ao restabelecer')}
                      className="h-10 text-sm font-mono bg-gray-50 text-gray-700 cursor-not-allowed border-gray-200"
                      data-testid="share-temporary-password"
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      {t('share.adminPasswordHint', 'Nenhuma senha é pré-carregada: restabelecer gera uma temporária no servidor, mostrada aqui uma única vez para enviar ao trabalhador.')}
                    </p>
                    <p className="text-xs text-amber-700 mt-1">
                      {t('share.passwordRevokesSessions', 'Restabelecer altera a senha deste trabalhador, encerra as sessões dele e ele deverá trocar a temporária ao entrar.')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleResetPassword()}
                      disabled={resetting || validTemporary !== null || !selectedUserId}
                      className="mt-2 min-h-[44px] w-full"
                      data-testid="share-reset-password-btn"
                    >
                      <KeyRound className="h-4 w-4" />
                      {resetting
                        ? t('share.resettingPassword', 'Restabelecendo senha…')
                        : t('share.resetPasswordAction', 'Restabelecer senha temporária')}
                    </Button>
                    {validTemporary && (
                      <div
                        role="status"
                        className="mt-2 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
                        data-testid="share-reset-success"
                      >
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{t('share.passwordResetSuccess', 'Senha temporária gerada. Envie-a agora: ela só aparece desta vez.')}</span>
                      </div>
                    )}
                  </div>
                  </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Preview & Actions */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                <MessageCircle className="h-4 w-4 text-emerald-600" />
                {t('share.previewTitle', 'Pré-visualização do WhatsApp')}
              </span>
              <span className="text-xs text-gray-400 font-mono">
                {message.length} {t('share.chars', { count: message.length })}
              </span>
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5 text-xs text-gray-800 font-sans whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto break-words shadow-inner">
              {message}
            </div>

            <div className="space-y-2 pt-2">
              {platform !== 'ios' && (
                <Button
                  type="button"
                  disabled={preparingApk}
                  onClick={() => void handlePrepareApk()}
                  data-testid="share-prepare-apk"
                  className="w-full min-h-[48px] bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-sm flex items-center justify-center gap-2 shadow-sm"
                >
                  {preparingApk ? (
                    <span>{t('share.preparingApk', 'Preparando arquivo APK...')}</span>
                  ) : (
                    <>
                      <Download className="h-5 w-5" />
                      <span>{t('share.sendApkFile', 'Compartilhar Arquivo APK')}</span>
                    </>
                  )}
                </Button>
              )}

              {/* Sending is only sending: creating the account and resetting the password are their own
                  buttons above, so this one stays disabled until the server-issued temporary exists --
                  and without a number, as on Android. The label says which is missing. */}
              <button
                type="button"
                onClick={handleOpenWhatsApp}
                disabled={creating || resetting || !waLink || !credentialsReady}
                className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg font-medium text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  waLink && platform === 'ios'
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                    : 'border border-emerald-600 text-emerald-700 hover:bg-emerald-50'
                }`}
                data-testid="share-open-whatsapp"
              >
                <MessageCircle className="h-4 w-4" />
                {!waLink
                  ? t('share.enterPhoneToSend', 'Informe o celular para abrir chat')
                  : !credentialsReady
                    ? credentialMode === 'create'
                      ? t('share.createRequiredBeforeSend', 'Cadastre o operário antes de compartilhar o acesso.')
                      : t('share.resetRequiredBeforeSend', 'Restabeleça a senha temporária antes de compartilhar o acesso.')
                    : t('share.openTextChat', 'Abrir Chat no WhatsApp')}
              </button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm text-center space-y-3">
            <div className="flex items-center justify-center gap-1.5 text-sm font-semibold text-gray-800">
              <QrCode className="h-4 w-4 text-blue-600" />
              <span>{t('share.qrCodeTitle', 'Escanear Código QR')}</span>
            </div>
            <p className="text-xs text-gray-500 max-w-xs mx-auto">
              {t('share.qrDownloadOnly', 'Aponte a câmera para acessar o link de download ou o aplicativo web. O QR nunca leva credenciais.')}
            </p>

            <div className="flex justify-center py-1">
              {qrDataUrl ? (
                <div className="p-2.5 bg-white border border-gray-200 rounded-xl shadow-xs inline-block">
                  <img
                    src={qrDataUrl}
                    alt={t('share.qrCodeAlt', 'Código QR de Acesso')}
                    className="w-48 h-48 sm:w-52 sm:h-52 object-contain"
                  />
                </div>
              ) : qrError ? (
                <div className="w-48 h-48 flex flex-col items-center justify-center gap-2 bg-red-50 rounded-xl border border-dashed border-red-300 text-xs text-red-600 px-3" role="alert">
                  <span>{t('share.qrError')}</span>
                  <Button variant="outline" size="sm" onClick={() => setReloadToken((n) => n + 1)}>
                    {t('ui.retry')}
                  </Button>
                </div>
              ) : (
                <div className="w-48 h-48 flex items-center justify-center bg-gray-50 rounded-xl border border-dashed border-gray-300 text-xs text-gray-400">
                  {t('share.generatingQr', 'Gerando QR Code...')}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* El único camino de los avisos del módulo: éxito y rechazo se leen en la misma ventana. */}
      <MessageDialog
        open={feedback !== null}
        tone={feedback?.tone === 'ok' ? 'success' : 'error'}
        title={feedback?.title}
        message={feedback?.text ?? ''}
        onClose={() => setFeedback(null)}
        testId="share-message"
      />
    </div>
  );
}
