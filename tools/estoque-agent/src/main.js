#!/usr/bin/env node
/**
 * El agente in situ de estoque — punto de entrada.
 *
 * Uso: node src/main.js --once
 * La tarea programada lo lanza cada 5 minutos en horario de planta con --once: un proceso por
 * ciclo, sin demonio ni estado entre pasadas. Si el ciclo falla, el proceso sale con código 1 y
 * no deja nada escrito: ni filas, ni marcas, ni reintentos pendientes.
 *
 * ⚠ NO INSTALAR todavía fuera de la sesión de activación: la autenticación ya tiene vía
 * (FB_PASSWORD_ENC, ver config.js y PATCHES.md), pero la instalación en la PC de la empresa
 * y la primera pasada se hacen con el ERP encendido, siguiendo el runbook de activación.
 */
import { loadConfig } from './config.js';
import { createFirebirdReader } from './firebird.js';
import { runCycle } from './agent.js';

const config = loadConfig();
const reader = await createFirebirdReader(config.firebird);
// El instrumento de medición de la pasada: una línea por fase, para decidir la cadencia
// con cifras en la primera pasada real (el límite de la tarea programada son 4 minutos).
const logPhase = (phase, ms, detail) => {
  const queries = detail && typeof detail.consultas === 'number' ? ` (${detail.consultas} consultas)` : '';
  console.log(`[tiempos] ${phase}: ${ms.toFixed(0)} ms${queries}`);
};
try {
  await runCycle(config, reader, { onPhase: logPhase });
} catch (error) {
  console.error(`ciclo de estoque fallido: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
