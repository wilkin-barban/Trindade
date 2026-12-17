# Guarda F3: componer un supervisor hermético

Este paquete ofrece un runtime de supervisión modular y llamable. **No es un
lanzador operativo de emulador ni una guarda conectada a la CLI**. La operación hermética
viene de las dependencias de prueba inyectadas, no de ajustes de runtime seguros por defecto.
Lee los fixtures de integración antes de componer una corrida.

## Camino rápido

Desde la raíz del repositorio, los puntos de entrada de prueba hermética son:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest scripts.f3_guard.tests.test_runtime
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover -s scripts/f3_guard/tests -p 'test_*.py'
```

W2 observó 7 pruebas focalizadas y 539 de regresión en verde. Son resultados históricos de W2,
**no pruebas vueltas a correr para la documentación de W3**. Empieza por
[test_runtime.py](tests/test_runtime.py) para la receta de composición y sus
trampas de frontera; aquí no se ofrece ningún ejemplo contra un host real.

La [CLI](cli.py) existente solo admite comprobación sin red y versión (más la ayuda):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -B -m scripts.f3_guard.cli --check-offline
PYTHONDONTWRITEBYTECODE=1 python3 -B -m scripts.f3_guard.cli --version
```

La comprobación sin red imprime constantes del contrato. No invoca `run_guard`,
no lanza un emulador, no contacta ADB ni valida una corrida real de supervisión. Ver
[test_cli.py](tests/test_cli.py). No existen banderas de runtime ni un contrato de entrada nuevo.

## API llamable

El [código del runtime](runtime.py) exporta esta firma (declaración, no una receta):

```python
run_guard(
    engine: SupervisorEngine,
    target: ProcessIdentity,
    controller: ProcessController,
    state_sink: Dict[str, Any],
    *,
    cleanup_probe: Optional[Callable[[], Any]] = None,
    grace_seconds: float = DEFAULT_GRACE_SEC,
    termination_poll_interval: float = 0.5,
    pacing_interval: Optional[float] = None,
    sleeper: Optional[Callable[[float], None]] = None,
) -> LifecycleState
```

`DEFAULT_GRACE_SEC` es 20.0 segundos en [sigterm.py](sigterm.py).
Quien llama aporta el motor, el objetivo, el controlador y el sumidero mutable; no hay
fábrica de runtime ni lanzador implícito. Usa los objetos objetivo y controlador del motor
para reclamos de terminación coherentes; el rastreador de reclamos comprueba la identidad.

| Entrada | Significado |
|-------|---------|
| `pacing_interval` | Espaciado de la rejilla del planificador; `None` usa el `_poll_interval` del motor (respaldo 0.5). |
| `termination_poll_interval` | Cadencia de sondeo de la terminación de respaldo del runner, no el ritmo de la rejilla. |
| `grace_seconds` | Gracia de la terminación de respaldo del runner; no reconfigura el motor. |
| `cleanup_probe` | Gancho opcional de limpieza en el finally del runner; separado del desmontaje de sondas del motor. |
| `sleeper` | Función de espera del planificador; `None` elige el `time.sleep` real. |

El [planificador](scheduler.py) recibe el objeto `_clock` exacto del motor. Un
reloj ausente o inutilizable levanta `ValueError`, sin respaldo de reloj real en
`run_guard`. Un reloj en conflicto o un intervalo de rejilla no finito o no positivo
levanta `ValueError`; un sleeper no llamable levanta `TypeError`. Los fallos de construcción
ocurren antes del runner protegido y no rellenan el sumidero.

La terminación del motor usa su propio `grace_sec` y su `poll_interval`.
Cambiar el ritmo del runtime o el sondeo de respaldo no cambia esos ajustes.

## Retorno, diagnósticos y excepciones

El [runner protegido](runner.py) ignora el retorno del cuerpo y devuelve el
`state_sink["state"]` final como `LifecycleState` (respaldo `ERROR`). Escribe
`primary_state`, `termination_state`, `state` y `termination_detail`.
Los fallos de limpieza pueden dejar `state` en ERROR mientras el estado de terminación sigue
STOPPED. El sumidero es un diccionario de diagnóstico en memoria, no un registro serializado
ni una correspondencia de códigos de salida; su ciclo de vida es de quien llama.

