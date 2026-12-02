import { useEffect, useId, useMemo, useRef, useState } from 'react';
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
import { isNetworkError } from '../lib/api-error-normalizer';
import { LoadingSpinner } from '../components/ui/loading-spinner';
import {
  formatPhoneMask,
  toWhatsAppNumber,
  buildShareMessage,
  deriveUsername,
  quickWorkerPassword,
  QUICK_WORKER_ROLE_ID,
  type SharePlatform,
  type ShareReleaseInfo,
} from '../lib/share-app';
import {
  activeWorkerCandidates,
  generateTemporaryPassword,
  needsPasswordSave,
  passwordHasEdgeSpaces,
  patchWorkerPassword,
  type SavedPassword,
} from '../lib/share-credentials';
import { passwordIssue } from '../lib/password-policy';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';

interface UserOptionItem {
  id: number;
  display_name: string;
  username?: string;
  /** Returned by `/api/admin/users`; the existing mode filters on these two. */
  role_name?: string;
  is_active?: number;
}

const DEFAULT_RELEASE: ShareReleaseInfo = {
  version: 'v0.5.0',
  apkUrl: 'https://trindademasas.duckdns.org/api/app/download-apk',
  webUrl: 'https://trindademasas.duckdns.org',
};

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
  const [release, setRelease] = useState<ShareReleaseInfo>(DEFAULT_RELEASE);
  const [users, setUsers] = useState<UserOptionItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [displayName, setDisplayName] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  // Sin valor por defecto: la contraseña del trabajador existente se genera al elegirlo y tiene que ser válida.
  const [password, setPassword] = useState<string>('');
  /** El par (trabajador, contraseña) que el servidor ya confirmó; evita revocar sesiones dos veces. */
  const [savedPassword, setSavedPassword] = useState<SavedPassword | null>(null);
  const [savingPassword, setSavingPassword] = useState<boolean>(false);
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
          setRelease({
            version: data.version || DEFAULT_RELEASE.version,
            apkUrl: data.apkUrl || DEFAULT_RELEASE.apkUrl,
            webUrl: data.webUrl || DEFAULT_RELEASE.webUrl,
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
  const quickPassword = quickWorkerPassword(quickLogin);

  const handleQuickNameChange = (value: string) => {
    setQuickName(value);
    if (!usernameEdited) setQuickUsername(deriveUsername(value));
  };

  const handleQuickUsernameChange = (value: string) => {
    setUsernameEdited(true);
    setQuickUsername(deriveUsername(value));
  };

  const handleSelectUser = (idStr: string) => {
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
      // Una contraseña temporal válida, visible y editable: la anterior por defecto no cumplía la política.
      setPassword(generateTemporaryPassword());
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

  const message = useMemo(() => buildShareMessage({
    platform,
    release,
    credentials: isAdmin && includeCredentials ? {
      enabled: true,
      displayName: credentialMode === 'create' ? quickName : displayName,
      username: credentialMode === 'create' ? quickLogin : username,
      password: credentialMode === 'create' ? quickPassword : password,
    } : { enabled: false },
    locale: currentLocale,
  }), [
    platform,
    release,
    isAdmin,
    includeCredentials,
    credentialMode,
    quickName,
    quickLogin,
    quickPassword,
    displayName,
    username,
    password,
    currentLocale,
  ]);

  /** Solo trabajadores activos: ni administradores, ni inactivos, ni el invitado. */
  const candidates = useMemo(() => activeWorkerCandidates(users), [users]);

  /** El próximo abrir o compartir tiene que persistir esta contraseña antes de salir. */
  const passwordPending =
    isAdmin &&
    needsPasswordSave({
      mode: credentialMode,
      includeCredentials,
      selectedUserId,
      password,
      saved: savedPassword,
    });

  /** Una contraseña vacía o fuera de política no puede llegar al servidor ni al mensaje. */
  const passwordUnusable =
    isAdmin &&
    includeCredentials &&
    credentialMode === 'existing' &&
    Boolean(selectedUserId) &&
    (password.trim() === '' || passwordHasEdgeSpaces(password) || passwordIssue(password) !== null);

  /** Un ref, y no el estado: dos clics en el mismo tick ven el mismo `savingPassword`. */
  const savingRef = useRef(false);

  const describePasswordError = (err: unknown): string => {
    if (isNetworkError(err)) return t('share.passwordNetworkError', 'Servidor inalcançável. Verifique sua conexão e tente novamente.');
    if (err instanceof ApiClientError) {
      if (err.status === 400) return t('share.passwordPolicyError', 'A senha não cumpre a política: 15 caracteres no mínimo, até 72 bytes e sem senhas comuns.');
      if (err.status === 403) return t('share.passwordForbiddenError', 'Sem permissão para alterar a senha deste trabalhador.');
      if (err.status === 404) return t('share.passwordNotFoundError', 'O trabalhador não existe mais. Atualize a lista.');
    }
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return t('share.passwordServerError', 'Não foi possível guardar a senha.') + detail;
  };

  /**
   * Persiste la contraseña del trabajador existente antes de cualquier salida.
   *
   * Devuelve `false` cuando el servidor no la aceptó: quien llama tiene que abortar sin abrir WhatsApp ni compartir
   * el APK, porque un mensaje con una clave que la cuenta no tiene es peor que no enviar nada. Toda negativa abre el
   * diálogo antes de responder: un `false` sin frase deja al administrador sin saber qué pasó.
   */
  const ensurePasswordSaved = async (workerId = selectedUserId, workerPassword = password, pending = passwordPending): Promise<boolean> => {
    if (!pending) return true;
    if (savingRef.current) return false;
    // La política se valida acá para no hacer el viaje: el servidor sigue siendo la autoridad, pero un 400
    // anunciado se evita en origen.
    if (passwordHasEdgeSpaces(workerPassword)) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordEdgeSpaces', 'La contraseña no puede empezar ni terminar con espacios: el trabajador recibiría una clave distinta de la guardada.') });
      return false;
    }
    if (passwordIssue(workerPassword) !== null) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordPolicyError', 'A senha não cumpre a política: 15 caracteres no mínimo, até 72 bytes e sem senhas comuns.') });
      return false;
    }
    savingRef.current = true;
    setSavingPassword(true);
    setFeedback(null);
    try {
      await patchWorkerPassword(api, workerId, workerPassword);
      setSavedPassword({ userId: workerId, password: workerPassword });
      setFeedback({ tone: 'ok', title: titles.password, text: t('share.passwordUpdated', 'Senha atualizada. As sessões deste trabalhador foram encerradas.') });
      return true;
    } catch (err) {
      setFeedback({ tone: 'error', title: titles.password, text: describePasswordError(err) });
      return false;
    } finally {
      savingRef.current = false;
      setSavingPassword(false);
    }
  };

  const rawDialDigits = toWhatsAppNumber(phone);
  const waLink = useMemo(() => rawDialDigits ? waMeLink(rawDialDigits, message) : null, [rawDialDigits, message]);

  /**
   * El QR, sin credenciales: es el código de descarga.
   *
   * Su destino es la conversación cuando hay número y el enlace de la plataforma elegida cuando no lo hay, y ninguno
   * de los dos lleva una contraseña. Por eso no espera a que exista el operario ni a que la clave esté guardada:
   * atarlo a esas condiciones dejaba el código en blanco justo mientras el administrador escribía el nombre.
   */
  useEffect(() => {
    let active = true;
    const qrTarget = waLink || (platform === 'android' ? release.apkUrl : release.webUrl);
    setQrError(false);
    setQrDataUrl('');
    void QRCode.toDataURL(qrTarget, { width: 220, margin: 2 })
      .then((url) => { if (active) setQrDataUrl(url); })
      .catch(() => { if (active) setQrError(true); });
    return () => { active = false; };
  }, [waLink, platform, release, reloadToken]);

  /**
   * Creates the worker explicitly when the administrator clicks "+ Cadastrar Operário".
   *
   * The role is fixed: this screen hands out workers, and a select here would be a quiet way to grant an admin.
   */
  const handleCreateWorker = async (): Promise<boolean> => {
    if (!isAdmin || !includeCredentials || credentialMode !== 'create') return true;
    const display_name = quickName.trim();
    const username = quickLogin.trim().toLowerCase();
    if (!display_name) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createNameRequired', 'Informe o nome de exibição do novo operário.') });
      return false;
    }
    if (!username) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUsernameRequired', 'Informe o nome de usuário do novo operário.') });
      return false;
    }
    if (usersError || !usersLoaded) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.passwordUsersUnavailable') });
      return false;
    }
    const existing = users.find((u) => u.username?.toLowerCase() === username);
    if (existing) {
      if (!candidates.some((u) => u.id === existing.id)) {
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUserAlreadyExists') });
        return false;
      }
      // Si el guardado falla, `ensurePasswordSaved` ya abrió el diálogo con la causa: otra frase la taparía.
      const saved = await ensurePasswordSaved(String(existing.id), quickPassword, savedPassword?.userId !== String(existing.id) || savedPassword.password !== quickPassword);
      if (saved) setCreatedUsername(username);
      return saved;
    }
    setCreating(true);
    try {
      await api.post('/admin/users', {
        username,
        display_name,
        password: quickPassword,
        role_id: QUICK_WORKER_ROLE_ID,
      });
      setCreatedUsername(username);
      return true;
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
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createUserAlreadyExists', 'Este nome de usuário já está em uso. Escolha outro login.') });
      } else {
        const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
        setFeedback({ tone: 'error', title: titles.worker, text: t('share.createServerError', 'Não foi possível cadastrar o operário.') + detail });
      }
      return false;
    } finally {
      setCreating(false);
    }
  };

  /**
   * Verifies that the worker account was explicitly created before sharing credentials (S12).
   * WhatsApp and Share APK do not create accounts on their own.
   */
  const checkWorkerCreatedBeforeAction = async (): Promise<boolean> => {
    if (!isAdmin || !includeCredentials || credentialMode !== 'create') return true;
    const username = quickLogin.trim().toLowerCase();
    if (createdUsername !== username && users.some((u) => u.username?.toLowerCase() === username)) {
      return handleCreateWorker();
    }
    if (createdUsername !== username) {
      setFeedback({ tone: 'error', title: titles.worker, text: t('share.createRequiredBeforeSend', 'Cadastre o operário antes de compartilhar o acesso.') });
      return false;
    }
    return true;
  };

  const handleOpenWhatsApp = async () => {
    // El error de /admin/users solo cierra el flujo de credenciales existentes: crear un operario no depende
    // de esa lista.
    if (usersError && credentialMode === 'existing' && includeCredentials) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordUsersUnavailable', 'Não foi possível carregar os trabalhadores. Atualize a página antes de compartilhar credenciais.') });
      return;
    }
    if (passwordUnusable) {
      setFeedback({ tone: 'error', title: titles.password, text: t('share.passwordPolicyError', 'A senha não cumpre a política: 15 caracteres no mínimo, até 72 bytes e sem senhas comuns.') });
      return;
    }
    // El botón se deshabilita sin número, pero si igual se llega acá sin enlace, la frase reemplaza al silencio.
    if (!waLink) {
      setFeedback({ tone: 'error', title: titles.whatsapp, text: t('share.waNoLink', 'Informe o celular do destinatário para abrir o chat do WhatsApp.') });
      return;
    }
    // Abrir durante el gesto; cerrar si no se puede guardar la contraseña.
    const popup = typeof window === 'undefined' ? null : window.open('', '_blank');
    if (popup) popup.opener = null;
    if (!(await checkWorkerCreatedBeforeAction())) {
      popup?.close();
      return;
    }
    const saved = await ensurePasswordSaved();
    if (!saved) {
      popup?.close();
      return;
    }
    if (popup) popup.location.href = waLink;
    else window.open(waLink, '_blank', 'noopener,noreferrer');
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
   * junto al mensaje con credenciales. Preparar no comparte nada: quien crea la cuenta y cambia la clave es el botón
   * de WhatsApp, y dejar esos efectos acá sería un reinicio silencioso de contraseñas detrás de una acción que no lo
   * anuncia.
   */
  const handlePrepareApk = async () => {
    if (preparingApk) return;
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
                  onChange={(e) => setIncludeCredentials(e.target.checked)}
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
                      onClick={() => setCredentialMode('create')}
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
                      onClick={() => setCredentialMode('existing')}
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
                        <p className="text-[11px] text-gray-500 mt-1">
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
                          <Input
                            id={quickPasswordInputId}
                            type="text"
                            readOnly
                            value={quickPassword}
                            className="h-11 text-sm font-mono bg-gray-50 text-gray-700 cursor-not-allowed border-gray-200"
                            data-testid="share-quick-password"
                          />
                        </div>
                      </div>
                      <p className="text-[11px] text-gray-500" data-testid="share-create-on-send">
                        {t('share.createOnSend', 'A conta é criada ao enviar por WhatsApp: é o mesmo botão que cadastra o operário ou atualiza a senha.')}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        {t('share.quickPasswordHint', 'A senha é gerada com o usuário e enviada junto com as instruções.')}
                      </p>


                      {createdUsername === quickLogin.trim().toLowerCase() && (
                        <div
                          role="status"
                          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"
                          data-testid="share-create-success"
                        >
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                          <span>{t('share.createSuccess', 'Operário cadastrado com sucesso! A conta está habilitada para uso.')}</span>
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
                      <p className="mt-1 text-xs text-red-600" role="alert">
                        {t('share.usersError')}
                      </p>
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
                    <Input
                      id={passwordInputId}
                      type="text"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t('share.passwordPlaceholder', 'Senha temporária')}
                      className="h-10 text-sm font-mono border-gray-300"
                    />
                    <p className="text-[11px] text-gray-500 mt-1">
                      {t('share.adminPasswordHint', 'Geramos uma senha temporária válida ao escolher o trabalhador. Você pode editá-la antes de compartilhar; ela só entra na conta quando você abre o chat ou compartilha o APK.')}
                    </p>
                    <p className="text-[11px] text-amber-700 mt-1">
                      {t('share.passwordRevokesSessions', 'Abrir o chat altera a senha deste trabalhador e encerra as sessões dele.')}
                    </p>
                    {savingPassword && (
                      <p className="text-[11px] text-blue-700 mt-1" role="status">
                        {t('share.passwordSaving', 'Guardando senha…')}
                      </p>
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
                {message.length} {t('share.chars', 'caracteres')}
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

              {/* A button, not a link: when the credentials belong to a worker this screen is about to create,
                  the account has to exist before WhatsApp opens, and an anchor cannot wait. Without a number the
                  button is disabled, as on Android, and the label says why. */}
              <button
                type="button"
                onClick={() => void handleOpenWhatsApp()}
                disabled={creating || !waLink}
                className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg font-medium text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  waLink && platform === 'ios'
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                    : 'border border-emerald-600 text-emerald-700 hover:bg-emerald-50'
                }`}
                data-testid="share-open-whatsapp"
              >
                <MessageCircle className="h-4 w-4" />
                {creating
                  ? t('share.creatingWorker', 'Criando operário...')
                  : waLink
                    ? t('share.openTextChat', 'Abrir Chat no WhatsApp')
                    : t('share.enterPhoneToSend', 'Informe o celular para abrir chat')}
              </button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm text-center space-y-3">
            <div className="flex items-center justify-center gap-1.5 text-sm font-semibold text-gray-800">
              <QrCode className="h-4 w-4 text-blue-600" />
              <span>{t('share.qrCodeTitle', 'Escanear Código QR')}</span>
            </div>
            <p className="text-xs text-gray-500 max-w-xs mx-auto">
              {waLink
                ? t('share.qrWithPhone', 'Aponte a câmera do celular para abrir a conversa com mensagem preenchida.')
                : t('share.qrWithoutPhone', 'Aponte a câmera para acessar o link de download ou aplicativo web.')}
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
