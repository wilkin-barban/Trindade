import type Database from 'better-sqlite3';
import type {
  CreateCategoryBody,
  UpdateCategoryBody,
  CreateTaskBody,
  UpdateTaskBody,
  CreateDriverBody,
  UpdateDriverBody,
  CreateVehicleBody,
  UpdateVehicleBody,
  UpdateTimeSlotsBody,
  CategoryRow,
  TaskRow,
  DriverRow,
  DriverHistoryCounts,
  VehicleRow,
  CreateUserBody,
  UpdateUserBody,
  UserRow,
} from './admin.schema.js';
import bcrypt from 'bcryptjs';
import { translateText } from '../../utils/translator.js';
import { revokeUserSessions } from '../auth/auth.sessions.service.js';
import { generateTemporaryPassword } from '../auth/temporary-password.js';
import { normalizeUsername } from '../auth/auth.rate-limiter.js';

async function translateOrCopy(text: string, fromLang: 'es' | 'pt'): Promise<string> {
  const cleaned = text.trim();
  if (!cleaned) return '';
  try {
    const translated = await translateText(cleaned, fromLang);
    return translated.trim() || cleaned;
  } catch {
    return cleaned;
  }
}

const DEFAULT_TIME_SLOTS = [
  '04:00',
  '04:30',
  '05:00',
  '05:30',
  '06:00',
  '06:30',
  '07:00',
];

// ============================================================
// Categories
// ============================================================

export function listCategories(db: Database.Database): CategoryRow[] {
  return db
    .prepare('SELECT * FROM report_categories ORDER BY COALESCE(parent_category_id, id), sort_order, id')
    .all() as CategoryRow[];
}

