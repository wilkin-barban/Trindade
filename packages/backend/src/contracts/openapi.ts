// First, and on purpose: Zod 4 hands `.openapi` to a schema when it is created, so the extension has to run
// before the schema modules below are evaluated. See `zod-openapi.ts`.
import { z } from './zod-openapi.js';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import type { ResponseConfig } from '@asteasolutions/zod-to-openapi';
import {
  AuthProfileSchema,
  AuthUserSchema,
  LoginResponseSchema,
  ProfileResponseSchema,
  RefreshResponseSchema,
  RegisterResponseSchema,
  SetupStatusResponseSchema,
  changePasswordSchema,
  loginSchema,
  logoutSchema,
  reauthSchema,
  ReauthResponseSchema,
  refreshSessionSchema,
  registerSchema,
  updateProfileSchema,
} from '../modules/auth/auth.schema.js';
import {
  CreateDriverSchema,
  CreateScheduleSchema,
  DriverResponseSchema,
  DriverSchema,
  DriversResponseSchema,
  ExportQuerySchema,
  HistoryQuerySchema,
  LoadingBatchHistoryItemSchema,
  ScheduleHistoryResponseSchema,
  ScheduleQuerySchema,
  ScheduleResponseSchema,
  ScheduleSchema,
  SchedulesResponseSchema,
  UpdateScheduleSchema,
  VehicleSchema,
  VehiclesResponseSchema,
} from '../modules/loading/loading.schema.js';
// Every admin schema is aliased, because the admin surface declares its own `Driver`, `Vehicle` and
// driver/vehicle envelope names as wider projections than the loading module's same-named schemas.
// Importing both unaliased would be a duplicate-identifier error; importing the loading one under a
// bare name and the admin one under an alias would work but read as though the two were the same
// shape, which is the confusion the Admin component prefix exists to prevent.
import {
  CategoriesResponseSchema as AdminCategoriesResponseSchema,
  CategoryResponseSchema as AdminCategoryResponseSchema,
  CategorySchema as AdminCategorySchema,
  CreateCategorySchema as CreateAdminCategorySchema,
  CreateDriverSchema as CreateAdminDriverSchema,
  CreateTaskSchema as CreateAdminTaskSchema,
  CreateUserSchema as CreateAdminUserSchema,
  CreateVehicleSchema as CreateAdminVehicleSchema,
  DriverResponseSchema as AdminDriverResponseSchema,
  DriverSchema as AdminDriverSchema,
  DriversResponseSchema as AdminDriversResponseSchema,
  TaskListItemSchema as AdminTaskListItemSchema,
  TaskResponseSchema as AdminTaskResponseSchema,
  TaskSchema as AdminTaskSchema,
  TasksResponseSchema as AdminTasksResponseSchema,
  UpdateCategorySchema as UpdateAdminCategorySchema,
  UpdateDriverSchema as UpdateAdminDriverSchema,
  UpdateTaskSchema as UpdateAdminTaskSchema,
  UpdateTimeSlotsSchema,
  UpdateUserSchema as UpdateAdminUserSchema,
  UpdateVehicleSchema as UpdateAdminVehicleSchema,
  DefinitiveDeleteResponseSchema,
  UserResponseSchema as AdminUserResponseSchema,
  UserSchema as AdminUserSchema,
  UsersResponseSchema as AdminUsersResponseSchema,
  VehicleResponseSchema as AdminVehicleResponseSchema,
  VehicleSchema as AdminVehicleSchema,
  VehiclesResponseSchema as AdminVehiclesResponseSchema,
} from '../modules/admin/admin.schema.js';
import {
  AuditLogSchema,
  AuditOptionsResponseSchema,
  AuditQuerySchema,
  AuditResponseSchema,
} from '../modules/audit/audit.schema.js';
import {
  CategoriesResponseSchema,
  CategoryResponseSchema,
  CreateReportBodySchema,
  HistoryQuerySchema as ReportHistoryQuerySchema,
  PhotoResponseSchema,
  PhotoSchema,
  PhotosResponseSchema,
  ProductsResponseSchema,
  ReportDetailSchema,
  ReportHistoryResponseSchema,
  ReportItemDetailSchema,
  ReportListItemSchema,
  ReportQuerySchema,
  ReceiptLineSchema,
  ReportReceiptsQuerySchema,
  ReportReceiptsResponseSchema,
  ReportResponseSchema,
  ReportTemperatureDetailSchema,
  ReportUserSchema,
  ReportsResponseSchema,
  TaskResponseSchema,
  TurnoResponseSchema,
  UpdateReportBodySchema,
} from '../modules/reports/reports.schema.js';
import {
  SalidaReportProductSchema,
  SalidaReportOperatorSchema,
  SalidaReportDayViewSchema,
} from '../modules/reports/salida-report.service.js';
import { DashboardSummarySchema } from '../modules/dashboard/dashboard.schema.js';
import {
  StockAddEntryBodySchema,
  StockDaySchema,
  StockHistoryDaySchema,
  StockHistorySchema,
  StockProductSchema,
  StockResetBodySchema,
} from '../modules/stock/stock.schema.js';
import { LatestReleaseResponseSchema, PreparedReleaseSchema } from '../modules/app/app.schema.js';
import {
  NotificationItemSchema,
  NotificationListQuerySchema,
  NotificationListResponseSchema,
  NotificationReadAllResponseSchema,
  NotificationReadResponseSchema,
} from '../modules/notifications/notifications.schema.js';
import {
  CreateSalidaBodySchema,
  SalidaCatalogResponseSchema,
  SalidaCreateResponseSchema,
  SalidaErpResultBodySchema,
  SalidaErpResultResponseSchema,
  SalidaErpSchema,
  SalidaHistoryResponseSchema,
  SalidaListResponseSchema,
  SalidaDispatchClaimBodySchema,
  SalidaDispatchClaimSchema,
  SalidaDispatchReleaseBodySchema,
  SalidaDispatchReleaseSchema,
  SalidaPhotoResponseSchema,
  SalidaPhotosResponseSchema,
  SalidaProductSchema,
  SalidaItemSchema,
  SalidaMovementSchema,
  SalidaPhotoSchema,
  SalidaReconciliationSchema,
} from '../modules/salida/salida.schema.js';
import {
  MassaIndividualLaunchSchema,
  MassaProductTotalSchema,
  MassaHistoryDaySchema,
  MassasHistoryResponseSchema,
  MassasLaunchCreateBodySchema,
  MassasLaunchCreateResponseSchema,
  MassasLaunchDayViewSchema,
  MassasLaunchDeleteResponseSchema,
  MassasReportDayViewSchema,
  MassasLaunchUpdateBodySchema,
  MassasErrorResponseSchema,
} from '../modules/massas/massas.schema.js';
import {
  AeroDispatchClaimedSchema,
  AeroDispatchClaimSchema,
  AeroDispatchReleasedSchema,
  AeroDispatchReleaseSchema,
  AeroErrorResponseSchema,
  AeroLogBodySchema,
  AeroLogResponseSchema,
} from '../modules/integration/aero.schema.js';
import {
  AeroAdminVaultSettingsRequestSchema,
  AeroBridgeTicketRequestSchema,
  AeroBridgeTicketResponseSchema,
  AeroVaultCredentialSyncResponseSchema,
  AeroVaultSettingsDeleteRequestSchema,
  AeroVaultSettingsRequestSchema,
  AeroVaultSettingsResponseSchema,
} from '../modules/integration/aero.vault.contract.js';
import {
  AeroBridgeActionSchema,
  AeroBridgeEnvelopeSchema,
  AeroBridgeStepSchema,
  AeroBridgeTicketLastResultResponseSchema,
  AeroBridgeTicketResultBodySchema,
  AeroBridgeTicketResultResponseSchema,
} from '../modules/integration/aero.vault.schema.js';
import {
  AeroMovementSchema,
  AeroMovementsBodySchema,
  AeroMovementsFromReadAttemptBodySchema,
  AeroMovementsFromTicketBodySchema,
  AeroMovementsListResponseSchema,
  AeroMovementsReadAttemptBodySchema,
  AeroMovementsReadAttemptResponseSchema,
  AeroMovementsSavedResponseSchema,
} from '../modules/integration/aero.movements.schema.js';
import {
  AeroStockBalanceResponseSchema,
  AeroStockBalancesResponseSchema,
  AeroStockListingResponseSchema,
  AeroStockLotsResponseSchema,
  AeroStockMovementsResponseSchema,
} from '../modules/integration/aero.stock.schema.js';
import {
  AeroStockIngestResponseSchema,
  StockSnapshotIngestBodySchema,
} from '../modules/integration/aero.stock-ingest.schema.js';
import {
  HealthResponseSchema,
  PaginationSchema,
  SuccessResponseSchema,
  TextResponseSchema,
  TimeSlotsResponseSchema,
  UserOptionsResponseSchema,
} from './common.schema.js';
import { ErrorEnvelopeSchema } from './error.schema.js';

/**
 * The machine-readable contract for the API surface the mobile client consumes.
 *
 * This registry is declared by hand, so the risk is that a route exists and is never added here.
 * The generator is a build step and `scripts/verify-openapi-artifact.sh` fails when the committed
 * artifact is stale, which keeps the document truthful about what it covers. It does not keep the
 * document complete: nothing yet compares the routes actually registered against this document,
 * so a route added without a registry entry still escapes the contract silently.
 *
 * The whole surface is described. The admin and audit routes -- all of them served under
 * `/api/admin` -- were the last exclusion, and they joined the registry when a mobile client needed
 * them. Nothing is out of scope now, and `route-coverage.test.ts` asserts that emptiness on purpose
 * so a future exclusion has to be written down with its reason rather than creeping back in.
 */
const API_TITLE = 'Trindade Massas Operações API';
const API_VERSION = '0.1.0';
const JSON_MEDIA_TYPE = 'application/json';

/**
 * The component name behind each registered schema, so a response can point at the component instead
 * of repeating it. See registerComponent for why this map exists.
 */
const COMPONENT_NAME_BY_SCHEMA = new Map<z.ZodTypeAny, string>();

/**
 * Register a schema as a named component, and remember the pairing.
 *
 * The remembering is the point. `registry.register` names a schema, but the generator does not turn
 * later uses of it into references: it expands the object inline at every use, which is exactly the
 * anonymous repetition the registrations exist to prevent. The pairing below is what lets
 * jsonResponse and jsonRequest emit a real reference, and it is required rather than optional so a
 * schema that is used but never named fails loudly instead of silently producing an unnamed model in
 * every generated client.
 */
function registerComponent(registry: OpenAPIRegistry, name: string, schema: z.ZodTypeAny): void {
  registry.register(name, schema);
  COMPONENT_NAME_BY_SCHEMA.set(schema, name);
}

/**
 * A reference to a registered component.
 *
 * Cast because the library types a schema position as a Zod type while accepting a plain reference
 * object at runtime, which is the form OpenAPI uses for reuse.
 */
function componentRef(schema: z.ZodTypeAny): z.ZodTypeAny {
  const name = COMPONENT_NAME_BY_SCHEMA.get(schema);
  if (!name) {
    // Naming the shape is what makes this actionable. A schema object has no name to report, so
    // without this the message would say a schema is unregistered and leave the reader to bisect
    // every call site to find which one.
    const shape = schema instanceof z.ZodObject ? Object.keys(schema.shape).join(', ') : '(not a plain object)';
    throw new Error(
      `A schema used in the contract was never registered as a component, so it would be inlined ` +
        `anonymously and every generated client would get an unnamed type for it. Its fields are: ` +
        `[${shape}]. Register it with registerComponent(registry, <Name>, <Schema>) in buildRegistry().`,
    );
  }
  return { $ref: `#/components/schemas/${name}` } as unknown as z.ZodTypeAny;
}

function jsonResponse(description: string, schema: z.ZodTypeAny): ResponseConfig {
  return { description, content: { [JSON_MEDIA_TYPE]: { schema: componentRef(schema) } } };
}

/**
 * A JSON request body, referencing its component for the same reason a response does.
 *
 * `required: false` marks a body a client may omit entirely, which is different from a body whose
 * fields are all optional.
 */
function jsonRequest(schema: z.ZodTypeAny, options: { required?: boolean } = {}) {
  return {
    body: {
      content: { [JSON_MEDIA_TYPE]: { schema: componentRef(schema) } },
      ...(options.required === false ? { required: false } : {}),
    },
  };
}

/** The envelope shared by every failure, so a client can parse one error shape. */
function errorResponse(description: string): ResponseConfig {
  return jsonResponse(description, ErrorEnvelopeSchema);
}

/**
 * A stored photo served as raw bytes rather than JSON. The three media types are the ones the
 * upload endpoint accepts, and the content type of any given response comes from the stored MIME
 * type rather than from a header this document can pin.
 */
function binaryResponse(description: string): ResponseConfig {
  // Annotated so the literals below stay 'string' and 'binary' instead of widening, which is what
  // the schema type requires.
  const content: NonNullable<ResponseConfig['content']> = {
    'image/jpeg': { schema: { type: 'string', format: 'binary' } },
    'image/png': { schema: { type: 'string', format: 'binary' } },
    'image/webp': { schema: { type: 'string', format: 'binary' } },
  };
  return { description, content };
}

function apkBinaryResponse(description: string): ResponseConfig {
  const content: NonNullable<ResponseConfig['content']> = {
    'application/vnd.android.package-archive': { schema: { type: 'string', format: 'binary' } },
  };
  return { description, content };
}

// Path parameters. Declared as plain strings because that is what the router hands the
// handler; each handler decides for itself whether the value is usable. The pattern is not
// repeated here on purpose: the regex lives in the route, and duplicating it would create a
// second source of truth that can disagree with the code that actually rejects the request.
//
// Paths below use the OpenAPI `{param}` form. Fastify routes spell these `:param`, and the
// library does NOT translate between the two, so this is a deliberate conversion: `:id` is not
// a valid OpenAPI path template and a client generator would not recognise the parameter. The
// route-coverage test normalises `{param}` back to `:param` when comparing against the routes
// Fastify actually registered.
const BATCH_DATE_PARAMS = z.object({ date: z.string() });
const SCHEDULE_ID_PARAMS = z.object({ id: z.string() });
const REPORT_ID_PARAMS = z.object({ id: z.string() });
const SALIDA_ID_PARAMS = z.object({ id: z.string() });
const SALIDA_MOVEMENT_ID_PARAMS = z.object({ movementId: z.string() });
const SALIDA_PHOTO_ID_PARAMS = z.object({ photoId: z.string() });
const SALIDA_TOKEN_PARAMS = z.object({ token: z.string() });
const PHOTO_ID_PARAMS = z.object({ photoId: z.string() });
const PHOTO_TOKEN_PARAMS = z.object({ token: z.string() });
const ADMIN_ID_PARAMS = z.object({ id: z.string() });

