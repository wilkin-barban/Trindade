# Aviso de envío al ERP

El envío puede esperar hasta 180 s (25 s más 10 s por ítem) sin progreso visible; el botón deshabilitado no indica si terminó, falló o sigue esperando. En Masas la confirmación local aparece después del viaje al ERP.
Base: cliente Android, lanzamientos de Masas y Salida / Bajas, y lógica compartida en `aero`.

## Specs

1. **S1:** «enviando al ERP… 12s» — texto persistente con segundos transcurridos mientras el envío corre.
2. **S2:** a los 15 s, aviso de que el ERP demora, con opción de cancelar; cancelar no pierde la fila ni la cola.
3. **S3:** el guardado local se anuncia antes del veredicto del ERP.

## Tasks

- [x] S1: implementar y probar el flujo compartido de segundos, cancelable con su corrutina.
- [x] S2: implementar y probar el umbral compartido de 15 s.
- [ ] S1: mostrar progreso persistente en ambos botones de lanzamiento.
- [ ] S2: ofrecer aviso y cancelación segura en ambos lanzamientos, preservando fila y cola.
- [ ] S3: anunciar el guardado local antes del veredicto ERP en ambos lanzamientos.
- [ ] S1, S2, S3: verificar los flujos completos y la actualización del APK existente sin crear otra release.

## Log

- **L1:** «Puedes aplicar las 3 capas, en ambos botones de lanzamiento, el del módulo Lanzamiento de masas y Salida / Bajas, además no quiero otra release, sustitulle el apk del release por el remediado, pero que los celulares vean la actualización».