export async function createCategory(
  db: Database.Database,
  data: CreateCategoryBody
): Promise<CategoryRow> {
  let { name_pt, name_es } = data;
  if (name_pt && !name_es) {
    name_es = await translateOrCopy(name_pt, 'pt');
  } else if (name_es && !name_pt) {
    name_pt = await translateOrCopy(name_es, 'es');
  }

  const result = db
    .prepare(
      `INSERT INTO report_categories (parent_category_id, name_pt, name_es, category_type, sort_order)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(data.parent_category_id ?? null, name_pt || '', name_es || '', data.category_type ?? 'check', data.sort_order ?? 0);

  return db
    .prepare('SELECT * FROM report_categories WHERE id = ?')
    .get(result.lastInsertRowid as number) as CategoryRow;
}

export async function updateCategory(
  db: Database.Database,
  id: number,
  data: UpdateCategoryBody
): Promise<CategoryRow | null> {
  const existing = db
    .prepare('SELECT * FROM report_categories WHERE id = ?')
    .get(id) as CategoryRow | undefined;
  if (!existing) return null;

  if (data.parent_category_id !== undefined && data.parent_category_id !== null) {
    if (data.parent_category_id === id || !db.prepare('SELECT id FROM report_categories WHERE id = ?').get(data.parent_category_id)) {
      throw Object.assign(new Error('Categoría padre no encontrada o inválida.'), { statusCode: 400 });
    }
  }

  let name_pt = data.name_pt;
  let name_es = data.name_es;

  if (name_pt !== undefined && name_es === undefined && !existing.name_es) {
    name_es = await translateOrCopy(name_pt, 'pt');
  } else if (name_es !== undefined && name_pt === undefined && !existing.name_pt) {
    name_pt = await translateOrCopy(name_es, 'es');
  }

  const updates: string[] = [];
  const params: unknown[] = [];

  if (name_pt !== undefined) {
    updates.push('name_pt = ?');
    params.push(name_pt);
  }
  if (name_es !== undefined) {
    updates.push('name_es = ?');
    params.push(name_es);
  }
  if (data.parent_category_id !== undefined) {
    updates.push('parent_category_id = ?');
    params.push(data.parent_category_id);
  }
  if (data.category_type !== undefined) {
    updates.push('category_type = ?');
    params.push(data.category_type);
  }
  if (data.sort_order !== undefined) {
    updates.push('sort_order = ?');
    params.push(data.sort_order);
  }
  if (data.is_active !== undefined) {
    updates.push('is_active = ?');
    params.push(data.is_active);
  }

  if (updates.length === 0) return existing as CategoryRow;

  params.push(id);
  db.prepare(`UPDATE report_categories SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  return db
    .prepare('SELECT * FROM report_categories WHERE id = ?')
    .get(id) as CategoryRow;
}

export function deleteCategory(db: Database.Database, id: number): boolean {
  const existing = db
    .prepare('SELECT id FROM report_categories WHERE id = ?')
    .get(id);
  if (!existing) return false;

  const deleteTasks = db.prepare('DELETE FROM report_tasks WHERE category_id = ?');
  const deleteCat = db.prepare('DELETE FROM report_categories WHERE id = ?');

  const execute = db.transaction(() => {
    deleteTasks.run(id);
    deleteCat.run(id);
  });

  try {
    execute();
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir a categoria pois ela ou suas tarefas possuem registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return true;
}

// ============================================================
// Tasks
// ============================================================

export function listTasks(db: Database.Database): TaskRow[] {
  return db
    .prepare(
      `SELECT rt.*, rc.category_type AS task_type, rc.name_pt AS category_name
       FROM report_tasks rt
       JOIN report_categories rc ON rt.category_id = rc.id
       ORDER BY rc.sort_order ASC, rt.id ASC`
    )
    .all() as (TaskRow & { category_name: string })[];
}

/**
 * The one projection a single task is read through: the returns of both mutations, and the read
 * `updateTask` answers a no-op PATCH with.
 *
 * `SELECT * FROM report_tasks` carries no `task_type` -- that field belongs to the CATEGORY and only
 * the JOIN to `report_categories` has it -- so a task read without this projection fits no declared
 * `TaskRow`. Reading one shape in one place is what makes `task_type` a fact of every task these
 * mutations return instead of a claim each call site makes on its own.
 *
 * `better-sqlite3` types `.get()` as untyped, so one cast is unavoidable, and keeping it here is the
 * point: one unchecked cast in one place, rather than one per call site.
 */
function selectTaskById(db: Database.Database, id: number): TaskRow | null {
  const row = db
    .prepare(
      `SELECT rt.*, rc.category_type AS task_type
       FROM report_tasks rt
       JOIN report_categories rc ON rt.category_id = rc.id
       WHERE rt.id = ?`
    )
    .get(id) as TaskRow | undefined;
  return row ?? null;
}

export async function createTask(
  db: Database.Database,
  data: CreateTaskBody,
  createdByUserId: number | null = null
): Promise<TaskRow> {
  const category = db.prepare('SELECT category_type FROM report_categories WHERE id = ?').get(data.category_id) as { category_type: string } | undefined;
  if (!category) {
    throw Object.assign(new Error('Categoria não encontrada.'), { statusCode: 400 });
  }
  if (category.category_type !== 'temperature' && data.temperature_readings !== 1) {
    throw Object.assign(new Error('Apenas tarefas de temperatura podem ter mais de uma leitura.'), { statusCode: 400 });
  }
  let { name_pt, name_es } = data;
  if (name_pt && !name_es) {
    name_es = await translateOrCopy(name_pt, 'pt');
  } else if (name_es && !name_pt) {
    name_pt = await translateOrCopy(name_es, 'es');
  }

  let result: Database.RunResult;
  try {
    result = db
      .prepare(
        `INSERT INTO report_tasks (category_id, name_pt, name_es, temperature_readings, created_by_user_id)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(data.category_id, name_pt || '', name_es || '', data.temperature_readings, createdByUserId);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Violação de restrição de banco de dados (ID de categoria inválido ou duplicado).'), { statusCode: 400 });
    }
    throw err;
  }

  // The INSERT above just wrote this row, and `category_id` references the category whose existence
  // was checked at the top, so the JOIN has a row to find: the `null` the helper's honest type
  // admits is asserted away here, one line below the write that guarantees it.
  return selectTaskById(db, result.lastInsertRowid as number)!;
}

export async function updateTask(
  db: Database.Database,
  id: number,
  data: UpdateTaskBody
): Promise<TaskRow | null> {
  // Typed as the columns this read supplies and this function reads. `SELECT *` here has no
  // `task_type`, so naming `TaskRow` would claim a field nothing could ever show is present.
  const existing = db
    .prepare('SELECT * FROM report_tasks WHERE id = ?')
    .get(id) as Pick<TaskRow, 'category_id' | 'temperature_readings' | 'name_pt' | 'name_es'> | undefined;
  if (!existing) return null;

  const categoryId = data.category_id ?? existing.category_id;
  const category = db.prepare('SELECT category_type FROM report_categories WHERE id = ?').get(categoryId) as { category_type: string } | undefined;
  if (!category) {
    throw Object.assign(new Error('Categoria não encontrada.'), { statusCode: 400 });
  }
  const temperatureReadings = data.temperature_readings ?? existing.temperature_readings;
  if (category.category_type !== 'temperature' && temperatureReadings !== 1) {
    throw Object.assign(new Error('Apenas tarefas de temperatura podem ter mais de uma leitura.'), { statusCode: 400 });
  }

  let name_pt = data.name_pt;
  let name_es = data.name_es;

  if (name_pt !== undefined && name_es === undefined && !existing.name_es) {
    name_es = await translateOrCopy(name_pt, 'pt');
  } else if (name_es !== undefined && name_pt === undefined && !existing.name_pt) {
    name_pt = await translateOrCopy(name_es, 'es');
  }

  const updates: string[] = [];
  const params: unknown[] = [];

  if (data.category_id !== undefined) {
    updates.push('category_id = ?');
    params.push(data.category_id);
  }
  if (name_pt !== undefined) {
    updates.push('name_pt = ?');
    params.push(name_pt);
  }
  if (name_es !== undefined) {
    updates.push('name_es = ?');
    params.push(name_es);
  }
  if (data.is_active !== undefined) {
    updates.push('is_active = ?');
    params.push(data.is_active);
  }
  if (data.temperature_readings !== undefined) {
    updates.push('temperature_readings = ?');
    params.push(data.temperature_readings);
  }

  // No assignment means no write, so the early return stays -- an UPDATE cannot be built from zero
  // assignments -- but it now answers the same projection as the path below it, instead of the
  // unjoined row this branch used to return with a cast over it.
  if (updates.length === 0) return selectTaskById(db, id);

  params.push(id);
  try {
    db.prepare(`UPDATE report_tasks SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Violação de restrição de banco de dados (ID de categoria inválido ou duplicado).'), { statusCode: 400 });
    }
    throw err;
  }

  return selectTaskById(db, id);
}

export function deleteTask(db: Database.Database, id: number): boolean {
  const existing = db
    .prepare('SELECT id FROM report_tasks WHERE id = ?')
    .get(id);
  if (!existing) return false;

  try {
    db.prepare('DELETE FROM report_tasks WHERE id = ?').run(id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir a tarefa pois ela possui registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return true;
}

// ============================================================
// Drivers
// ============================================================

const DRIVER_SELECT = `SELECT d.id, d.name, d.license_plate, d.phone, d.driver_type, d.is_active,
  d.created_by_user_id, d.created_at,
  (SELECT COUNT(*) FROM loading_schedules WHERE driver_id = d.id) AS history_loading_schedules
  FROM drivers d`;

type DriverDbRow = Omit<DriverRow, 'has_history' | 'history_counts'> & {
  history_loading_schedules: number;
};

function driverHistoryCountsOf(row: Pick<DriverDbRow, 'history_loading_schedules'>): DriverHistoryCounts {
  const loading_schedules = row.history_loading_schedules;
  return { loading_schedules, total: loading_schedules };
}

export function getDriverHistoryCounts(db: Database.Database, id: number): DriverHistoryCounts {
  const row = db
    .prepare('SELECT COUNT(*) AS loading_schedules FROM loading_schedules WHERE driver_id = ?')
    .get(id) as { loading_schedules: number };
  return { loading_schedules: row.loading_schedules, total: row.loading_schedules };
}

function toDriverRow(row: DriverDbRow): DriverRow {
  const { history_loading_schedules, ...rest } = row;
  const history_counts = driverHistoryCountsOf(row);
  return { ...rest, has_history: history_counts.total > 0, history_counts };
}

function getDriver(db: Database.Database, id: number): DriverRow {
  return toDriverRow(db.prepare(`${DRIVER_SELECT} WHERE d.id = ?`).get(id) as DriverDbRow);
}

export function listDrivers(db: Database.Database): DriverRow[] {
  return (db.prepare(`${DRIVER_SELECT} ORDER BY d.name ASC`).all() as DriverDbRow[]).map(toDriverRow);
}

/**
 * Un motorista de la casa no lleva teléfono: no lo necesita, y el formulario de las dos apps no lo deja escribir.
 *
 * El error es propio para que la ruta pueda contestar 400 con un código y no con una frase que el cliente tenga que
 * adivinar.
 */
export class DriverPhoneNotAllowedError extends Error {
  readonly code = 'ADMIN_DRIVER_PHONE_NOT_ALLOWED';

  constructor() {
    super('Um motorista da casa não tem celular: deixe o campo vazio.');
  }
}

/** Un teléfono con algo además de espacios es un teléfono que alguien quiso guardar. */
function hasPhone(phone: string | null | undefined): boolean {
  return typeof phone === 'string' && phone.trim() !== '';
}

export function createDriver(
  db: Database.Database,
  data: CreateDriverBody,
  createdByUserId: number | null = null
): DriverRow {
  const driverType = data.driver_type ?? 'fletero';
  if (driverType === 'casa' && hasPhone(data.phone)) throw new DriverPhoneNotAllowedError();
  const result = db
    .prepare(
      `INSERT INTO drivers (name, license_plate, phone, driver_type, created_by_user_id)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      data.name,
      data.license_plate ?? null,
      // La casa nunca guarda un teléfono: si ya había uno guardado, este guardado lo deja en null.
      driverType === 'casa' ? null : data.phone ?? null,
      driverType,
      createdByUserId
    );

  return getDriver(db, result.lastInsertRowid as number);
}

export function updateDriver(
  db: Database.Database,
  id: number,
  data: UpdateDriverBody
): DriverRow | null {
  const existing = db
    .prepare('SELECT * FROM drivers WHERE id = ?')
    .get(id) as DriverRow | undefined;
  if (!existing) return null;

  const updates: string[] = [];
  const params: unknown[] = [];

  if (data.name !== undefined) {
    updates.push('name = ?');
    params.push(data.name);
  }
  if (data.license_plate !== undefined) {
    updates.push('license_plate = ?');
    params.push(data.license_plate);
  }
  // El tipo que queda después de este guardado decide si el teléfono tiene sentido.
  const driverType = data.driver_type ?? existing.driver_type;
  if (driverType === 'casa' && hasPhone(data.phone)) throw new DriverPhoneNotAllowedError();

  // `null` is a value here and `undefined` is not: an operator who clears the field is removing the
  // number, and one who never touched it must leave whatever is stored alone. Un motorista de la casa sí se vacía
  // siempre: el que ya tenía un número guardado lo pierde en el primer guardado, que es lo acordado.
  if (driverType === 'casa') {
    updates.push('phone = ?');
    params.push(null);
  } else if (data.phone !== undefined) {
    updates.push('phone = ?');
    params.push(data.phone);
  }
  if (data.driver_type !== undefined) {
    updates.push('driver_type = ?');
    params.push(data.driver_type);
  }
  if (data.is_active !== undefined) {
    updates.push('is_active = ?');
    params.push(data.is_active);
  }

  if (updates.length === 0) return getDriver(db, id);

  params.push(id);
  db.prepare(`UPDATE drivers SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  return getDriver(db, id);
}

/**
 * Exclusión de un motorista, con la regla de roles de Wilkin (30/12/2026): un fletero lo puede
 * excluir cualquier rol que opera el panel; uno de la casa, solo un Administrador. La regla vive
 * aquí, en el servidor, y las apps solo la reflejan. Devuelve `false` si el motorista no existe.
 *
 * Los cronogramas (`loading_schedules.driver_id`) son historia y bloquean la exclusión con
 * `DRIVER_HAS_HISTORY` y los conteos por tipo, en la misma forma que `USER_HAS_HISTORY` en la
 * exclusión de trabajadores: borrar el motorista dejaría los cronogramas sin nombre. Sin historia,
 * el DELETE es limpio: ninguna otra tabla referencia a `drivers`.
 */
export function deleteDriver(
  db: Database.Database,
  id: number,
  actorRole: string | undefined
): boolean {
  const existing = db
    .prepare('SELECT id, driver_type FROM drivers WHERE id = ?')
    .get(id) as { id: number; driver_type: 'casa' | 'fletero' } | undefined;
  if (!existing) return false;

  if (existing.driver_type === 'casa' && actorRole !== 'Administrador') {
    throw Object.assign(
      new Error('Apenas um administrador pode excluir um motorista da casa.'),
      { statusCode: 403, code: 'DRIVER_CASA_ADMIN_ONLY' }
    );
  }

  const historyCounts = getDriverHistoryCounts(db, id);
  if (historyCounts.total > 0) {
    throw Object.assign(
      new Error('Não é possível excluir o motorista pois ele possui cronogramas de carregamento.'),
      { statusCode: 400, code: 'DRIVER_HAS_HISTORY', historyCounts }
    );
  }

  try {
    db.prepare('DELETE FROM drivers WHERE id = ?').run(id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir o motorista pois ele possui registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return true;
}

// ============================================================
// Vehicles
// ============================================================

export function listVehicles(db: Database.Database): VehicleRow[] {
  return db
    .prepare('SELECT * FROM vehicles ORDER BY description ASC')
    .all() as VehicleRow[];
}

export function createVehicle(
  db: Database.Database,
  data: CreateVehicleBody
): VehicleRow {
  const result = db
    .prepare(
      `INSERT INTO vehicles (description, license_plate)
       VALUES (?, ?)`
    )
    .run(data.description, data.license_plate);

  return db
    .prepare('SELECT * FROM vehicles WHERE id = ?')
    .get(result.lastInsertRowid as number) as VehicleRow;
}

export function updateVehicle(
  db: Database.Database,
  id: number,
  data: UpdateVehicleBody
): VehicleRow | null {
  const existing = db
    .prepare('SELECT * FROM vehicles WHERE id = ?')
    .get(id) as VehicleRow | undefined;
  if (!existing) return null;

  const updates: string[] = [];
  const params: unknown[] = [];

  if (data.description !== undefined) {
    updates.push('description = ?');
    params.push(data.description);
  }
  if (data.license_plate !== undefined) {
    updates.push('license_plate = ?');
    params.push(data.license_plate);
  }
  if (data.is_active !== undefined) {
    updates.push('is_active = ?');
    params.push(data.is_active);
  }

  if (updates.length === 0) return existing as VehicleRow;

  params.push(id);
  db.prepare(`UPDATE vehicles SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  return db
    .prepare('SELECT * FROM vehicles WHERE id = ?')
    .get(id) as VehicleRow;
}

export function deleteVehicle(db: Database.Database, id: number): boolean {
  const existing = db
    .prepare('SELECT id FROM vehicles WHERE id = ?')
    .get(id);
  if (!existing) return false;

  try {
    db.prepare('DELETE FROM vehicles WHERE id = ?').run(id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir o veículo pois ele possui registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return true;
}

// ============================================================
// Time Slots
// ============================================================

export function getTimeSlots(db: Database.Database): string[] {
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = 'loading_time_slots'`)
    .get() as { value: string } | undefined;

  if (!row) return DEFAULT_TIME_SLOTS;

  try {
    const parsed = JSON.parse(row.value);
    if (Array.isArray(parsed)) return parsed as string[];
  } catch {
    // fall through
  }

  return DEFAULT_TIME_SLOTS;
}

export function updateTimeSlots(
  db: Database.Database,
  data: UpdateTimeSlotsBody
): string[] {
  const json = JSON.stringify(data.time_slots);

  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('loading_time_slots', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(json);

  return data.time_slots;
}

// ============================================================
// Users
// ============================================================

const USER_SELECT = `SELECT u.id, u.username, u.display_name, u.role_id, r.name AS role_name, u.is_active,
  u.must_change_password,
  EXISTS (SELECT 1 FROM aero_integration_settings v WHERE v.user_id = u.id AND v.password_ciphertext <> '') AS erp_credential_configured,
  u.created_at,
  (SELECT COUNT(*) FROM reports WHERE user_id = u.id) AS history_reports,
  (SELECT COUNT(*) FROM massa_launches WHERE user_id = u.id) AS history_massa_launches,
  (SELECT COUNT(*) FROM salida_movements WHERE user_id = u.id) AS history_salida_movements
  FROM users u JOIN roles r ON u.role_id = r.id`;

export interface UserHistoryCounts {
  reports: number;
  massa_launches: number;
  salida_movements: number;
  total: number;
}

type UserDbRow = Omit<UserRow, 'must_change_password' | 'erp_credential_configured' | 'has_history' | 'history_counts'> & {
  must_change_password: number;
  erp_credential_configured: number;
  history_reports: number;
  history_massa_launches: number;
  history_salida_movements: number;
};

function historyCountsOf(row: Pick<UserDbRow, 'history_reports' | 'history_massa_launches' | 'history_salida_movements'>): UserHistoryCounts {
  const reports = row.history_reports;
  const massa_launches = row.history_massa_launches;
  const salida_movements = row.history_salida_movements;
  return { reports, massa_launches, salida_movements, total: reports + massa_launches + salida_movements };
}

export function getUserHistoryCounts(db: Database.Database, id: number): UserHistoryCounts {
  const row = db.prepare(
    `SELECT (SELECT COUNT(*) FROM reports WHERE user_id = ?) AS reports,
            (SELECT COUNT(*) FROM massa_launches WHERE user_id = ?) AS massa_launches,
            (SELECT COUNT(*) FROM salida_movements WHERE user_id = ?) AS salida_movements`,
  ).get(id, id, id) as { reports: number; massa_launches: number; salida_movements: number };
  return { ...row, total: row.reports + row.massa_launches + row.salida_movements };
}

function toUserRow(row: UserDbRow): UserRow {
  const { history_reports, history_massa_launches, history_salida_movements, ...rest } = row;
  const history_counts = historyCountsOf(row);
  return {
    ...rest,
    must_change_password: row.must_change_password !== 0,
    erp_credential_configured: row.erp_credential_configured !== 0,
    has_history: history_counts.total > 0,
    history_counts,
  };
}

function getUser(db: Database.Database, id: number): UserRow {
  return toUserRow(db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id) as UserDbRow);
}

function assertUsernameAvailable(username: string): void {
  if (normalizeUsername(username) === 'invitado') {
    throw Object.assign(new Error('El nombre de usuario invitado está reservado y no puede reutilizarse.'), { statusCode: 400 });
  }
}

export function listUsers(db: Database.Database): UserRow[] {
  return (db.prepare(`${USER_SELECT} ORDER BY u.display_name ASC`).all() as UserDbRow[]).map(toUserRow);
}

export interface UserCredentialResult {
  user: UserRow;
  temporaryPassword?: string;
}

export function createUser(db: Database.Database, data: CreateUserBody): UserCredentialResult {
  assertUsernameAvailable(data.username);
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = bcrypt.hashSync(temporaryPassword, 10);
  let result: Database.RunResult;
  try {
    result = db.prepare(
      `INSERT INTO users (username, password_hash, display_name, role_id, is_active, must_change_password)
       VALUES (?, ?, ?, ?, 1, 1)`
    ).run(data.username, passwordHash, data.display_name, data.role_id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Violação de restrição de banco de dados (Nome de usuário já existe ou role_id inválido).'), { statusCode: 400 });
    }
    throw err;
  }
  return { user: getUser(db, result.lastInsertRowid as number), temporaryPassword };
}

export function updateUser(
  db: Database.Database,
  id: number,
  data: UpdateUserBody,
  actorId?: number
): UserCredentialResult | null {
  const resetRequested = data.password !== undefined;
  if (resetRequested && actorId === id) {
    throw Object.assign(new Error('Cambiá tu propia contraseña desde tu perfil, con la contraseña actual.'), { statusCode: 400 });
  }
  if (data.username !== undefined) assertUsernameAvailable(data.username);
  const temporaryPassword = resetRequested ? generateTemporaryPassword() : undefined;
  const passwordHash = temporaryPassword === undefined ? undefined : bcrypt.hashSync(temporaryPassword, 10);

  try {
    return db.transaction((): UserCredentialResult | null => {
      const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as (UserDbRow & { password_hash: string; security_version: number }) | undefined;
      if (!existing) return null;

      const effective =
        (data.username !== undefined && data.username !== existing.username) ||
        passwordHash !== undefined ||
        (data.role_id !== undefined && data.role_id !== existing.role_id) ||
        (data.is_active !== undefined && data.is_active !== existing.is_active);

      const updates: string[] = [];
      const params: unknown[] = [];
      if (data.username !== undefined) { updates.push('username = ?'); params.push(data.username); }
      if (passwordHash !== undefined) {
        updates.push('password_hash = ?', 'must_change_password = 1');
        params.push(passwordHash);
      }
      if (data.display_name !== undefined) { updates.push('display_name = ?'); params.push(data.display_name); }
      if (data.role_id !== undefined) { updates.push('role_id = ?'); params.push(data.role_id); }
      if (data.is_active !== undefined) { updates.push('is_active = ?'); params.push(data.is_active); }

      if (updates.length > 0) {
        if (effective) updates.push('security_version = security_version + 1');
        updates.push("updated_at = datetime('now')");
        params.push(id);
        db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
        if (effective) revokeUserSessions(db, id);
      }
      return { user: getUser(db, id), temporaryPassword };
    }).immediate();
  } catch (err: any) {
    if (err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY')) {
      throw Object.assign(new Error('Violação de restrição de banco de dados (Nome de usuário já existe ou role_id inválido).'), { statusCode: 400 });
    }
    throw err;
  }
}

export function resetUserPassword(db: Database.Database, id: number, actorId: number): UserCredentialResult | null {
  if (actorId === id) {
    throw Object.assign(new Error('Cambiá tu propia contraseña desde tu perfil, con la contraseña actual.'), { statusCode: 400 });
  }
  return updateUser(db, id, { password: 'reset-requested' }, actorId);
}

export function deleteUser(db: Database.Database, id: number): boolean {
  const existing = db
    .prepare('SELECT id, username FROM users WHERE id = ?')
    .get(id) as { id: number; username: string } | undefined;
  if (!existing) return false;

  // La historia operativa (reports, lanzamientos de massas, movimientos de
  // salida) es del trabajador y bloquea la exclusión: borrarla destruiría el
  // registro de planta. La ruta traduce este error a
  // `400 { error, code: 'USER_HAS_HISTORY', history_counts }`.
  const historyCounts = getUserHistoryCounts(db, id);
  if (historyCounts.total > 0) {
    throw Object.assign(
      new Error('Não é possível excluir o usuário pois ele possui histórico operacional (reports, lançamentos de massas ou movimentos de saída).'),
      { statusCode: 400, code: 'USER_HAS_HISTORY', historyCounts },
    );
  }

  try {
    const deleteTransaction = db.transaction((userId: number) => {
      clearUserEphemeralReferences(db, userId);      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });

    deleteTransaction(id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir o usuário pois ele possui registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return true;
}

/**
 * Todo lo que la exclusión de una cuenta hace con las referencias del
 * usuario fuera de la historia operativa, compartido por la exclusión
 * normal y la definitiva: las referencias que se conservan pierden el
 * autor (autor a NULL) y las efímeras se borran. Debe llamarse dentro de
 * la transacción de la exclusión; el `DELETE FROM users` queda en cada
 * camino porque la definitiva antes tiene que anonimizar la historia.
 */
function clearUserEphemeralReferences(db: Database.Database, userId: number): void {
  // Referencias que se conservan anulando el autor.
  db.prepare('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?').run(userId);
  db.prepare('UPDATE loading_schedules SET user_id = NULL WHERE user_id = ?').run(userId);
  db.prepare('UPDATE report_tasks SET created_by_user_id = NULL WHERE created_by_user_id = ?').run(userId);
  db.prepare('UPDATE drivers SET created_by_user_id = NULL WHERE created_by_user_id = ?').run(userId);
  // Procedencia del espejo ERP y conteos: la fila se conserva, sin dueño
  // (columnas nullable desde la revisión 29).
  db.prepare('UPDATE aero_movement_snapshots SET user_id = NULL WHERE user_id = ?').run(userId);
  db.prepare('UPDATE aero_dispatch_units SET user_id = NULL WHERE user_id = ?').run(userId);
  db.prepare('UPDATE stock_counts SET user_id = NULL WHERE user_id = ?').run(userId);
  // Efímeras del usuario: avisos, claves de idempotencia, claims de
  // despacho e intentos de lectura no sobreviven a la cuenta.
  db.prepare('DELETE FROM user_notifications WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM idempotency_keys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM massa_launch_dispatches WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM salida_movement_dispatches WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM aero_movement_read_attempts WHERE user_id = ?').run(userId);
}

export interface DefinitiveDeleteResult {
  history_counts: UserHistoryCounts;
  removed_user_name: string;
}

/**
 * Exclusión definitiva con anonimización (decisión de Wilkin del
 * 30/12/2026): solo para trabajadores DESACTIVADOS. La cuenta desaparece
 * por completo (con la misma limpieza de efímeras de la exclusión normal)
 * y la historia operativa se conserva intacta — importes, fechas y estado
 * de conciliación no cambian — con la autoría convertida en instantánea:
 * `user_name_snapshot = display_name` y `user_id = NULL` (columnas de la
 * revisión 30). Todo en una transacción, y los conteos de historia se
 * calculan ANTES de tocar nada, porque son los que la confirmación y la
 * auditoría declaran.
 *
 * Devuelve null si el usuario no existe. Un usuario activo se rechaza con
 * `400 { code: 'USER_MUST_BE_DEACTIVATED' }`: primero hay que desactivarlo.
 * Un desactivado sin historia también funciona por esta vía (conteos a
 * cero), aunque la UI le ofrece la exclusión normal.
 */
export function deleteUserDefinitive(db: Database.Database, id: number): DefinitiveDeleteResult | null {
  const existing = db
    .prepare('SELECT id, display_name, is_active FROM users WHERE id = ?')
    .get(id) as { id: number; display_name: string; is_active: number } | undefined;
  if (!existing) return null;

  if (existing.is_active === 1) {
    throw Object.assign(
      new Error('Não é possível excluir definitivamente um usuário ativo. Desative o usuário antes da exclusão definitiva.'),
      { statusCode: 400, code: 'USER_MUST_BE_DEACTIVATED' },
    );
  }

  const historyCounts = getUserHistoryCounts(db, id);

  try {
    const deleteTransaction = db.transaction((userId: number) => {
      // La historia se conserva: solo cambia la autoría, a la instantánea
      // del nombre, antes de que la cuenta desaparezca.
      for (const table of ['reports', 'massa_launches', 'salida_movements'] as const) {
        db.prepare(`UPDATE ${table} SET user_name_snapshot = ?, user_id = NULL WHERE user_id = ?`)
          .run(existing.display_name, userId);
      }
      clearUserEphemeralReferences(db, userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });

    deleteTransaction(id);
  } catch (err: any) {
    if (err && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      throw Object.assign(new Error('Não é possível excluir o usuário pois ele possui registros relacionados.'), { statusCode: 400 });
    }
    throw err;
  }
  return { history_counts: historyCounts, removed_user_name: existing.display_name };
}