Una excepción del cuerpo capturada se conserva como `body_exception` con `stop_reason`.
Las excepciones ordinarias se convierten en ERROR en vez de volver a levantarse desde el runner.
`KeyboardInterrupt` y `SystemExit` del cuerpo se vuelven a levantar por identidad tras la limpieza,
por delante de las interrupciones de limpieza; sin interrupción del cuerpo, una de limpieza
puede propagarse. Los diagnósticos de fallo de sonda y controlador y las causas secundarias
quedan en el sumidero. Ver [test_runner.py](tests/test_runner.py) para la precedencia.

## Composición, custodia y limpieza

1. Quien llama compone [SupervisorEngine](engine.py) y sus dependencias de sonda.
2. `run_guard` construye el planificador de reloj compartido y pasa `scheduler.run`
   al runner protegido con el mismo motor y sumidero.
3. Durante la terminación del motor, [EngineTerminationHelper](engine_termination.py)
   registra un intento, desmonta las sondas, invoca `safe_sigterm`, limpia la
   vinculación del controlador y sella el resultado.
4. El finally del runner ejecuta su gancho de sonda opcional y después reclama el intento del motor.
   Un resultado STOPPED completo y sin errores se reutiliza; NOT_ATTEMPTED
   permite el `safe_sigterm` de respaldo; los reclamos inválidos o fallidos dan ERROR.
5. El finally del runner también invoca la limpieza de la vinculación del controlador.

Así, el motor y el runner pueden llamar cada uno a `cleanup_bound_pidfd()`; dos llamadas
no son dos cierres. [PidfdBindingHelper](pidfd_binding.py) limpia la vinculación antes de
cerrar un fd no consumido y hace idempotente la limpieza repetida. Las pruebas del ayudante
[test_pidfd_binding.py](tests/test_pidfd_binding.py) usan un cierre simulado;
el controlador simulado de W2 prueba las llamadas, no la liberación real de recursos.

El [lanzador](launcher.py) está separado de `run_guard`. Su
[pipeline](launcher_pipeline.py) expone la custodia; [transfer](launcher_transfer.py)
puede vincular un pidfd anclado al controlador y limpiar la custodia pendiente del fd
conservando el manejador del hijo. El ensamblado padre es dueño de la limpieza pendiente de hijo y fd
y del ciclo de vida de un solo uso. W2 entrega la identidad exitosa y el mismo
controlador al motor; el reintento conserva la custodia sin un segundo spawn.
Esto no es una API para adoptar un proceso arbitrario que ya esté corriendo.

## Fixtures herméticos frente a valores por defecto reales

Los [fixtures W1/W2](tests/test_runtime.py) usan `FakeClock`, un controlador simulado inyectado,
transporte y manejadores de adaptador falsos y un sleeper que avanza el tiempo falso.
Las fronteras `safe_sigterm` del motor y el runner se simulan según corresponda; W2 atrapa las
llamadas prohibidas y afirma que sus contadores quedan en cero.

Los valores por defecto reales son otros: el motor elige `SystemClock` cuando no se aporta reloj;
la espera del planificador es real; [AdbProbeAdapter](adb_adapter.py) usa por defecto
`SubprocessProbeHandle`; las operaciones de `ProcessController` tocan procfs,
pidfds, señales y reaping. El lanzador usa por defecto un controlador real, pero
no tiene spawner de emulador implícito. El runtime no impone dependencias falsas
ni exige que las reales sean optativas. No trates esta API como una caja de arena.

## Evidencia y trabajo restante

W1 ejercita una parada por TTL real de motor, planificador y runner con dependencias falsas.
W2 añade composición real de lanzador, admisión, pipeline y transferencia con un hijo preconstruido
aportado por un **ayudante de spawn falso**, no adopción nativa ni spawn real.
Su camino TTL STOPPED no establece todos los caminos de fallo de salud y preparación.
Ninguna unidad valida pidfd/waitpid real, ADB, comportamiento del kernel ni un emulador.

El [registro activo](../../odd/tasks/guard-probe-eval.md) recoge el cierre de W1 y el
commit local de W2 `18e572bce0b4abd3d265052b1193b3d06b5e1277` (270 ALL), incluida la
evidencia funcional y las desviaciones de procedimiento. Las comprobaciones funcionales en verde
no son un PASS de verificación global; la cuarentena anterior sigue sin resolverse.
La documentación de W3 quedó en el commit local `e5a2346`; esto no es una aprobación global del
runtime. La guarda sigue incompleta; U (evidencia de dispositivo y UX) y C
(consolidación y bloqueos)
siguen pendientes en [la consolidación principal](../../odd/tasks/main-consolidation.md).