/**
 * The role sentence every admin-only operation carries.
 *
 * OpenAPI has no vocabulary for roles, so a client author can only learn the guard split from the
 * text. There are exactly two roles in this API -- `Administrador` and `Trabalhador` -- and the two
 * guards in `admin.routes.ts` are what split the surface between them. `admin.contract.test.ts`
 * asserts that split against a running server, so these sentences cannot quietly stop being true.
 */
const ADMINISTRATOR_ONLY =
  'Administrador only: a Trabalhador is refused with 403, and a missing or invalid token with 401.';

/** The role sentence for the operations the `catalogGuard` admits both roles to. */
const ADMINISTRATOR_OR_WORKER =
  'Admits Administrador and Trabalhador: those are the only two roles this API defines, so the only ' +
  'refusal from the guard is a missing or invalid token, with 401.';

/**
 * The sentence every baixa operation carries.
 *
 * The surface used to be a private beta of one account; it is open to every authenticated account now, and the
 * only refusal left is a missing or invalid token. An account still holding a temporary password is
 * refused everywhere except the password-change surface (`auth.password_change_required`).
 */
const SALIDA_AUTH_ONLY =
  'Requires an authenticated account: a missing or invalid token answers 401. Every role of this API ' +
  '(Administrador and Trabalhador) is admitted, unless it must change a temporary password first.';

/** The public photo is a different contract: the token is its credential, so there is no session to ask for. */

/** Fase 3: cabecera obligatoria de las creaciones críticas. */
const IDEMPOTENCY_HEADERS = z.object({
  'idempotency-key': z.string().uuid().openapi({
    description:
      'UUID de la intención. Obligatorio: sin clave 400 `idempotency.key_required`, no-UUID 400 ' +
      '`idempotency.key_invalid`. Reutilizar la misma clave solo al reintentar la misma intención: ' +
      'misma clave+payload devuelve la respuesta guardada sin duplicar; misma clave con otro payload ' +
      'responde 409 `idempotency.conflict`. Retención de 7 días.',
  }),
});

/** Fase 3: override auditado de Administrador sobre un registro bloqueado por el ERP. */
const ADMIN_OVERRIDE_HEADERS = z.object({
  'x-admin-override': z.enum(['true']).optional().openapi({
    description:
      'Solo Administrador, junto con `x-override-reason`. Sin ambas, un registro con claim activo, ' +
      'enviado/parcial o conciliado responde 409 `erp.locked` (details.reasons). Pedirlo sin ser ' +
      'Administrador responde 403 `erp.override_forbidden`; incompleto, 400 `erp.override_reason_required`. ' +
      'El override solo sortea el claim activo y el resultado incierto sin verificar: con el asiento ya ' +
      'presente en el ERP (conciliado, unidad confirmada, asiento importado de Masas o veredicto ' +
      'sent/partial de Salida) el bloqueo es absoluto: responde 409 `erp.locked` con ' +
      '`details.absolute: true` también con las cabeceras.',
  }),
  'x-override-reason': z.string().min(3).max(500).optional().openapi({
    description: 'Motivo del override; queda auditado con usuario y entidad.',
  }),
});

function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();

  // Registered as named components so a generated client gets named models instead of
  // anonymous inline objects repeated at every reference.
  registerComponent(registry, 'ErrorEnvelope', ErrorEnvelopeSchema);
  registerComponent(registry, 'MassasErrorResponse', MassasErrorResponseSchema);
  registerComponent(registry, 'AuthUser', AuthUserSchema);
  registerComponent(registry, 'AuthProfile', AuthProfileSchema);
  registerComponent(registry, 'LoginResponse', LoginResponseSchema);
  registerComponent(registry, 'RefreshResponse', RefreshResponseSchema);
  registerComponent(registry, 'ProfileResponse', ProfileResponseSchema);
  registerComponent(registry, 'SuccessResponse', SuccessResponseSchema);
  registerComponent(registry, 'SetupStatusResponse', SetupStatusResponseSchema);
  registerComponent(registry, 'RegisterResponse', RegisterResponseSchema);
  registerComponent(registry, 'ReauthResponse', ReauthResponseSchema);
  registerComponent(registry, 'TextResponse', TextResponseSchema);
  registerComponent(registry, 'Pagination', PaginationSchema);
  registerComponent(registry, 'Schedule', ScheduleSchema);
  registerComponent(registry, 'LoadingBatchHistoryItem', LoadingBatchHistoryItemSchema);
  registerComponent(registry, 'Driver', DriverSchema);
  registerComponent(registry, 'Vehicle', VehicleSchema);
  registerComponent(registry, 'ReportCategory', CategoryResponseSchema);
  registerComponent(registry, 'ProductsResponse', ProductsResponseSchema);
  registerComponent(registry, 'ReportTask', TaskResponseSchema);
  registerComponent(registry, 'ReportListItem', ReportListItemSchema);
  registerComponent(registry, 'ReportDetail', ReportDetailSchema);
  registerComponent(registry, 'ReportItemDetail', ReportItemDetailSchema);
  registerComponent(registry, 'ReportTemperatureDetail', ReportTemperatureDetailSchema);
  registerComponent(registry, 'ReportUser', ReportUserSchema);
  registerComponent(registry, 'ReceiptLine', ReceiptLineSchema);
  registerComponent(registry, 'ReportReceipts', ReportReceiptsResponseSchema);
  registerComponent(registry, 'ReportPhoto', PhotoSchema);
  registerComponent(registry, 'DashboardSummary', DashboardSummarySchema);
