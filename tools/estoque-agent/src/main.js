#!/usr/bin/env node
/**
 * El agente in situ de estoque — punto de entrada.
 *
 * Uso: node src/main.js --once
 * La tarea programada lo lanza cada 5 minutos en horario de planta con --once: un proceso por
 * ciclo, sin demonio ni estado entre pasadas. Si el ciclo falla, el proceso sale con código 1 y
 * no deja nada escrito: ni filas, ni marcas, ni reintentos pendientes.
 *
 * ⚠ NO INSTALAR todavía: la autenticación contra Firebird está en pausa (ver config.js) y la
 * instalación en la PC de la empresa queda para cuando la investigación de acceso concluya.
 */
import { loadConfig } from './config.js';
import { createFirebirdReader } from './firebird.js';
import { runCycle } from './agent.js';

const config = loadConfig();
const reader = await createFirebirdReader(config.firebird);
try {
  await runCycle(config, reader);
} catch (error) {
  console.error(`ciclo de estoque fallido: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