registerComponent(registry, 'StockProduct', StockProductSchema);
registerComponent(registry, 'StockDay', StockDaySchema);
registerComponent(registry, 'StockHistoryDay', StockHistoryDaySchema);
registerComponent(registry, 'StockHistory', StockHistorySchema);
  registerComponent(registry, 'HealthResponse', HealthResponseSchema);
  registerComponent(registry, 'UserOptionsResponse', UserOptionsResponseSchema);
  registerComponent(registry, 'LatestReleaseResponse', LatestReleaseResponseSchema);
  registerComponent(registry, 'NotificationItem', NotificationItemSchema);
  registerComponent(registry, 'NotificationListResponse', NotificationListResponseSchema);
  registerComponent(registry, 'NotificationReadResponse', NotificationReadResponseSchema);
  registerComponent(registry, 'NotificationReadAllResponse', NotificationReadAllResponseSchema);
  registerComponent(registry, 'PreparedRelease', PreparedReleaseSchema);
  registerComponent(registry, 'MassaProductTotal', MassaProductTotalSchema);
  registerComponent(registry, 'MassaIndividualLaunch', MassaIndividualLaunchSchema);
  registerComponent(registry, 'MassasLaunchDayView', MassasLaunchDayViewSchema);
  registerComponent(registry, 'MassasLaunchCreateRequest', MassasLaunchCreateBodySchema);
  registerComponent(registry, 'MassasLaunchCreateResponse', MassasLaunchCreateResponseSchema);
  registerComponent(registry, 'MassasLaunchUpdateRequest', MassasLaunchUpdateBodySchema);
  registerComponent(registry, 'MassasLaunchDeleteResponse', MassasLaunchDeleteResponseSchema);
  registerComponent(registry, 'MassaHistoryDay', MassaHistoryDaySchema);
  registerComponent(registry, 'MassasHistoryResponse', MassasHistoryResponseSchema);
  registerComponent(registry, 'MassasReportDayView', MassasReportDayViewSchema);
  registerComponent(registry, 'AeroLogRequest', AeroLogBodySchema);
  registerComponent(registry, 'AeroLogResponse', AeroLogResponseSchema);
  registerComponent(registry, 'AeroDispatchClaim', AeroDispatchClaimSchema);
  registerComponent(registry, 'AeroDispatchClaimed', AeroDispatchClaimedSchema);
  registerComponent(registry, 'AeroDispatchRelease', AeroDispatchReleaseSchema);
  registerComponent(registry, 'AeroDispatchReleased', AeroDispatchReleasedSchema);
  registerComponent(registry, 'AeroVaultSettings', AeroVaultSettingsResponseSchema);
  registerComponent(registry, 'AeroVaultSettingsRequest', AeroVaultSettingsRequestSchema);
  registerComponent(registry, 'AeroVaultSettingsDeleteRequest', AeroVaultSettingsDeleteRequestSchema);
  registerComponent(registry, 'AeroAdminVaultSettingsRequest', AeroAdminVaultSettingsRequestSchema);
  registerComponent(registry, 'AeroVaultCredentialSync', AeroVaultCredentialSyncResponseSchema);
  registerComponent(registry, 'AeroBridgeTicketRequest', AeroBridgeTicketRequestSchema);
  registerComponent(registry, 'AeroBridgeTicketResponse', AeroBridgeTicketResponseSchema);
  registerComponent(registry, 'AeroBridgeStep', AeroBridgeStepSchema);
  registerComponent(registry, 'AeroBridgeEnvelope', AeroBridgeEnvelopeSchema);
  registerComponent(registry, 'AeroBridgeTicketResultBody', AeroBridgeTicketResultBodySchema);
  registerComponent(registry, 'AeroBridgeTicketResultResponse', AeroBridgeTicketResultResponseSchema);
  registerComponent(registry, 'AeroBridgeTicketLastResultResponse', AeroBridgeTicketLastResultResponseSchema);
  registerComponent(registry, 'AeroMovement', AeroMovementSchema);
  registerComponent(registry, 'AeroMovementsBody', AeroMovementsBodySchema);
  registerComponent(registry, 'AeroMovementsListResponse', AeroMovementsListResponseSchema);
  registerComponent(registry, 'AeroStockBalancesResponse', AeroStockBalancesResponseSchema);
  registerComponent(registry, 'AeroStockBalanceResponse', AeroStockBalanceResponseSchema);
  registerComponent(registry, 'AeroStockListingResponse', AeroStockListingResponseSchema);
  registerComponent(registry, 'AeroStockLotsResponse', AeroStockLotsResponseSchema);
  registerComponent(registry, 'AeroStockMovementsResponse', AeroStockMovementsResponseSchema);
  registerComponent(registry, 'AeroStockSnapshotIngestRequest', StockSnapshotIngestBodySchema);
  registerComponent(registry, 'AeroStockIngestResponse', AeroStockIngestResponseSchema);
  registerComponent(registry, 'AeroMovementsSavedResponse', AeroMovementsSavedResponseSchema);
  registerComponent(registry, 'AeroMovementsReadAttemptRequest', AeroMovementsReadAttemptBodySchema);
  registerComponent(registry, 'AeroMovementsReadAttemptResponse', AeroMovementsReadAttemptResponseSchema);
  registerComponent(registry, 'AeroMovementsFromTicketRequest', AeroMovementsFromTicketBodySchema);
  registerComponent(registry, 'AeroMovementsFromReadAttemptRequest', AeroMovementsFromReadAttemptBodySchema);
  registerComponent(registry, 'AeroLogError', AeroErrorResponseSchema);

  // Response envelopes. These existed as schemas and were used in the paths below, but were never
  // registered, so every one of them was expanded inline and a generated client got an unnamed
  // duplicate instead of the model it should have. Registering them changes no shape: each is used
  // here unchanged, and the artifact comparison proves the expansion was identical.
  registerComponent(registry, 'SchedulesResponse', SchedulesResponseSchema);
  registerComponent(registry, 'ScheduleResponse', ScheduleResponseSchema);
  registerComponent(registry, 'ScheduleHistoryResponse', ScheduleHistoryResponseSchema);
  registerComponent(registry, 'DriversResponse', DriversResponseSchema);
  registerComponent(registry, 'DriverResponse', DriverResponseSchema);
  registerComponent(registry, 'VehiclesResponse', VehiclesResponseSchema);
  registerComponent(registry, 'TimeSlotsResponse', TimeSlotsResponseSchema);
  registerComponent(registry, 'TurnoResponse', TurnoResponseSchema);
  registerComponent(registry, 'ReportsResponse', ReportsResponseSchema);
  registerComponent(registry, 'ReportResponse', ReportResponseSchema);
  registerComponent(registry, 'ReportHistoryResponse', ReportHistoryResponseSchema);
  registerComponent(registry, 'CategoriesResponse', CategoriesResponseSchema);
  registerComponent(registry, 'PhotosResponse', PhotosResponseSchema);
  registerComponent(registry, 'PhotoResponse', PhotoResponseSchema);

  // Request bodies. Named so a client gets a named input type rather than one invented from the
  // operation id, which is what produced names like ApiAuthLoginPostRequest.
  registerComponent(registry, 'LoginRequest', loginSchema);
  registerComponent(registry, 'ReauthRequest', reauthSchema);
  registerComponent(registry, 'RefreshRequest', refreshSessionSchema);
  registerComponent(registry, 'LogoutRequest', logoutSchema);
  registerComponent(registry, 'ChangePasswordRequest', changePasswordSchema);
  registerComponent(registry, 'UpdateProfileRequest', updateProfileSchema);
  registerComponent(registry, 'RegisterRequest', registerSchema);
  registerComponent(registry, 'CreateScheduleRequest', CreateScheduleSchema);
  registerComponent(registry, 'UpdateScheduleRequest', UpdateScheduleSchema);
  registerComponent(registry, 'CreateDriverRequest', CreateDriverSchema);
  registerComponent(registry, 'CreateReportRequest', CreateReportBodySchema);
  registerComponent(registry, 'UpdateReportRequest', UpdateReportBodySchema);

  // The admin surface. Every name is prefixed `Admin` because the document already declares
  // narrower `Driver`, `Vehicle`, `DriversResponse`, `VehiclesResponse`, `CategoriesResponse`, and
  // `CreateDriverRequest` components from the loading and reports surfaces, and the admin endpoints
  // serve wider projections than those: a loading driver has no `is_active`, no
  // `created_by_user_id` and no `created_at`, and a loading vehicle has no `is_active` and no
  // `created_at`. Reusing the existing names would publish a shape the admin endpoints do not
  // serve, and the prefix makes the distinction visible in every generated client.
  //
  // `AdminTask` and `AdminTaskListItem` are two components because the admin task list joins the
  // category and carries its `category_name`, while the create and update responses select only the
  // task's own row; one schema with an optional field would describe neither.
  //
  // `TimeSlotsResponse` is deliberately NOT re-registered here. The admin time-slot route serves
  // the same setting under the same envelope as the loading route, so both reference the single
  // component registered above.
  registerComponent(registry, 'AdminCategory', AdminCategorySchema);
  registerComponent(registry, 'AdminCategoryResponse', AdminCategoryResponseSchema);
  registerComponent(registry, 'AdminCategoriesResponse', AdminCategoriesResponseSchema);
  registerComponent(registry, 'CreateAdminCategoryRequest', CreateAdminCategorySchema);
  registerComponent(registry, 'UpdateAdminCategoryRequest', UpdateAdminCategorySchema);
  registerComponent(registry, 'AdminTask', AdminTaskSchema);
  registerComponent(registry, 'AdminTaskListItem', AdminTaskListItemSchema);
  registerComponent(registry, 'AdminTaskResponse', AdminTaskResponseSchema);
  registerComponent(registry, 'AdminTasksResponse', AdminTasksResponseSchema);
  registerComponent(registry, 'CreateAdminTaskRequest', CreateAdminTaskSchema);
  registerComponent(registry, 'UpdateAdminTaskRequest', UpdateAdminTaskSchema);
  registerComponent(registry, 'AdminDriver', AdminDriverSchema);
  registerComponent(registry, 'AdminDriverResponse', AdminDriverResponseSchema);
  registerComponent(registry, 'AdminDriversResponse', AdminDriversResponseSchema);
  registerComponent(registry, 'CreateAdminDriverRequest', CreateAdminDriverSchema);
  registerComponent(registry, 'UpdateAdminDriverRequest', UpdateAdminDriverSchema);
  registerComponent(registry, 'AdminVehicle', AdminVehicleSchema);
  registerComponent(registry, 'AdminVehicleResponse', AdminVehicleResponseSchema);
  registerComponent(registry, 'AdminVehiclesResponse', AdminVehiclesResponseSchema);
  registerComponent(registry, 'CreateAdminVehicleRequest', CreateAdminVehicleSchema);
  registerComponent(registry, 'UpdateAdminVehicleRequest', UpdateAdminVehicleSchema);
  registerComponent(registry, 'AdminUser', AdminUserSchema);
  registerComponent(registry, 'AdminUserResponse', AdminUserResponseSchema);
  registerComponent(registry, 'AdminUsersResponse', AdminUsersResponseSchema);
  registerComponent(registry, 'DefinitiveDeleteResponse', DefinitiveDeleteResponseSchema);
  registerComponent(registry, 'CreateAdminUserRequest', CreateAdminUserSchema);
  registerComponent(registry, 'UpdateAdminUserRequest', UpdateAdminUserSchema);
  registerComponent(registry, 'UpdateTimeSlotsRequest', UpdateTimeSlotsSchema);
  registerComponent(registry, 'AuditLog', AuditLogSchema);
  registerComponent(registry, 'AuditResponse', AuditResponseSchema);
  registerComponent(registry, 'AuditOptionsResponse', AuditOptionsResponseSchema);

  // The baixa module. Registered in dependency order so the nested shapes exist before the movements that
  // contain them: an unnamed child would be inlined at every use and the generated client would get an
  // anonymous duplicate instead of the model it should have.
  registerComponent(registry, 'SalidaProduct', SalidaProductSchema);
  registerComponent(registry, 'SalidaCatalogResponse', SalidaCatalogResponseSchema);
  registerComponent(registry, 'SalidaItem', SalidaItemSchema);
  registerComponent(registry, 'SalidaPhoto', SalidaPhotoSchema);
  registerComponent(registry, 'SalidaReconciliation', SalidaReconciliationSchema);
  registerComponent(registry, 'SalidaErp', SalidaErpSchema);
  registerComponent(registry, 'SalidaMovement', SalidaMovementSchema);
  registerComponent(registry, 'SalidaCreateRequest', CreateSalidaBodySchema);
  registerComponent(registry, 'SalidaCreateResponse', SalidaCreateResponseSchema);
  registerComponent(registry, 'SalidaErpResultRequest', SalidaErpResultBodySchema);
  registerComponent(registry, 'SalidaErpResultResponse', SalidaErpResultResponseSchema);
  registerComponent(registry, 'SalidaListResponse', SalidaListResponseSchema);
  registerComponent(registry, 'SalidaDispatchClaimRequest', SalidaDispatchClaimBodySchema);
  registerComponent(registry, 'SalidaDispatchClaim', SalidaDispatchClaimSchema);
  registerComponent(registry, 'SalidaDispatchReleaseRequest', SalidaDispatchReleaseBodySchema);
  registerComponent(registry, 'SalidaDispatchRelease', SalidaDispatchReleaseSchema);
  registerComponent(registry, 'SalidaHistoryResponse', SalidaHistoryResponseSchema);
  registerComponent(registry, 'SalidaPhotoResponse', SalidaPhotoResponseSchema);
  registerComponent(registry, 'SalidaPhotosResponse', SalidaPhotosResponseSchema);
  registerComponent(registry, 'SalidaReportProduct', SalidaReportProductSchema);
  registerComponent(registry, 'SalidaReportOperator', SalidaReportOperatorSchema);
  registerComponent(registry, 'SalidaReportDayView', SalidaReportDayViewSchema);

  // The failure envelopes every path reuses. Declared here rather than at module scope because
  // errorResponse resolves the schema to a component reference, and the map it consults is only
  // populated by the registrations above. At module scope these three were evaluated before any
  // registration had run, so they threw -- which is how the ordering requirement was discovered,
  // and why the failure named the envelope's fields instead of a name it did not have yet.
  const UNAUTHORIZED = errorResponse('Missing, invalid, or expired credentials');
  const INVALID_INPUT = errorResponse('The request body failed validation');
  const USER_NOT_FOUND = errorResponse('The authenticated user no longer exists');

  /** Error response carrying a stable semantic code alongside the English error message. */
  function massasErrorResponse(description: string): ResponseConfig {
    return jsonResponse(description, MassasErrorResponseSchema);
  }

  registry.registerPath({
    method: 'post',
    path: '/api/auth/login',
    summary: 'Exchange credentials for an access token and a refresh session',
    tags: ['auth'],
    request: { ...jsonRequest(loginSchema) },
    responses: {
      200: jsonResponse(
        'Authenticated. The access token is returned in the body. The refresh token is the session: it is set as '
          + 'the HttpOnly `trindade_refresh` cookie (Path=/api/auth, SameSite=Strict, Secure over HTTPS) when the '
          + 'caller sends `X-Trindade-Client: web` or already presents the cookie, and returned in the body only '
          + 'for native clients presenting no cookie. `user.must_change_password` tells the client to force a '
          + 'password change before anything else.',
        LoginResponseSchema,
      ),
      400: INVALID_INPUT,
      401: errorResponse('The credentials are wrong, or the account is inactive'),
      429: errorResponse('Too many login attempts or concurrent password checks; Retry-After gives seconds to wait'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/refresh',
    summary: 'Rotate a refresh session into a new access token',
    description:
      'Unauthenticated by design: a client refreshes precisely because its access token has expired. ' +
      'The refresh token is read from the `trindade_refresh` cookie (web) or from the body (native clients). ' +
      'A cookie-authenticated request is refused with 403 when the browser says it came from another site ' +
      '(`Origin` or `Sec-Fetch-Site`), with `SameSite=Strict` as the second line of defence. ' +
      'Every failure answers identically so a caller cannot probe whether a token existed, had expired, ' +
      'or had been revoked. Presenting a token that was already rotated away is treated as a leak and ' +
      'revokes the whole session family.',
    tags: ['auth'],
    request: { ...jsonRequest(refreshSessionSchema) },
    responses: {
      200: jsonResponse(
        'The new access token and `must_change_password`. The presented refresh token is no longer valid: a '
          + 'request that presented the cookie (or declares itself web) receives the rotated one only as an '
          + 'updated cookie and never in the body; native body-only clients receive it in the body.',
        RefreshResponseSchema,
      ),
      400: INVALID_INPUT,
      401: errorResponse('No session was presented, or the refresh token is unknown, expired, revoked, or its family was revoked'),
      403: errorResponse('A cookie-authenticated request came from another origin (`auth.cross_site_request`)'),
      429: errorResponse('Too many refresh attempts; Retry-After gives seconds to wait'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/logout',
    summary: 'End the session this client is holding',
    description:
      'Ends only the session the caller is holding -- the one named by the `trindade_refresh` cookie for the ' +
      'browser, or by the body for native clients -- so logging out on one device leaves other devices signed ' +
      'in. The body is optional: the web client sends none, and the cookie is cleared either way.',
    tags: ['auth'],
    request: { ...jsonRequest(logoutSchema, { required: false }) },
    responses: {
      200: jsonResponse('The session was ended and the cookie cleared. Idempotent: an unknown or already-ended token still succeeds.', SuccessResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      403: errorResponse('A cookie-authenticated request came from another origin (`auth.cross_site_request`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/auth/me',
    summary: 'Read the authenticated user',
    tags: ['auth'],
    responses: {
      200: jsonResponse('The authenticated user', ProfileResponseSchema),
      401: UNAUTHORIZED,
      404: USER_NOT_FOUND,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/auth/profile',
    summary: 'Read the authenticated user profile',
    tags: ['auth'],
    responses: {
      200: jsonResponse('The authenticated user profile', ProfileResponseSchema),
      401: UNAUTHORIZED,
      404: USER_NOT_FOUND,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/auth/profile',
    summary: 'Update the authenticated user profile',
    tags: ['auth'],
    request: { ...jsonRequest(updateProfileSchema) },
    responses: {
      200: jsonResponse('The updated profile', ProfileResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      404: USER_NOT_FOUND,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/change-password',
    summary: 'Change the authenticated user password',
    description: 'Ends every session of that user, so other devices must authenticate again. The new password must differ from the current one; a successful change clears `must_change_password`.',
    tags: ['auth'],
    request: { ...jsonRequest(changePasswordSchema) },
    responses: {
      200: jsonResponse('The password was changed and all sessions were ended', SuccessResponseSchema),
      400: errorResponse('The body failed validation, or the current password is wrong'),
      401: UNAUTHORIZED,
      404: USER_NOT_FOUND,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/reauth',
    summary: 'Confirm the current account password (any role)',
    description:
      'Android lo llama antes de cambiar su propia credencial ERP local. Cada trabajador tiene su usuario/senha Aero32: exige sesión y ' +
      '`password` = contraseña de cuenta actual. No emite tokens nuevos ni extiende la sesión: solo confirma ' +
      'en el momento. El cofre web no usa este endpoint: manda `current_password` en el propio cambio.',
    tags: ['auth'],
    request: { ...jsonRequest(reauthSchema) },
    responses: {
      200: jsonResponse('Confirmed: { ok: true, role }', ReauthResponseSchema),
      400: errorResponse('The body failed validation (`auth.reauth_failed`)'),
      401: errorResponse('Missing/invalid token, or wrong current password (`auth.reauth_failed`)'),
      403: errorResponse('Password change required'),
      429: errorResponse('Too many failed confirmations; Retry-After gives seconds to wait'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/auth/setup/status',
    summary: 'Report whether the one-time administrator setup still has to run',
    tags: ['auth'],
    responses: {
      200: jsonResponse('Setup is required only while no user exists at all', SetupStatusResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/setup',
    summary: 'Legacy administrator setup endpoint (retired)',
    description: 'Always refused. Provision the first administrator using the operator CLI, never over public HTTP.',
    tags: ['auth'],
    responses: {
      410: errorResponse('Public administrator provisioning is permanently unavailable'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/auth/register',
    summary: 'Submit a worker self-registration request pending administrator approval',
    description:
      'Unauthenticated: allows workers to request an account. Returns a neutral confirmation message whether ' +
      'the account was newly registered or the username was already taken. The created account is inactive ' +
      'until approved by an administrator.',
    tags: ['auth'],
    request: { ...jsonRequest(registerSchema) },
    responses: {
      200: jsonResponse('Registration request received. Returns a neutral confirmation message.', RegisterResponseSchema),
      400: INVALID_INPUT,
      409: errorResponse('Initial administrator setup is required before users can register'),
      429: errorResponse('Too many registration attempts or concurrent requests'),
      500: errorResponse('An internal error occurred while processing the registration request'),
    },
  });

  // ---- loading: schedules ----

  registry.registerPath({
    method: 'get',
    path: '/api/loading/schedules/history',
    summary: 'List loading batches newest first, one item per creation date',
    tags: ['loading'],
    request: { query: HistoryQuerySchema },
    responses: {
      200: jsonResponse('One item per batch date, with server-computed lifecycle flags', ScheduleHistoryResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/loading/schedules',
    summary: "List one date's schedules",
    description:
      'Without `includeInactive` this is the operational grid: only active rows. With ' +
      '`includeInactive=1` it is the day as the history holds it, deactivated rows included. ' +
      '`dayActive` is false when the day holds no active row, which is how a client tells an empty ' +
      'day from one the plant closed.',
    tags: ['loading'],
    request: { query: ScheduleQuerySchema },
    responses: {
      200: jsonResponse('The schedules for that date, ordered by time slot, plus whether the day is active', SchedulesResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/loading/schedules',
    summary: 'Assign a driver to a time slot',
    description:
      'The fletero limit is deliberately NOT enforced: exceeding three fleteros in a rolling hour is ' +
      'informational, and the server accepts the assignment. The only uniqueness rules the server ' +
      'enforces are that one driver and one vehicle cannot appear twice on the same date.',
    tags: ['loading'],
    request: { headers: IDEMPOTENCY_HEADERS, ...jsonRequest(CreateScheduleSchema) },
    responses: {
      201: jsonResponse('The created schedule, projected like a listed one (or the stored replay of the same Idempotency-Key)', ScheduleResponseSchema),
      400: errorResponse('The body failed validation, the driver or vehicle is missing or inactive, or the Idempotency-Key is missing/invalid (`idempotency.key_required` / `idempotency.key_invalid`)'),
      401: UNAUTHORIZED,
      403: errorResponse('The date is read-only for this user'),
      404: errorResponse('The referenced driver or vehicle does not exist'),
      409: errorResponse(
        'The day is closed (`LOADING_HISTORY_FROZEN`), the day was deactivated ' +
        '(`LOADING_BATCH_DEACTIVATED`), or that driver or vehicle is already assigned on this date ' +
        '(`DRIVER_ALREADY_SCHEDULED` / `VEHICLE_ALREADY_SCHEDULED`, with `field` and the ' +
        '`existing.time_slot` that already holds it), or the Idempotency-Key was already used with ' +
        'another payload (`idempotency.conflict`)'
      ),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/loading/schedules/{id}',
    summary: 'Move or reassign a schedule entry',
    tags: ['loading'],
    request: {
      params: SCHEDULE_ID_PARAMS,
      ...jsonRequest(UpdateScheduleSchema),
    },
    responses: {
      200: jsonResponse('The updated schedule, projected like a listed one', ScheduleResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('Only the creator may edit, and only during the first hour'),
      404: errorResponse('No such schedule entry'),
      409: errorResponse(
        'The entry is dated a closed day (`LOADING_HISTORY_FROZEN`), or that driver or vehicle is ' +
        'already assigned on the target date'
      ),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/loading/schedules/{id}',
    summary: 'Delete one schedule entry',
    description: 'An Administrador may delete any entry; a Trabalhador only their own.',
    tags: ['loading'],
    request: { params: SCHEDULE_ID_PARAMS },
    responses: {
      204: { description: 'The entry was deleted' },
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador may only delete their own entry'),
      404: errorResponse('No such schedule entry'),
      409: errorResponse('The entry is dated a closed day (`LOADING_HISTORY_FROZEN`); deactivate it instead'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/loading/schedules/{id}/deactivate',
    summary: 'Deactivate one schedule entry',
    tags: ['loading'],
    request: { params: SCHEDULE_ID_PARAMS },
    responses: {
      200: jsonResponse('The entry was deactivated', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such schedule entry'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/loading/schedules/batch/{date}/deactivate',
    summary: 'Deactivate every active entry of one date',
    tags: ['loading'],
    request: { params: BATCH_DATE_PARAMS },
    responses: {
      200: jsonResponse('The batch was deactivated transactionally', SuccessResponseSchema),
      400: errorResponse('The date is not in YYYY-MM-DD form'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No active batch on that date'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/loading/schedules/batch/{date}/activate',
    summary: 'Reactivate every entry of one date',
    description:
      'Deactivation is the reversible half of the loading lifecycle: this works on a closed day too, ' +
      'because it changes the state of the batch without editing its content. Reactivating a day that ' +
      'is already active is a success, not a conflict.',
    tags: ['loading'],
    request: { params: BATCH_DATE_PARAMS },
    responses: {
      200: jsonResponse('The batch was reactivated transactionally', SuccessResponseSchema),
      400: errorResponse('The date is not in YYYY-MM-DD form'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No batch on that date'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/loading/schedules/{id}/activate',
    summary: 'Reactivate one schedule entry',
    description:
      'One row at a time, for a detail view. The history reactivates whole days: an operator closes ' +
      'a day, not a row.',
    tags: ['loading'],
    request: { params: SCHEDULE_ID_PARAMS },
    responses: {
      200: jsonResponse('The entry was reactivated', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such schedule entry'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/loading/schedules/batch/{date}',
    summary: 'Delete every entry of one date',
    description: 'Only a draft can be erased: a closed day is deactivated, never deleted.',
    tags: ['loading'],
    request: { params: BATCH_DATE_PARAMS },
    responses: {
      204: { description: 'The batch was deleted transactionally' },
      400: errorResponse('The date is not in YYYY-MM-DD form'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No batch on that date'),
      409: errorResponse('The date is a closed day (`LOADING_HISTORY_FROZEN`)'),
    },
  });

  // ---- loading: export and reference data ----

  registry.registerPath({
    method: 'get',
    path: '/api/loading/export',
    summary: 'Render the WhatsApp text for one batch',
    description:
      'The verbatim, ready-to-send message for the batch prepared on `date`: its entries in ascending ' +
      'time-slot order, and the loading day it announces on its first line. A schedule is stored under the ' +
      'day it is prepared and loaded on the following loading day -- the Friday batch is loaded on Monday -- ' +
      'so a client that knows the day being loaded must ask for that day\'s batch date, which the dashboard ' +
      'summary carries as `activeScheduleBatchDate`. A client must fetch this text rather than reimplement ' +
      'the format.',
    tags: ['loading'],
    request: { query: ExportQuerySchema },
    responses: {
      200: jsonResponse('The ready-to-send text', TextResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/loading/drivers',
    summary: 'List active drivers of both types',
    tags: ['loading'],
    responses: {
      200: jsonResponse('Active drivers, ordered by name', DriversResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/loading/drivers',
    summary: 'Quick-add an external driver',
    description: 'Always creates a `fletero`; company drivers are managed from the admin surface.',
    tags: ['loading'],
    request: { ...jsonRequest(CreateDriverSchema) },
    responses: {
      201: jsonResponse('The created driver', DriverResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/loading/vehicles',
    summary: 'List active company vehicles',
    tags: ['loading'],
    responses: {
      200: jsonResponse('Active vehicles, ordered by description', VehiclesResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/loading/time-slots',
    summary: 'List the configured loading time slots',
    description: 'Read from the settings table, falling back to the built-in daily slots.',
    tags: ['loading'],
    responses: {
      200: jsonResponse('The configured slots in ascending order', TimeSlotsResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  // ---- reports: catalogs, reports, photos ----

  registry.registerPath({
    method: 'get',
    path: '/api/reports/products',
    summary: 'List the products each product-check element type offers',
    description:
      'The offer, not a constraint. A report stores any product name -- the server echoes what it is ' +
      'given -- so this is the list a client puts in front of an operator, served here so a second ' +
      'client does not have to duplicate the constants the SPA keeps.',
    tags: ['reports'],
    responses: {
      200: jsonResponse('The two lists, one per product-check element type', ProductsResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/categories',
    summary: 'List the active report categories with their tasks',
    tags: ['reports'],
    responses: {
      200: jsonResponse('Active categories, each carrying its active tasks', CategoriesResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/receipts',
    summary: 'List the incoming supplies the ERP recorded for one day',
    description:
      'Derived from the mirrored Aero32 seats, not stored per report: an entry that is not a massa the ' +
      'plant produces. `syncedAt` separates a consulted day that received nothing from a day nobody asked ' +
      'about, and `migrated` is false only when the mirror table is missing.',
    tags: ['reports'],
    request: { query: ReportReceiptsQuerySchema },
    responses: {
      200: jsonResponse('The day, its snapshot time and its incoming lines', ReportReceiptsResponseSchema),
      400: errorResponse('The date did not match YYYY-MM-DD'),
      401: UNAUTHORIZED,
      503: errorResponse('The ERP mirror table is missing'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/day/salidas',
    summary: 'A day of salidas grouped by operator',
    description: 'Answers all salidas of that day grouped by operator, with individual and collective totals.',
    tags: ['reports'],
    request: { query: ReportReceiptsQuerySchema },
    responses: {
      200: jsonResponse('The day of salidas grouped by operator', SalidaReportDayViewSchema),
      400: errorResponse('The date did not match YYYY-MM-DD'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports',
    summary: 'List reports within a period',
    tags: ['reports'],
    request: { query: ReportQuerySchema },
    responses: {
      200: jsonResponse(
        'Reports in the period, newest first. This endpoint passes no actor, so its items carry no lifecycle flags.',
        ReportsResponseSchema,
      ),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/reports',
    summary: 'Create a report',
    description:
      'Creación crítica Fase 3: `Idempotency-Key` (UUID) obligatoria. El reintento con la misma clave y ' +
      'payload devuelve el reporte guardado; la misma clave con otro payload responde 409 `idempotency.conflict`.',
    tags: ['reports'],
    request: { headers: IDEMPOTENCY_HEADERS, ...jsonRequest(CreateReportBodySchema) },
    responses: {
      201: jsonResponse('The created report (or the stored replay of the same Idempotency-Key)', ReportResponseSchema),
      400: errorResponse('The body failed validation, a report already exists for that shift and date, or the Idempotency-Key is missing/invalid'),
      401: UNAUTHORIZED,
      409: errorResponse('The Idempotency-Key was already used with another payload (`idempotency.conflict`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/history',
    summary: 'List report history with pagination and filters',
    tags: ['reports'],
    request: { query: ReportHistoryQuerySchema },
    responses: {
      200: jsonResponse('History items, each with its server-computed lifecycle flags', ReportHistoryResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/turno',
    summary: 'Report the shift the server detects from its own clock',
    description:
      'Detected in São Paulo time: 18:30 onwards is the tarde shift, and 06:00 onwards the noite shift. A ' +
      'client must ask rather than compute this, so a device with a wrong clock still agrees with the server.',
    tags: ['reports'],
    responses: {
      200: jsonResponse('The detected shift', TurnoResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/{id}',
    summary: 'Read one report with its items and temperature readings',
    tags: ['reports'],
    request: { params: REPORT_ID_PARAMS },
    responses: {
      200: jsonResponse('The report, with lifecycle flags when the caller is allowed to change it', ReportResponseSchema),
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/reports/{id}',
    summary: 'Replace the contents of a report',
    tags: ['reports'],
    request: {
      params: REPORT_ID_PARAMS,
      ...jsonRequest(UpdateReportBodySchema),
    },
    responses: {
      200: jsonResponse('The updated report', ReportResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('The report is outside its edit window, or belongs to another user'),
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/reports/{id}',
    summary: 'Delete a report',
    description: 'Administrador only.',
    tags: ['reports'],
    request: { params: REPORT_ID_PARAMS },
    responses: {
      204: { description: 'The report was deleted' },
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/reports/{id}/deactivate',
    summary: 'Deactivate a report',
    description: 'Administrador only.',
    tags: ['reports'],
    request: { params: REPORT_ID_PARAMS },
    responses: {
      200: jsonResponse('The report was deactivated', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/reports/{id}/activate',
    summary: 'Reactivate a report',
    description: 'Administrador only. Reactivating an active report is a success, not a conflict.',
    tags: ['reports'],
    request: { params: REPORT_ID_PARAMS },
    responses: {
      200: jsonResponse('The report was reactivated', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/{id}/export',
    summary: 'Render the WhatsApp text for one report',
    description:
      'The verbatim, ready-to-send message for one report: the shift header, the date and the person ' +
      'responsible, one section per answered category with its checks, its selected products and its ' +
      'temperature readings, the notes with the cold-chamber warnings, and the photo links as absolute ' +
      'URLs when the server was configured with a public base URL. Formatted on the server in Brazilian ' +
      'Portuguese; a client must fetch this text rather than reimplement the format.',
    tags: ['reports'],
    request: {
      params: REPORT_ID_PARAMS,
      query: z.object({
        captions: z.string().optional().openapi({
          description: 'Send 1 to omit photo links when the text will be used as the caption of an attached photo.',
          example: '1',
        }),
      }),
    },
    responses: {
      200: jsonResponse('The ready-to-send text', TextResponseSchema),
      400: errorResponse('The report does not carry every temperature reading its catalog requires'),
      401: UNAUTHORIZED,
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/{id}/photos',
    summary: 'List the photos attached to a report',
    tags: ['reports'],
    request: { params: REPORT_ID_PARAMS },
    responses: {
      200: jsonResponse('The attached photos', PhotosResponseSchema),
      401: UNAUTHORIZED,
      404: errorResponse('No such report'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/reports/{id}/photos',
    summary: 'Attach a photo to a report',
    description:
      'Multipart with the file in a field named "file". Only JPEG, PNG, WebP, HEIC and HEIF are accepted, the declared ' +
      'type must match the file content, and a report accepts at most five photos. Creación crítica Fase 3: ' +
      '`Idempotency-Key` (UUID) obligatoria; la intención es reporte+bytes, el reintento devuelve la foto ' +
      'guardada y la misma clave con otros bytes responde 409 `idempotency.conflict`.',
    tags: ['reports'],
    request: {
      params: REPORT_ID_PARAMS,
      headers: IDEMPOTENCY_HEADERS,
      body: {
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: { file: { type: 'string', format: 'binary' } },
              required: ['file'],
            },
          },
        },
      },
    },
    responses: {
      201: jsonResponse('The stored photo, with its authenticated and its public URL', PhotoResponseSchema),
      400: errorResponse('No file was sent, or the file was empty'),
      401: UNAUTHORIZED,
      403: errorResponse('The report is outside its edit window'),
      404: errorResponse('No such report'),
      409: errorResponse('The report already carries five photos, or the Idempotency-Key was used with other bytes (`idempotency.conflict`)'),
      413: errorResponse('The file exceeds the 5 MB limit'),
      415: errorResponse('The file is not JPEG, PNG, WebP, HEIC or HEIF, or its content does not match the declared type'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/reports/photos/{photoId}',
    summary: 'Delete one attached photo',
    tags: ['reports'],
    request: { params: PHOTO_ID_PARAMS },
    responses: {
      200: jsonResponse('The photo was deleted', SuccessResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('The report is outside its edit window'),
      404: errorResponse('No such photo'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/photos/{photoId}',
    summary: 'Fetch one photo',
    description:
      'Requires the Bearer token, so a native client has to attach it. Prefer the public link when the ' +
      'photo is meant to be pasted into a chat.',
    tags: ['reports'],
    request: { params: PHOTO_ID_PARAMS },
    responses: {
      200: binaryResponse('The photo bytes'),
      401: UNAUTHORIZED,
      404: errorResponse('No such photo, or its file is missing from disk'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/reports/photos/public/{token}',
    summary: 'Fetch a photo by its public token, without authentication',
    description:
      'Documented as implemented, not as intended: this route requires a token of at least sixteen ' +
      'characters while the server issues twelve-hex-character tokens, so it answers 404 in practice. The ' +
      'short route `/p/{token}` is the one that works and is what `publicUrl` points at.',
    tags: ['reports'],
    request: { params: PHOTO_TOKEN_PARAMS },
    responses: {
      200: binaryResponse('The photo bytes'),
      404: errorResponse('No such photo token'),
    },
  });

  // ---- admin: catalog, fleet, users, time slots, and the audit log ----
  //
  // Mounted at `/api/admin` by `routes.ts`, which registers both the admin module and the audit
  // module under that prefix. The two guards in `admin.routes.ts` split the surface: `catalogGuard`
  // admits Administrador and Trabalhador to the catalog reads and to creating a catalog item, and
  // `adminGuard` admits Administrador alone to everything else, the item writes included. Each
  // description below states which one applies, because OpenAPI has no way to say it in the schema.

  registry.registerPath({
    method: 'get',
    path: '/api/admin/categories',
    summary: 'List every report category',
    description: `${ADMINISTRATOR_OR_WORKER} This is the management view, so inactive categories are included.`,
    tags: ['admin'],
    responses: {
      200: jsonResponse('Every category, active or not, in sort order', AdminCategoriesResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/categories',
    summary: 'Create a report category',
    description:
      `${ADMINISTRATOR_ONLY} A category needs a name in Portuguese or Spanish; when only one is sent the ` +
      'server translates the other.',
    tags: ['admin'],
    request: { ...jsonRequest(CreateAdminCategorySchema) },
    responses: {
      201: jsonResponse('The created category', AdminCategoryResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/categories/{id}',
    summary: 'Update a report category',
    description: `${ADMINISTRATOR_ONLY} Every field is optional; only the ones sent are changed.`,
    tags: ['admin'],
    request: {
      params: ADMIN_ID_PARAMS,
      ...jsonRequest(UpdateAdminCategorySchema),
    },
    responses: {
      200: jsonResponse('The updated category', AdminCategoryResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such category'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/categories/{id}',
    summary: 'Delete a report category',
    description:
      `${ADMINISTRATOR_ONLY} Refused with 400 when something still references the category, which is ` +
      'why deactivating it is the safer edit.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The category was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number, or the category is referenced elsewhere'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such category'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/tasks',
    summary: 'List report tasks with their category name',
    description:
      `${ADMINISTRATOR_OR_WORKER} The tasks carry their category's ` +
      '`category_name`, which only this listing joins. A Trabalhador is shown only the active tasks; ' +
      'an Administrador sees every task, active or not.',
    tags: ['admin'],
    responses: {
      200: jsonResponse('The tasks, each with the name of its category', AdminTasksResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/tasks',
    summary: 'Create a report task',
    description:
      `${ADMINISTRATOR_OR_WORKER} A task created by a Trabalhador is recorded against that user, ` +
      'which is what lets them later edit and delete it; one created by an Administrador is ' +
      'unattributed. A task inherits its `task_type` from the category it is created under, so the ' +
      'request sends a `category_id` rather than a type.',
    tags: ['admin'],
    request: { ...jsonRequest(CreateAdminTaskSchema) },
    responses: {
      201: jsonResponse("The created task, without the category name that only the list carries", AdminTaskResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/tasks/{id}',
    summary: 'Update a report task',
    description:
      `${ADMINISTRATOR_ONLY} Editing a task that already exists is the administrator's job: a worker ` +
      'may add one, and every change to an existing row is refused by the role.',
    tags: ['admin'],
    request: {
      params: ADMIN_ID_PARAMS,
      ...jsonRequest(UpdateAdminTaskSchema),
    },
    responses: {
      200: jsonResponse("The updated task, without the category name that only the list carries", AdminTaskResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador tried to edit a task'),
      404: errorResponse('No such task'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/tasks/{id}',
    summary: 'Delete a report task',
    description:
      `${ADMINISTRATOR_ONLY} Deleting is the destructive half of the catalog writes, so it stays with ` +
      'the administrator even though a worker may add a task.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The task was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number, or the task is referenced elsewhere'),
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador tried to delete a task'),
      404: errorResponse('No such task'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/drivers',
    summary: 'List drivers',
    description:
      `${ADMINISTRATOR_OR_WORKER} A Trabalhador is shown only the active drivers; an Administrador ` +
      'sees every driver, active or not. Each driver carries `has_history` and `history_counts`: the ' +
      'loading schedules that reference them, which are what blocks a deletion.',
    tags: ['admin'],
    responses: {
      200: jsonResponse('The drivers, active and -- for an Administrador -- inactive', AdminDriversResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/drivers',
    summary: 'Create a driver',
    description:
      `${ADMINISTRATOR_OR_WORKER} A Trabalhador may create only a ` +
      '`fletero` driver and is refused with 403 for a `casa` one; an Administrador may create ' +
      'either. A driver created by a Trabalhador is recorded against them.',
    tags: ['admin'],
    request: { ...jsonRequest(CreateAdminDriverSchema) },
    responses: {
      201: jsonResponse('The created driver', AdminDriverResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador tried to create a casa driver'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/drivers/{id}',
    summary: 'Update a driver',
    description:
      `${ADMINISTRATOR_ONLY} Editing a driver that already exists is the administrator's job: a worker ` +
      'may add a fletero driver, and every change to an existing row is refused by the role.',
    tags: ['admin'],
    request: {
      params: ADMIN_ID_PARAMS,
      ...jsonRequest(UpdateAdminDriverSchema),
    },
    responses: {
      200: jsonResponse('The updated driver', AdminDriverResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador tried to edit a driver'),
      404: errorResponse('No such driver'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/drivers/{id}',
    summary: 'Delete a driver',
    description:
      `${ADMINISTRATOR_OR_WORKER} Either role may delete a ` +
      '`fletero` driver; a `casa` driver belongs to the administrator alone, and a Trabalhador is ' +
      'refused with 403 `DRIVER_CASA_ADMIN_ONLY`. A driver with loading schedules is refused ' +
      'with 400 `DRIVER_HAS_HISTORY` and the `history_counts`, because a schedule names the ' +
      'driver who was due at that slot; deactivating is the alternative the refusal points to.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The driver was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number, or the driver has loading schedules (`DRIVER_HAS_HISTORY`, with `history_counts`)'),
      401: UNAUTHORIZED,
      403: errorResponse('A Trabalhador tried to delete a casa driver (`DRIVER_CASA_ADMIN_ONLY`)'),
      404: errorResponse('No such driver'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/vehicles',
    summary: 'List company vehicles',
    description: `${ADMINISTRATOR_ONLY} This is the management view, so inactive vehicles are included.`,
    tags: ['admin'],
    responses: {
      200: jsonResponse('Every vehicle, active or not', AdminVehiclesResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/vehicles',
    summary: 'Create a company vehicle',
    description: `${ADMINISTRATOR_ONLY} A description and a license plate are both required.`,
    tags: ['admin'],
    request: { ...jsonRequest(CreateAdminVehicleSchema) },
    responses: {
      201: jsonResponse('The created vehicle', AdminVehicleResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/vehicles/{id}',
    summary: 'Update a company vehicle',
    description: `${ADMINISTRATOR_ONLY} Every field is optional; only the ones sent are changed.`,
    tags: ['admin'],
    request: {
      params: ADMIN_ID_PARAMS,
      ...jsonRequest(UpdateAdminVehicleSchema),
    },
    responses: {
      200: jsonResponse('The updated vehicle', AdminVehicleResponseSchema),
      400: errorResponse('The identifier is not a number, or the body failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such vehicle'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/vehicles/{id}',
    summary: 'Delete a company vehicle',
    description:
      `${ADMINISTRATOR_ONLY} Refused with 400 when something still references the vehicle, which is ` +
      'why deactivating it is the safer edit.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The vehicle was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number, or the vehicle is referenced elsewhere'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such vehicle'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/time-slots',
    summary: 'Read the configured loading time slots',
    description:
      `${ADMINISTRATOR_ONLY} The same setting the loading module reads under ` +
      '`GET /api/loading/time-slots`, falling back to the built-in daily slots when no setting row ' +
      'exists.',
    tags: ['admin'],
    responses: {
      200: jsonResponse('The configured slots in ascending order', TimeSlotsResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/admin/time-slots',
    summary: 'Replace the configured loading time slots',
    description: `${ADMINISTRATOR_ONLY} Replaces the whole list; at least one slot is required.`,
    tags: ['admin'],
    request: { ...jsonRequest(UpdateTimeSlotsSchema) },
    responses: {
      200: jsonResponse('The slots as stored, in ascending order', TimeSlotsResponseSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/users',
    summary: 'List users with their role name',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'The projection omits `password_hash` and `updated_at`, and the `role_name` arrives from a ' +
      'join, so every listed user carries it.',
    tags: ['admin'],
    responses: {
      200: jsonResponse('Every user, with the joined role name', AdminUsersResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/users',
    summary: 'Create a user',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'The server generates a random temporary password, returned once as `temporary_password`; any '
      + '`password` sent by an older client is ignored. The new account must change it at first login '
      + '(`must_change_password: true`). A duplicate or reserved username is refused with 400.',
    tags: ['admin'],
    request: { ...jsonRequest(CreateAdminUserSchema) },
    responses: {
      201: jsonResponse('The created user and its one-time temporary password', AdminUserResponseSchema),
      400: errorResponse('The body failed validation, or the username is already taken'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/admin/users/{id}',
    summary: 'Update a user',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'Sending `password` for another user resets it to a server-generated temporary password returned '
      + 'once as `temporary_password` (the sent value is ignored) and forces a change at next login; '
      + 'prefer POST /users/{id}/reset-password. An administrator may not change their own password here '
      + '(use change-password with the current password), nor their own `role_id` or `is_active` (403).',
    tags: ['admin'],
    request: {
      params: ADMIN_ID_PARAMS,
      ...jsonRequest(UpdateAdminUserSchema),
    },
    responses: {
      200: jsonResponse('The updated user, without its password hash', AdminUserResponseSchema),
      400: errorResponse('The identifier is not a number, the body failed validation, or the username is taken'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only, or an administrator changing their own role or active flag'),
      404: errorResponse('No such user'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/admin/users/{id}/reset-password',
    summary: 'Reset a user password to a server-generated temporary password',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'Generates a random temporary password returned once as `temporary_password`, revokes the user sessions ' +
      'and forces a change at next login. Refused on the administrator own account: use change-password.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The user and its one-time temporary password', AdminUserResponseSchema),
      400: errorResponse('The identifier is not a number, or the administrator tried to reset their own password'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
      404: errorResponse('No such user'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/users/{id}',
    summary: 'Delete a user',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'An administrator may not delete their own account; that is refused with 403.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The user was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number, or the user is referenced elsewhere'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only, or an administrator deleting their own account'),
      404: errorResponse('No such user'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/admin/users/{id}/definitive',
    summary: 'Definitively delete a deactivated user, anonymizing its history',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'Only a deactivated user may be deleted this way; an active one is refused with ' +
      '`400 { code: USER_MUST_BE_DEACTIVATED }`. The account is erased completely and its ' +
      'operational history (reports, massa launches, salida movements) is kept untouched, ' +
      'with its authorship replaced by a snapshot of the display name (`user_id` becomes null). ' +
      'The response carries the history counts as they were before the deletion. An ' +
      'administrator may not delete their own account; that is refused with 403.',
    tags: ['admin'],
    request: { params: ADMIN_ID_PARAMS },
    responses: {
      200: jsonResponse('The user was definitively deleted; its history stays under the name snapshot', DefinitiveDeleteResponseSchema),
      400: errorResponse('The identifier is not a number, or the user is still active (USER_MUST_BE_DEACTIVATED)'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only, or an administrator deleting their own account'),
      404: errorResponse('No such user'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/audit',
    summary: 'Read the paginated audit log',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'Ordered newest first, and filterable by action, entity type, user id and an optional ' +
      '`from`/`to` range of full São Paulo calendar days (inclusive) over the UTC `created_at`. ' +
      'An invalid date or a `from` after `to` is refused with 400. A log row whose authoring user ' +
      'was deleted keeps its entry with a null `user_id` and `display_name`.',
    tags: ['admin'],
    request: { query: AuditQuerySchema },
    responses: {
      200: jsonResponse('One page of audit rows with its totals', AuditResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/admin/audit/options',
    summary: 'List the distinct audit filter values',
    description:
      `${ADMINISTRATOR_ONLY} ` +
      'Returns the sorted distinct `actions` and `entityTypes` actually present in `audit_logs`, ' +
      'so the admin filters offer the values recorded by every module rather than a fixed list.',
    tags: ['admin'],
    responses: {
      200: jsonResponse('The distinct filter values currently stored', AuditOptionsResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('Administrador only'),
    },
  });

  // ---- dashboard, and the routes that belong to no module ----

  registry.registerPath({
    method: 'get',
    path: '/api/stock',
    summary: 'Read a day of counting',
    description:
      'Answers every product of the catalogue with its boxes and units for that day, plus the totals. A day ' +
      'nobody counted yet answers the whole catalogue at zero rather than an empty list, so a client renders ' +
      'the counter without inventing the products.',
    tags: ['stock'],
    responses: {
      200: jsonResponse('The day, its products and its totals', StockDaySchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/stock/add-entry',
    summary: 'Add counted boxes to one product',
    description:
      'The boxes accumulate and the units are recomputed from them on every write, so the two numbers cannot ' +
      'disagree. Every entry is appended to the log with the running total after it. An unknown product or a ' +
      'count that adds nothing is refused without writing.',
    tags: ['stock'],
    responses: {
      200: jsonResponse('The product after the entry', StockProductSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/stock/reset-product',
    summary: 'Reset one product of the day to zero',
    description:
      'Zeroes the boxes and the units of a single product without touching the rest of the day, and keeps the ' +
      'log entry that says it was reset, so what had been counted is still readable afterwards.',
    tags: ['stock'],
    responses: {
      200: jsonResponse('The product after the reset', StockProductSchema),
      400: INVALID_INPUT,
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/stock/history',
    summary: 'List the days that were counted',
    description: 'One row per day, newest first, with how many products and boxes that day holds.',
    tags: ['stock'],
    responses: {
      200: jsonResponse('The counted days', StockHistorySchema),
      401: UNAUTHORIZED,
    },
  });

  // ---- salida (baixa) ----

  /**
   * The baixa surface, open to every account with a session.
   *
   * Every operation but the tokenised photo is behind the authentication guard, so the only refusal it declares
   * is 401 without a session; an account that must change a temporary password is refused with 403.
   */
  const SALIDA_FORBIDDEN = errorResponse(
    'The account must change its temporary password first (`auth.password_change_required`)',
  );

  registry.registerPath({
    method: 'get',
    path: '/api/salida/catalog',
    summary: 'Read the fixed catalogue of products a baixa can give',
    description:
      `${SALIDA_AUTH_ONLY} Answers the 21 products, in the plant's order, each with its four-digit code, its ` +
      'Portuguese name and its block (`embalagens`, `bobinas` or `materia-prima`). The list is invariable in ' +
      'this delivery and has no CRUD: a client renders it and does not invent a copy of its own.',
    tags: ['salida'],
    responses: {
      200: jsonResponse('The 21 products, in the plant order', SalidaCatalogResponseSchema),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/salida',
    summary: 'Launch one baixa movement',
    description:
      `${SALIDA_AUTH_ONLY} Persists the movement in Trindade before any attempt against the ERP: a failed ` +
      'WebService leaves a pending movement in the history and never loses what the operator loaded. The date ' +
      'is the plant\'s current day in São Paulo and the operator is the session; neither is a field of the ' +
      'request. Each item stores the product name and block of that moment, so renaming the catalogue later ' +
      'cannot rewrite what was launched.',
    tags: ['salida'],
    request: { headers: IDEMPOTENCY_HEADERS, ...jsonRequest(CreateSalidaBodySchema) },
    responses: {
      201: jsonResponse('The stored movement, with its items in launch order (or the stored replay of the same Idempotency-Key)', SalidaCreateResponseSchema),
      400: errorResponse(
        'The items are not between 1 and 21, a quantity is not a positive whole number, a code repeats, a ' +
        'code is not in the catalogue (`SALIDA_INVALID_ITEMS` or `SALIDA_UNKNOWN_PRODUCT`), or the ' +
        'Idempotency-Key is missing/invalid (`idempotency.key_required` / `idempotency.key_invalid`)',
      ),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      409: errorResponse('The Idempotency-Key was already used with another payload (`idempotency.conflict`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/salida',
    summary: 'Read one plant day of baixas',
    description:
      `${SALIDA_AUTH_ONLY} Answers the movements of the requested day, oldest launch first, each with its ` +
      'items, its photos and its reconciliation against the ERP. Without a `date` it answers the plant\'s ' +
      'current day rather than the server\'s. The reconciliation is computed on every read and never stored: ' +
      'the seats belong to the company and can arrive hours after the baixa.',
    tags: ['salida'],
    request: {
      query: z.object({ date: z.string().optional() }),
    },
    responses: {
      200: jsonResponse('The day and its movements', SalidaListResponseSchema),
      400: errorResponse('The date is not `YYYY-MM-DD` (`SALIDA_INVALID_DATE_FORMAT`)'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/salida/history',
    summary: 'Read the days that carry baixas',
    description:
      `${SALIDA_AUTH_ONLY} One entry per day that has movements, newest first, with the day\'s total units and ` +
      'the movements themselves. Read-only: nothing in this module edits or deletes a movement, so this is the ' +
      'only form the past has here.',
    tags: ['salida'],
    responses: {
      200: jsonResponse('The days with movements, newest first', SalidaHistoryResponseSchema),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/salida/{id}/erp-result',
    summary: 'Record the ERP transmission verdict of one movement',
    description:
      `${SALIDA_AUTH_ONLY} Records the result of sending the movement to the ERP as its own state, ` +
      'independent of whether the ERP seat has been mirrored into Trindade yet. Calling this again overwrites ' +
      'the previous verdict, which is what a relaunch is. Only a movement of the plant\'s today accepts the ' +
      'verdict: any other day is refused and left exactly as it was.',
    tags: ['salida'],
    request: {
      params: SALIDA_ID_PARAMS,
      ...jsonRequest(SalidaErpResultBodySchema),
    },
    responses: {
      200: jsonResponse('The updated movement with its ERP transmission verdict', SalidaErpResultResponseSchema),
      400: errorResponse(
        'The identifier is not a valid number, or the body is invalid (`SALIDA_INVALID_ID` or `SALIDA_INVALID_ERP_RESULT`)',
      ),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
      409: errorResponse(
        'The movement belongs to another plant day and only today\'s accept the verdict (`SALIDA_OUTSIDE_TODAY`), ' +
          'or the ERP already confirmed it and the verdict cannot go backwards (`SALIDA_ERP_CONFIRMED`)',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/salida/{id}/dispatch-claim',
    summary: 'Claim the ERP re-send of one baixa',
    description:
      `${SALIDA_AUTH_ONLY} Takes the single claim that allows this movement to be written to the ERP. A movement ` +
      'already in flight is refused unless the holder or an administrator renews with previousAttemptId and ' +
      'disjoint itemIds. The response carries server-built payloadBodies and a read-attempt; Android does not ' +
      'build ERP payloads. Only the plant\'s today can be claimed: the past is read-only.',
    tags: ['salida'],
    request: { params: SALIDA_ID_PARAMS, ...jsonRequest(SalidaDispatchClaimBodySchema) },
    responses: {
      200: jsonResponse('The claim and when it expires', SalidaDispatchClaimSchema),
      400: errorResponse('The identifier is not a valid number (`SALIDA_INVALID_ID`)'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
      409: errorResponse(
        'Another send is in flight (`SALIDA_DISPATCH_IN_FLIGHT`), or the movement is not from today (`SALIDA_OUTSIDE_TODAY`)',
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/salida/{id}/dispatch-release',
    summary: 'Release the ERP re-send claim of one baixa',
    description:
      `${SALIDA_AUTH_ONLY} Frees the claim only for its attempt holder or an administrator, with the exact ` +
      'attemptId, because that trip wrote nothing to the company.',
    tags: ['salida'],
    request: { params: SALIDA_ID_PARAMS, ...jsonRequest(SalidaDispatchReleaseBodySchema) },
    responses: {
      200: jsonResponse('The claim was released', SalidaDispatchReleaseSchema),
      400: errorResponse('The identifier is not a valid number (`SALIDA_INVALID_ID`)'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
      409: errorResponse('The attempt does not match or the caller is not its holder/administrator (`SALIDA_DISPATCH_IN_FLIGHT`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/salida/{id}/photos',
    summary: 'List the photos of one movement',
    description:
      `${SALIDA_AUTH_ONLY} Answers the photos in upload order, each with the authenticated route and the ` +
      'tokenised one the share sheet hands to somebody without a session.',
    tags: ['salida'],
    request: { params: SALIDA_ID_PARAMS },
    responses: {
      200: jsonResponse('The photos of the movement', SalidaPhotosResponseSchema),
      400: errorResponse('The identifier is not a number (`SALIDA_INVALID_ID`)'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/salida/{id}/photos',
    summary: 'Attach one optional photo to a movement',
    description:
      `${SALIDA_AUTH_ONLY} Uploaded after the movement exists, so a launch is never held back by a camera. The ` +
      'file must be JPEG, PNG, WebP, HEIC or HEIF both in what it declares and in what its bytes are, at most 5 MB, and a ' +
      'movement carries at most three: without photos it is still a valid movement. Creación crítica Fase 3: ' +
      '`Idempotency-Key` obligatoria (intención = movimiento+bytes). Con claim activo, veredicto ' +
      'sent/partial o conciliación responde 409 `erp.locked` salvo override auditado de Administrador.',
    tags: ['salida'],
    request: {
      params: SALIDA_ID_PARAMS,
      headers: IDEMPOTENCY_HEADERS.merge(ADMIN_OVERRIDE_HEADERS),
      body: {
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: { file: { type: 'string', format: 'binary' } },
              required: ['file'],
            },
          },
        },
      },
    },
    responses: {
      201: jsonResponse('The stored photo, with its authenticated and its public URL', SalidaPhotoResponseSchema),
      400: errorResponse('No file was sent, the file was empty, or the identifier is not a number'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
      409: errorResponse('The movement already carries three photos (`SALIDA_PHOTO_LIMIT`), is ERP-locked (`erp.locked`), or the Idempotency-Key was used with other bytes (`idempotency.conflict`)'),
      413: errorResponse('The file exceeds the 5 MB limit'),
      415: errorResponse('The file is not JPEG, PNG, WebP, HEIC or HEIF, or its content does not match the declared type'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/salida/{movementId}',
    summary: 'Delete a salida the ERP has not confirmed',
    description:
      `${SALIDA_AUTH_ONLY} Only its owner -- or the Administrador -- may withdraw it. With an active dispatch ` +
      'claim, an ERP verdict of `sent`/`partial`, or mirror reconciliation (partial or total) it is locked: ' +
      '409 `erp.locked` with `details.reasons`, for the Administrador too, unless the audited override headers ' +
      '(`X-Admin-Override: true` + `X-Override-Reason`) are sent. The override only bypasses an active claim ' +
      'or an uncertain dispatch outcome: with the seat already present in the ERP (a `sent`/`partial` ' +
      'verdict, mirror reconciliation, partial or total, or a confirmed dispatch unit) the lock is ' +
      'absolute: 409 with `details.absolute: true` even with the headers. Past days stay frozen even with override. ' +
      'The items, the photos (rows and files), the claim and the movement are removed together.',
    tags: ['salida'],
    request: { params: SALIDA_MOVEMENT_ID_PARAMS, headers: ADMIN_OVERRIDE_HEADERS },
    responses: {
      200: jsonResponse('The movement was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number (`SALIDA_INVALID_ID`), or the override is incomplete (`erp.override_reason_required`)'),
      401: UNAUTHORIZED,
      403: errorResponse('The movement belongs to another operator (`SALIDA_NOT_OWNER`), or a non-administrator asked for override (`erp.override_forbidden`)'),
      404: errorResponse('No such movement (`SALIDA_NOT_FOUND`)'),
      409: errorResponse('ERP-locked (`erp.locked`, details.reasons) or past day (`SALIDA_HISTORY_FROZEN`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/salida/photos/{photoId}',
    summary: 'Serve one photo to a signed-in client',
    description: `${SALIDA_AUTH_ONLY} The bytes, with the stored MIME type as the content type.`,
    tags: ['salida'],
    request: { params: SALIDA_PHOTO_ID_PARAMS },
    responses: {
      200: binaryResponse('The image bytes'),
      400: errorResponse('The identifier is not a number (`SALIDA_INVALID_ID`)'),
      401: UNAUTHORIZED,
      403: SALIDA_FORBIDDEN,
      404: errorResponse('No such photo, or its file is gone'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/salida/photos/{photoId}',
    summary: 'Delete one photo of a movement',
    description:
      `${SALIDA_AUTH_ONLY} Removes the row and then the file, best effort. If the movement is ERP-locked ` +
      '(active claim, sent/partial verdict, mirror reconciliation) it answers 409 `erp.locked` unless the ' +
      'audited Administrador override headers are sent. Past days stay frozen even with override.',
    tags: ['salida'],
    request: { params: SALIDA_PHOTO_ID_PARAMS, headers: ADMIN_OVERRIDE_HEADERS },
    responses: {
      200: jsonResponse('The photo was deleted', SuccessResponseSchema),
      400: errorResponse('The identifier is not a number (`SALIDA_INVALID_ID`), or the override is incomplete (`erp.override_reason_required`)'),
      401: UNAUTHORIZED,
      403: errorResponse('Password change required, or a non-administrator asked for override (`erp.override_forbidden`)'),
      404: errorResponse('No such photo (`SALIDA_NOT_FOUND`)'),
      409: errorResponse('ERP-locked (`erp.locked`, details.reasons) or past day (`SALIDA_HISTORY_FROZEN`)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/salida/photos/public/{token}',
    summary: 'Serve one photo through its public token',
    description:
      'Unauthenticated by design and the only route of this module without a session: the token is the ' +
      'credential, because it is what a share sheet hands to somebody who has none. A missing or unknown token ' +
      'answers the same 404, so the route cannot be used to probe which tokens exist.',
    tags: ['salida'],
    request: { params: SALIDA_TOKEN_PARAMS },
    responses: {
      200: binaryResponse('The image bytes'),
      404: errorResponse('No photo carries that token, or its file is gone'),
    },
  });

  const MASSA_LAUNCH_ID_PARAMS = z.object({ id: z.string() });

  registry.registerPath({
    method: 'get',
    path: '/api/massas-launch',
    summary: 'Read a day of massas launch',
    description: 'Answers 10 massas products with collective totals and individual user launches for the day.',
    tags: ['massas'],
    responses: {
      200: jsonResponse('The day view with collective totals and individual launches', MassasLaunchDayViewSchema),
      400: massasErrorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/massas-launch/report',
    summary: 'Read the day the company ERP recorded',
    description:
      'The day as the company has it: the `aero_movements` entries alone. The ten massas codes are the ' +
      "plant's production and every other entry is a supply receipt, so the two blocks split the day without " +
      'overlapping. Trindade launches are not read here and no longer change the answer; the reconciliation ' +
      'between the two screens belongs to the launch view. The balance compares the day against itself.',
    tags: ['massas'],
    responses: {
      200: jsonResponse('The day as the ERP recorded it', MassasReportDayViewSchema),
      400: massasErrorResponse('The date failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/massas-launch/history',
    summary: 'List history of days with massas launches',
    description: 'Returns days that had massas launches grouped by date with product count, boxes, units, and operators count.',
    tags: ['massas'],
    responses: {
      200: jsonResponse('The list of days with massas launches', MassasHistoryResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/massas-launch',
    summary: 'Register massas launches for the authenticated user',
    description:
      'An import names the ERP seat it came from. A worker may import only the seats the ERP already ' +
      'attributes to them; an administrator may import anybody\'s. Ownership is read from the mirrored ' +
      'seat, never from the request body, so naming another operator cannot hand a worker somebody ' +
      "else's boxes. A seat whose operator is not linked to a Trindade account is refused: the owner has to " +
      'be created first, and an inactive account has to be reactivated instead of duplicated. A manual ' +
      'launch without a seat belongs to whoever sends it.',
    tags: ['massas'],
    request: { headers: IDEMPOTENCY_HEADERS, ...jsonRequest(MassasLaunchCreateBodySchema) },
    responses: {
      201: jsonResponse('The created launches (or the stored replay of the same Idempotency-Key)', MassasLaunchCreateResponseSchema),
      400: massasErrorResponse('The request body failed validation, empty items, future date, or the Idempotency-Key is missing/invalid (`idempotency.key_required` / `idempotency.key_invalid`)'),
      401: UNAUTHORIZED,
      403: massasErrorResponse("The ERP seat belongs to another operator and the asker is not an administrator"),
      409: massasErrorResponse(
        'The ERP seat was already imported, its operator is not linked here, the linked account is inactive, ' +
        'or the Idempotency-Key was already used with another payload (`idempotency.conflict`)',
      ),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/massas-launch/{id}',
    summary: 'Update boxes of a massas launch',
    description:
      'Owner or Administrador. With an active dispatch claim, an imported ERP seat (`ent_lan`) or mirror ' +
      'reconciliation it is locked: 409 `erp.locked` with `details.reasons`, for the Administrador too, ' +
      'unless the audited override headers are sent. The override only bypasses an active claim or an ' +
      'uncertain dispatch outcome: with the seat already present in the ERP (the imported seat itself, ' +
      'mirror reconciliation or a confirmed/reconciled dispatch unit) the lock is absolute: 409 with ' +
      '`details.absolute: true` even with the headers. Past days stay frozen even with override.',
    tags: ['massas'],
    request: {
      params: MASSA_LAUNCH_ID_PARAMS,
      headers: ADMIN_OVERRIDE_HEADERS,
      ...jsonRequest(MassasLaunchUpdateBodySchema),
    },
    responses: {
      409: massasErrorResponse('ERP-locked (`erp.locked`, details.reasons) or closed day (`MASSAS_HISTORY_FROZEN`)'),
      200: jsonResponse('The updated launch', MassaIndividualLaunchSchema),
      400: massasErrorResponse('The identifier is not a number, the body failed validation, or the override is incomplete (`erp.override_reason_required`)'),
      401: UNAUTHORIZED,
      403: massasErrorResponse('The launch belongs to another user, or a non-administrator asked for override (`erp.override_forbidden`)'),
      404: massasErrorResponse('The launch does not exist'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/massas-launch/{id}',
    summary: 'Delete a massas launch',
    description:
      'Owner or Administrador. ERP-locked launches (active claim, imported seat, mirror reconciliation) ' +
      'answer 409 `erp.locked` unless the audited Administrador override headers are sent. The override ' +
      'only bypasses an active claim or an uncertain dispatch outcome: with the seat already present in ' +
      'the ERP (the imported seat itself, mirror reconciliation or a confirmed/reconciled dispatch unit) ' +
      'the lock is absolute: 409 with `details.absolute: true` even with the headers. Past days stay frozen.',
    tags: ['massas'],
    request: {
      params: MASSA_LAUNCH_ID_PARAMS,
      headers: ADMIN_OVERRIDE_HEADERS,
    },
    responses: {
      409: massasErrorResponse('ERP-locked (`erp.locked`, details.reasons) or closed day (`MASSAS_HISTORY_FROZEN`)'),
      200: jsonResponse('Deletion confirmation', MassasLaunchDeleteResponseSchema),
      400: massasErrorResponse('The identifier is not a number, or the override is incomplete (`erp.override_reason_required`)'),
      401: UNAUTHORIZED,
      403: massasErrorResponse('The launch belongs to another user, or a non-administrator asked for override (`erp.override_forbidden`)'),
      404: massasErrorResponse('The launch does not exist'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/log',
    summary: 'Append an event to the company integration audit trail',
    description:
      'Open to every signed-in operator, because anyone may dispatch a launch from their own phone and ' +
      'the plant needs the real author of each line. The identity written on the line is the one the token ' +
      'resolved to against the database, never one sent in the body. The event lands as one JSON line in ' +
      'the rotating audit log; credentials and authorization headers are never stored.',
    tags: ['integration'],
    request: jsonRequest(AeroLogBodySchema),
    responses: {
      200: jsonResponse('The event was appended to the audit trail', AeroLogResponseSchema),
      400: jsonResponse('The event failed validation', AeroErrorResponseSchema),
      401: errorResponse('Missing or invalid token'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/dispatch-claims',
    summary: 'Claim launchGroups and receive server-built ERP payloads plus a read-attempt',
    description:
      'The phone writes straight to Aero32, so the bridge ticket does not cover it: without this claim the ' +
      'server could not stop the same launch from being entered twice, which is what happened on 2026-11-30. ' +
      'Each inner launchGroups group is one server-built payload (same product/date/owner). A launch that ' +
      'already carries `ent_lan` answers 409 ALREADY_SENT; one claimed by another attempt answers 409 ' +
      'IN_FLIGHT unless holder/administrator renews with previousAttemptId. Unknown ids answer 404.',
    tags: ['integration'],
    request: jsonRequest(AeroDispatchClaimSchema),
    responses: {
      201: jsonResponse('The launches this account may dispatch now', AeroDispatchClaimedSchema),
      400: jsonResponse('No launch was named', AeroErrorResponseSchema),
      401: errorResponse('Missing or invalid token'),
      403: jsonResponse('One of the launches belongs to another operator', AeroErrorResponseSchema),
      404: jsonResponse('One launch does not exist', AeroErrorResponseSchema),
      409: jsonResponse('Already in the ERP or in flight', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/dispatch-claims/release',
    summary: 'Release the dispatch claim of a trip that never reached the ERP',
    description:
      'Only the attempt holder or an administrator can release, with the exact attemptId. Unknown launch ' +
      'ids answer 404; a mismatched attempt answers 409.',
    tags: ['integration'],
    request: jsonRequest(AeroDispatchReleaseSchema),
    responses: {
      200: jsonResponse('The launches whose claim was released', AeroDispatchReleasedSchema),
      400: jsonResponse('The release body is invalid', AeroErrorResponseSchema),
      401: errorResponse('Missing or invalid token'),
      404: jsonResponse('One launch does not exist', AeroErrorResponseSchema),
      409: jsonResponse('Attempt mismatch or caller is not holder/administrator', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/movements',
    summary: "Read the company ERP's movement seats mirrored for one day",
    description:
      'A snapshot, not an authority: `ENT_LAN` belongs to Aero32 and this endpoint only serves the copy ' +
      'the bridge left behind, so every device in the plant reads the same day without running the iOS ' +
      'shortcut. Any signed-in operator may read it. Answers 503 until an operator runs `db:migrate` on a ' +
      'database created before revision 7.',
    tags: ['integration'],
    request: { query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) },
    responses: {
      200: jsonResponse("The day's seats, oldest seat first", AeroMovementsListResponseSchema),
      400: jsonResponse('The date is missing or not YYYY-MM-DD', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      503: jsonResponse('The mirror table has not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/stock-balances',
    summary: "Read the company ERP's stock balances from the latest mirrored reading",
    description:
      'A snapshot, not an authority: the balance lives in Aero32 (SALDOESTOQUE, EST_QUA - EST_OUT) and ' +
      'this endpoint only serves the copy the last reading left behind, with its `syncedAt` and provenance. ' +
      'Any signed-in operator may read it. `matches` resolves each balance against the local catalogue ' +
      'only through approved explicit code correspondences validated by description (`matched`), leaving ' +
      'unknown codes `unmatched` and duplicates `ambiguous`; callers must never strip ERP zero padding. ' +
      'Before any reading exists the answer is a null snapshot and empty lists, never zeros. Answers 503 ' +
      'until an operator runs `db:migrate` on a database created before revision 27.',
    tags: ['integration'],
    responses: {
      200: jsonResponse('The latest balance reading and its balances', AeroStockBalancesResponseSchema),
      401: UNAUTHORIZED,
      503: jsonResponse('The balance mirror tables have not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/stock-balances/{code}',
    summary: "Read one ERP product's mirrored balance by its exact code",
    description:
      'The code matches the exact ERP product code, padding included (`005000` is not `5000`); the ' +
      'catalogue code correspondence is resolved through `GET /stock-balances` `matches`. A product the ' +
      'latest reading does not carry answers 404: absence from the reading is not a zero balance.',
    tags: ['integration'],
    request: { params: z.object({ code: z.string().min(1) }) },
    responses: {
      200: jsonResponse('The product balance of the latest reading', AeroStockBalanceResponseSchema),
      400: jsonResponse('The code is missing', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      404: jsonResponse('No balance for this product in the latest reading', AeroErrorResponseSchema),
      503: jsonResponse('The balance mirror tables have not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/stock-listing',
    summary: "Read the valued listing of the latest ERP balance reading",
    description:
      'The balances of the latest reading ordered by valued total (average cost x EST_QUA, the product ' +
      'the ERP itself prints in its valued listing), with the summed total of the valued rows.',
    tags: ['integration'],
    responses: {
      200: jsonResponse('The valued listing of the latest reading', AeroStockListingResponseSchema),
      401: UNAUTHORIZED,
      503: jsonResponse('The balance mirror tables have not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/stock-lots',
    summary: "Read one product's production lots from the latest ERP balance reading",
    description:
      'The lots the latest reading carried for the product, with the sum of their balances. The lots are ' +
      'the ERP traceability rows (RASTREAMENTO_LOTE); their sum is reported as the reading carried it and ' +
      'is not the stock balance.',
    tags: ['integration'],
    request: { query: z.object({ code: z.string().min(1) }) },
    responses: {
      200: jsonResponse('The lots of the product in the latest reading', AeroStockLotsResponseSchema),
      400: jsonResponse('The code is missing', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      503: jsonResponse('The balance mirror tables have not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/stock-movements',
    summary: "Read one day's ERP movement seats for the stock module, labeled as ENT_LAN seats",
    description:
      'The same mirrored seats `GET /movements` serves, labeled with their kind: every row is an ENT_LAN ' +
      'seat of the ERP, copied by the mirror, never a movement of Trindade itself.',
    tags: ['integration'],
    request: { query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) },
    responses: {
      200: jsonResponse("The day's seats, labeled as ENT_LAN", AeroStockMovementsResponseSchema),
      400: jsonResponse('The date is missing or not YYYY-MM-DD', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      503: jsonResponse('The balance mirror tables have not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/stock-snapshots',
    summary: 'Ingest one ERP stock-balance reading from the in-situ agent (service token)',
    description:
      'The one machine write of the balance mirror. It does not take a user JWT: the caller is the ' +
      'in-situ agent that reads the ERP on the company PC, and it authenticates with the dedicated ' +
      'service token (only its SHA-256 hash is stored; its scope is this single POST). The body is the ' +
      'raw reading — components, never a computed saldo: the server derives EST_QUA - EST_OUT, stores ' +
      'the snapshot with the hash of the raw payload and the `in_situ_agent` provenance, and files any ' +
      'ENT_LAN seats the reading carries into the movements mirror without duplicating seats the ' +
      'bridge already brought.',
    tags: ['integration'],
    request: jsonRequest(StockSnapshotIngestBodySchema),
    responses: {
      201: jsonResponse('The stored snapshot', AeroStockIngestResponseSchema),
      400: jsonResponse('The reading failed validation', AeroErrorResponseSchema),
      401: jsonResponse('Service token missing, unknown or revoked', AeroErrorResponseSchema),
      403: jsonResponse('The service token lacks the ingest scope', AeroErrorResponseSchema),
      503: jsonResponse('The service token table has not been migrated yet', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/movements',
    summary: 'Legacy transformed snapshot (always refused: provenance required)',
    description:
      'Transformed snapshots are no longer accepted from any authenticated account. Use ' +
      '`/movements/from-ticket` for web or a read-attempt with the raw ERP result for Android. ' +
      'This route answers 400 `AERO_MOVEMENTS_PROVENANCE_REQUIRED` and writes nothing.',
    tags: ['integration'],
    request: jsonRequest(AeroMovementsBodySchema),
    responses: {
      400: jsonResponse('Provenance is required (`AERO_MOVEMENTS_PROVENANCE_REQUIRED`)', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
    },
  });


  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/movements/read-attempts',
    summary: 'Issue a one-use Android read-attempt with server-built movement payloads',
    description:
      'Binds attemptId to the caller, date and sides for 15 minutes. payloadBodies are sent verbatim to ' +
      'movimentoitem; the raw ERP result returns through /movements/from-read-attempt.',
    tags: ['integration'],
    request: jsonRequest(AeroMovementsReadAttemptBodySchema),
    responses: {
      201: jsonResponse('The read attempt and payload bodies', AeroMovementsReadAttemptResponseSchema),
      400: jsonResponse('Date or sides are invalid', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/movements/from-read-attempt',
    summary: 'Ingest the raw ERP result of an Android read-attempt into the mirror',
    description:
      'The server parses rawResult (one envelope, or one per side in sides order), discards/counts invalid ' +
      'seats including empty PRO_DES, and stores a snapshot with provenance. Identical retry is idempotent; ' +
      'a different result for the same attempt conflicts.',
    tags: ['integration'],
    request: jsonRequest(AeroMovementsFromReadAttemptBodySchema),
    responses: {
      201: jsonResponse('The stored snapshot counts and provenance', AeroMovementsSavedResponseSchema),
      400: jsonResponse('The raw ERP result is invalid for this attempt', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      403: jsonResponse('The attempt belongs to another operator', AeroErrorResponseSchema),
      404: jsonResponse('No such read attempt', AeroErrorResponseSchema),
      409: jsonResponse('Closed day or a different result was already ingested', AeroErrorResponseSchema),
      410: jsonResponse('The read attempt expired', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/movements/from-ticket',
    summary: 'Ingest the stored bridge-ticket result into the mirror',
    description:
      'Parses the result already stored for the exact server attemptId: movimentos directly, or the read ' +
      'half of an entrada/saida write. Idempotent once a snapshot exists.',
    tags: ['integration'],
    request: jsonRequest(AeroMovementsFromTicketBodySchema),
    responses: {
      201: jsonResponse('The stored snapshot counts and provenance', AeroMovementsSavedResponseSchema),
      400: jsonResponse('The body is invalid', AeroErrorResponseSchema),
      401: UNAUTHORIZED,
      403: jsonResponse('The attempt belongs to another operator', AeroErrorResponseSchema),
      404: jsonResponse('No such ticket attempt', AeroErrorResponseSchema),
      409: jsonResponse('No valid stored ERP read yet, or the day is closed', AeroErrorResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/settings',
    summary: "Read the ERP vault's configuration without the password",
    description:
      'The ERP password is stored encrypted in SQLite and never leaves the server; this endpoint answers only ' +
      'whether a password is stored. Per authenticated operator (`Administrador` or `Trabalhador`): each account ' +
      'reads only its own row. The address is pinned to the plant host. Answers 503 ' +
      '`AERO_VAULT_NOT_CONFIGURED` until `AERO_VAULT_KEY` is present and a password has been saved.',
    tags: ['integration'],
    responses: {
      200: jsonResponse('The stored configuration, never the secret', AeroVaultSettingsResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('The caller is not an authenticated plant operator'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/integration/aero/settings',
    summary: "Save my own ERP credential (reautenticado con mi contraseña de cuenta)",
    description:
      'Cada cuenta guarda solo su propia credencial Aero32 con `current_password` (contraseña de cuenta ' +
      'actual) en el cuerpo; una contraseña de cuenta incorrecta responde 401 `auth.reauth_failed`. ' +
      'El Administrador también puede colocarla desde Editar usuario con su reauth. ' +
      'A non-empty `password` is encrypted with AES-256-GCM and replaces the stored one. An absent or empty ' +
      '`password` keeps the stored secret untouched. wsUrl must be exactly http://192.168.25.250:1453/api ' +
      '(trailing slashes normalized); every save increments vaultVersion and invalidates pending tickets. ' +
      'A first save with no password is refused. The ERP password is never returned.',
    tags: ['integration'],
    request: jsonRequest(AeroVaultSettingsRequestSchema),
    responses: {
      200: jsonResponse('The stored configuration, never the secret', AeroVaultSettingsResponseSchema),
      400: jsonResponse(
        'The URL or the user is invalid, or there is no stored password and none was sent',
        ErrorEnvelopeSchema,
      ),
      401: errorResponse('Missing/invalid token, or wrong current account password (`auth.reauth_failed`)'),
      429: errorResponse('Too many failed confirmations; Retry-After gives seconds to wait'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/integration/aero/settings',
    summary: 'Delete my own stored ERP credential and pending tickets (reautenticado)',
    description:
      'Borrar la propia credencial exige `current_password` en el cuerpo. ' +
      'Removes the caller\'s vault row and unused bridge tickets. Signing out does NOT do this: the whole ' +
      'point of the vault is that the next session and the next tab reuse it.',
    tags: ['integration'],
    request: jsonRequest(AeroVaultSettingsDeleteRequestSchema),
    responses: {
      204: { description: 'Deleted' },
      401: errorResponse('Missing/invalid token, or wrong current account password (`auth.reauth_failed`)'),
      429: errorResponse('Too many failed confirmations; Retry-After gives seconds to wait'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/settings/credential',
    summary: 'Sync my own ERP credential to my Android device',
    description:
      'Solo la credencial propia del trabajador autenticado, por HTTPS, no-store y con rate limit. ' +
      'Android la guarda cifrada local en el namespace del usuario al login/sync; si el admin la cambia ' +
      'o la borra, el próximo sync reemplaza o limpia la local. Auditoría sin valores.',
    tags: ['integration'],
    responses: {
      200: jsonResponse('Own credential or configured=false', AeroVaultCredentialSyncResponseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('The caller is not an authenticated plant operator'),
      429: errorResponse('Too many credential syncs; Retry-After gives seconds to wait'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/settings/users/{userId}',
    summary: 'Admin reads whether a worker ERP credential is configured',
    description: 'Solo Administrador. Devuelve estado y usuario ERP, nunca la senha.',
    tags: ['integration'],
    request: { params: z.object({ userId: z.string() }) },
    responses: {
      200: jsonResponse('Worker vault status, never the secret', AeroVaultSettingsResponseSchema),
      400: errorResponse('Invalid user ID'),
      401: UNAUTHORIZED,
      403: errorResponse('Not an Administrador (`auth.admin_required`)'),
      404: errorResponse('User not found'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/integration/aero/settings/users/{userId}',
    summary: 'Admin sets a worker ERP credential after admin reauth',
    description:
      'Administrador reautenticado coloca/cambia usuario+senha Aero32 del trabajador. Se guarda cifrada ' +
      'en el vault del trabajador con host fijado; senha vacía conserva la guardada y la primera vez exige. ' +
      'Sube vaultVersion e invalida tickets pendientes. Auditoría sin valores; nunca devuelve la senha.',
    tags: ['integration'],
    request: {
      params: z.object({ userId: z.string() }),
      ...jsonRequest(AeroAdminVaultSettingsRequestSchema),
    },
    responses: {
      200: jsonResponse('Worker vault status, never the secret', AeroVaultSettingsResponseSchema),
      400: errorResponse('Invalid user ID, username, or first save without password'),
      401: errorResponse('Missing/invalid token, or wrong admin account password (`auth.reauth_failed`)'),
      403: errorResponse('Not an Administrador (`auth.admin_required`)'),
      404: errorResponse('User not found'),
      429: errorResponse('Too many failed confirmations; Retry-After gives seconds to wait'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/integration/aero/settings/users/{userId}',
    summary: 'Admin reset of another account ERP credential without seeing its value',
    description:
      'Administrador reautenticado borra el cofre ERP de otra cuenta y sus tickets pendientes. ' +
      'Nunca devuelve ni revela la credencial; el trabajador la vuelve a configurar con su propio usuario/senha Aero32.',
    tags: ['integration'],
    request: {
      params: z.object({ userId: z.string() }),
      ...jsonRequest(AeroVaultSettingsDeleteRequestSchema),
    },
    responses: {
      204: { description: 'Reset' },
      400: errorResponse('Invalid user ID'),
      401: errorResponse('Missing/invalid token, or wrong current account password (`auth.reauth_failed`)'),
      403: errorResponse('Not an Administrador (`auth.admin_required`)'),
      404: errorResponse('User not found'),
      429: errorResponse('Too many failed confirmations; Retry-After gives seconds to wait'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/bridge-tickets',
    summary: 'Issue a one-time ticket that the iPhone shortcut redeems for the ERP envelope',
    description:
      'Discriminated intention only, never client payloads: entrada/entrada_lote launchGroups, saida ' +
      'movementId+itemIds, movimentos date+sides, test empty. The server builds payloads from local rows, ' +
      'claims bound to the returned attemptId, and pins production origin/callback/ws_url. The token is ' +
      'valid for 120 seconds and usable once; it never travels in a URL.',
    tags: ['integration'],
    request: jsonRequest(AeroBridgeTicketRequestSchema),
    responses: {
      201: jsonResponse('The token and the absolute redemption URL', AeroBridgeTicketResponseSchema),
      400: jsonResponse(
        'The action, intention, callback allowlist or pinned destination is invalid',
        ErrorEnvelopeSchema,
      ),
      401: UNAUTHORIZED,
      403: errorResponse('The caller is not an authenticated plant operator'),
      503: jsonResponse('The vault is not configured on this deployment', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/bridge-tickets/redeem',
    summary: 'Redeem a bridge ticket for the ready-to-send ERP envelope',
    description:
      'Unauthenticated by design: the ticket IS the credential, because the iPhone shortcut has no session. ' +
      'Present it in the `X-Trindade-Ticket` header, never in the URL. The ticket is marked used in the same ' +
      'transaction that answers, so a replay finds it unusable. An unknown ticket answers 404; a used or ' +
      'expired one answers 410 with the same body, so the response never says which it was. The password is ' +
      'not returned separately: it only appears inside the `Authorization` header of the envelope.',
    tags: ['integration'],
    request: {
      headers: z.object({ 'x-trindade-ticket': z.string().min(1) }),
    },
    responses: {
      200: jsonResponse('The envelope the shortcut sends to the ERP', AeroBridgeEnvelopeSchema),
      401: jsonResponse('The ticket header is missing', ErrorEnvelopeSchema),
      400: jsonResponse('Pinned destination/vault version changed; ticket was not burned', ErrorEnvelopeSchema),
      404: jsonResponse('No ticket matches that token', ErrorEnvelopeSchema),
      410: jsonResponse('The ticket was already used or has expired', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/integration/aero/bridge-tickets/result',
    summary: 'Store the result of a bridge ticket execution',
    description:
      'Unauthenticated by design: the ticket IS the credential. Present it in the `X-Trindade-Ticket` header. ' +
      'Only after redemption and within 15 minutes. First result is immutable for every action; identical ' +
      'retry is idempotent and a different one conflicts. A valid ERP read is ingested as a provenance ' +
      'snapshot. Body must not exceed 2 MB.',
    tags: ['integration'],
    request: {
      headers: z.object({ 'x-trindade-ticket': z.string().min(1) }),
      ...jsonRequest(AeroBridgeTicketResultBodySchema),
    },
    responses: {
      200: jsonResponse('The result was stored, with attempt and snapshot ids', AeroBridgeTicketResultResponseSchema),
      400: jsonResponse('The body is malformed or missing data', ErrorEnvelopeSchema),
      401: jsonResponse('The ticket header is missing', ErrorEnvelopeSchema),
      404: jsonResponse('No ticket matches that token', ErrorEnvelopeSchema),
      409: jsonResponse('Different result already stored, or ticket not redeemed yet', ErrorEnvelopeSchema),
      410: jsonResponse('The 15-minute result window expired', ErrorEnvelopeSchema),
      413: jsonResponse('The result exceeds the 2 MB limit', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/integration/aero/bridge-tickets/last-result',
    summary: 'Read the exact bridge attempt result belonging to the current user within 15 minutes',
    description:
      'Authenticated per operator. action and attemptId are both required and must match the caller-owned ' +
      'ticket exactly; there is no fallback to the newest result of another trip.',
    tags: ['integration'],
    request: {
      query: z.object({
        action: AeroBridgeActionSchema,
        attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      }),
    },
    responses: {
      200: jsonResponse('The parsed result data', AeroBridgeTicketLastResultResponseSchema),
      400: jsonResponse('The action parameter is invalid', ErrorEnvelopeSchema),
      401: UNAUTHORIZED,
      404: jsonResponse('No result found for that attempt within 15 minutes', ErrorEnvelopeSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/dashboard/summary',
    summary: 'Read the operational dashboard summary',
    description:
      'Every count is computed server-side, and the date-based ones use the São Paulo day rather than ' +
      'the device clock.',
    tags: ['dashboard'],
    responses: {
      200: jsonResponse('The summary counts, and the progress pairs for two fixed categories', DashboardSummarySchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/notifications',
    summary: 'List the caller’s notification mailbox',
    description:
      'The mailbox is strictly the caller’s own. Listing lazily generates everything derivable first: ' +
      'dispatch notices swept from `aero_dispatch_units` grouped by attempt, possible duplicates, and the ' +
      'caller’s informational notices (ERP credential, pending password change, previous plant day summary). ' +
      'With `afterId` it answers only newer rows ascending (the polling cursor); otherwise newest first, ' +
      'paged with `beforeId` and `limit` (the in-app centre). `unreadCount` counts the caller’s unread rows.',
    tags: ['notifications'],
    request: { query: NotificationListQuerySchema },
    responses: {
      200: jsonResponse('The mailbox page and the unread count', NotificationListResponseSchema),
      400: errorResponse('The query parameters failed validation'),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/notifications/read-all',
    summary: 'Mark every own notification as read',
    tags: ['notifications'],
    responses: {
      200: jsonResponse('How many rows were marked, and the unread count afterwards', NotificationReadAllResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/notifications/{id}/read',
    summary: 'Mark one own notification as read',
    description:
      'Only the owner can mark a row: another user’s id answers 404, so the endpoint never confirms ' +
      'that the row exists.',
    tags: ['notifications'],
    request: { params: z.object({ id: z.string() }) },
    responses: {
      200: jsonResponse('The marked row and the unread count afterwards', NotificationReadResponseSchema),
      401: UNAUTHORIZED,
      404: errorResponse('No such notification for this user'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/health',
    summary: 'Report that the process is serving',
    description:
      'Liveness only: it does not check the database, so a client uses it to tell a dead host from a ' +
      'failing request, and nothing more.',
    tags: ['system'],
    responses: {
      200: jsonResponse('The process is serving', HealthResponseSchema),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/users/options',
    summary: 'List the active users the history filters offer',
    tags: ['system'],
    responses: {
      200: jsonResponse('Active users, ordered by display name', UserOptionsResponseSchema),
      401: UNAUTHORIZED,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/app/latest-release',
    summary: 'Get the latest GitHub release information and APK download link',
    description:
      'Queries GitHub releases with 15-minute in-memory caching and fallback resilience. Once a release has been ' +
      'prepared on this server, the sidecar that preparation wrote answers first, so the announced version, build ' +
      'number and size are the ones the download actually serves.',
    tags: ['system'],
    responses: {
      200: jsonResponse('Latest release information', LatestReleaseResponseSchema),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/app/prepare-apk',
    summary: 'Download the latest release and serve it from this server',
    description:
      'Administrator only. Reads the latest GitHub release, requires both its APK asset and that asset\'s ' +
      '`.sha256`, downloads the binary to a staging file, verifies the digest and the `versionCode` the APK ' +
      'carries, and only then replaces the served binary and its sidecar. Every failure leaves the previously ' +
      'prepared release untouched and answers `code` with a sentence an operator can act on.',
    tags: ['system'],
    responses: {
      200: jsonResponse('The release that is now served', PreparedReleaseSchema),
      401: UNAUTHORIZED,
      403: errorResponse('The caller is not an administrator'),
      502: errorResponse(
        'The release was not prepared: GitHub was unreachable, an asset is missing, the checksum did not match, ' +
        'the versionCode could not be read, or the file could not be written',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/app/download-apk',
    summary: 'Download the latest Android APK package directly',
    description:
      'Serves the binary Android package archive (.apk) with attachment headers for direct installation.',
    tags: ['system'],
    responses: {
      200: apkBinaryResponse('The Android APK binary file'),
      502: errorResponse('APK upstream source is temporarily unreachable'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/p/{token}',
    summary: 'Fetch a photo by its short public link',
    description:
      'This is the route the WhatsApp exports point at, and the only public photo route that works: the ' +
      'token is the credential and needs no header, which is what makes it pasteable into a chat.',
    tags: ['reports'],
    request: { params: PHOTO_TOKEN_PARAMS },
    responses: {
      200: binaryResponse('The photo bytes'),
      404: errorResponse('No such photo token, or its file is missing from disk'),
    },
  });

  return registry;
}

/**
 * Collapse a union of numeric literals into one integer enum.
 *
 * The defect this prevents, stated exactly: `z.union([z.literal(0), z.literal(1)])` is emitted by
 * zod-to-openapi as `anyOf: [{ type: 'number', enum: [0] }, { type: 'number', enum: [1] }]`. The
 * Kotlin generator reads each branch as its own one-member number enum and, because the values are
 * whole numbers, renders the constants as `java.math.BigDecimal` built from String literals -- so a
 * generated client cannot assign `1` to the field without wrapping it, and the model stops
 * describing the JSON integer the server actually accepts. Collapsing the union into
 * `{ type: 'integer', enum: [0, 1] }` is the shape that generates a plain Kotlin `Int`.
 *
 * The rewrite is deliberately narrow. Every member must be a single-value enum of a NUMBER and
 * every collected value must be an integer, so a genuine enum such as `0.5, 1.5` is left exactly as
 * it is: this fixes the typing of wire integers, it does not coerce numbers. It is idempotent,
 * because the result carries no `anyOf`/`oneOf` for a second pass to match.
 *
 * It runs over the whole finished document from `buildOpenApiDocument` rather than over each schema
 * at registration, so no future schema author has to remember to opt in: a numeric-literal union
 * that reaches the document is normalized, or it is fractional and is deliberately kept.
 */
const NUMERIC_UNION_KEYS = ['anyOf', 'oneOf'] as const;

/**
 * A union member that is a single-value enum of a number, which is how zod-to-openapi renders a
 * numeric `z.literal`. A one-member `enum` is the whole tell: anything else -- a multi-value member,
 * a `const`, a different type -- makes the union something other than a list of numeric literals.
 */
function isSingleNumberLiteral(member: unknown): member is { type: 'number'; enum: [number] } {
  if (!member || typeof member !== 'object') return false;
  const candidate = member as Record<string, unknown>;
  return (
    candidate.type === 'number' &&
    Array.isArray(candidate.enum) &&
    candidate.enum.length === 1 &&
    typeof candidate.enum[0] === 'number'
  );
}

/**
 * The integer values a schema's union spells out, or null when the schema is not a union of integer
 * literals. Returned in member order so the enum keeps the order the schema declared.
 */
function integerLiteralUnionValues(schema: Record<string, unknown>): number[] | null {
  for (const key of NUMERIC_UNION_KEYS) {
    const members = schema[key];
    if (!Array.isArray(members) || members.length === 0) continue;

    const values: number[] = [];
    let everyMemberIsNumberLiteral = true;
    for (const member of members) {
      if (!isSingleNumberLiteral(member)) {
        everyMemberIsNumberLiteral = false;
        break;
      }
      values.push(member.enum[0]);
    }
    if (!everyMemberIsNumberLiteral) continue;
    // The guard that keeps this from being a blunt instrument: one fractional value means the union
    // is a real numeric enum, not a set of integer flags, and it is left for the generator to render.
    if (!values.every(Number.isInteger)) continue;

    return values;
  }
  return null;
}

/**
 * See the comment above `NUMERIC_UNION_KEYS` for the defect this prevents. Exported so a test can
 * prove the guard on a fractional enum, which the built document deliberately does not contain.
 */
export function normalizeNumericLiteralUnions<T>(document: T): T {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;

    const schema = value as Record<string, unknown>;
    const values = integerLiteralUnionValues(schema);
    if (values) {
      for (const key of NUMERIC_UNION_KEYS) delete schema[key];
      schema.type = 'integer';
      schema.enum = values;
    }

    for (const entry of Object.values(schema)) visit(entry);
  };

  visit(document);
  return document;
}

/** Build the OpenAPI 3.1 document. Pure: it reads schemas and returns an object. */
export function buildOpenApiDocument() {
  const registry = buildRegistry();
  const generator = new OpenApiGeneratorV31(registry.definitions);

  const document = generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: API_TITLE,
      version: API_VERSION,
      description:
        'Generated from the Zod schemas the routes validate with. Never edit the artifact by hand: ' +
        'change the schema and regenerate.',
    },
    servers: [{ url: 'https://trindademasas.duckdns.org', description: 'Production' }],
  });

  // Applied inside the builder, so `documentedPaths`, `documentedOperations` and the generator
  // entry point all return a normalized document: there is no path that reaches a client without it.
  return normalizeNumericLiteralUnions(document);
}

/** Every path this contract currently describes, in document order. */
export function documentedPaths(): string[] {
  const document = buildOpenApiDocument();
  return Object.keys(document.paths ?? {}).sort();
}

/** The HTTP methods an OpenAPI path item may carry, which is also every method this document uses. */
const OPERATION_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * Every operation this contract describes, as a method and path pair.
 *
 * A path alone is not enough to compare against a server. A document can name the right path with
 * the wrong verb, and a comparison that looked only at paths would call that a match.
 */
export function documentedOperations(): { method: string; path: string }[] {
  const document = buildOpenApiDocument();
  return Object.entries(document.paths ?? {})
    .flatMap(([path, pathItem]) => {
      const item = (pathItem ?? {}) as Record<string, unknown>;
      return OPERATION_METHODS.filter((method) => method in item).map((method) => ({
        method: method.toUpperCase(),
        path,
      }));
    })
    .sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
}
