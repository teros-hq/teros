# Cassettes LLM — replay determinista (`@llm`)

`llm.json` contiene las respuestas LLM (Kimi/Fireworks) **grabadas** que el job E2E reproduce en
CI vía `TEROS_LLM_REPLAY` (un `MockLLMAdapter`, ver `packages/core/src/testing/LLMRecorder.ts`).
El mock NO llama al provider real → los specs `@llm` corren **deterministas, sin API key, sin
coste, sin flakiness**. En CI basta una API key **dummy** (el provider `teros` se resuelve, pero el
mock ignora el valor); el job E2E la escribe solo.

El matching es por la **clave de replay** (`replayKey` en `LLMRecorder.ts`): la conversación tal como
la escribieron el usuario y el agente (rol, texto, llamadas a tools con su input), sin el `systemPrompt`,
sin el catálogo de tools y sin las partes sintéticas (el `[Current Context]` con canal y hora). En el
texto que queda, los tokens volátiles se normalizan: IDs con prefijo (`ch_…`, `task_…`), fechas y horas,
y el origen de las URLs (el servidor donde se grabó vs `http://localhost:3000`). Así un cambio de
`tools.json`, del prompt de sistema o del orden de la suite (que desplaza los `channelId` sembrados) no
invalida las cassettes. Si dos cassettes dan la misma clave, gana la grabada más tarde.
Si el input cambia, el replay **lanza** (no devuelve una cassette equivocada en silencio). Cada evento
guarda su `delay` real → el replay reproduce el ritmo (necesario para el botón Stop); el
`MockLLMAdapter` respeta `options.signal` para reproducir la cancelación.

**La cassette del Stop test ("Cuenta del 1 al 40 despacio") es SINTÉTICA**: al grabarla, el propio
test corta el turno → el `RecordingLLMAdapter` capturaba 0 eventos (inútil para reproducir un turno
en curso). Se sustituyó por un turno que cuenta 1..40 (81 eventos con delay) para que dure lo
suficiente, aparezca el StopButton y el test lo cancele. Verifica el MECANISMO del Stop (aparece +
cancela), no el contenido del LLM. Al re-grabar, re-inyectar esta cassette (no se graba sola).

## Re-grabar (cuando cambian los prompts o los specs `@llm`)

En local, con el stack containerizado + una key Fireworks **real**:

1. Key real en `.secrets-ci/system/fireworks.json`: `{"apiKey":"fw_..."}` (restaurar la dummy al final).
2. Override de grabación (`TEROS_LLM_RECORD` > `TEROS_LLM_REPLAY`). El determinismo
   (`TEROS_DETERMINISTIC`/`SEED`/`EPOCH`) ya viene de `docker-compose.e2e.yml`, así que record y replay
   comparten el MISMO contexto → el hash grabado == el que computa el replay:
   ```yaml
   # /tmp/dc-record.yml — paths absolutos para que el volumen persista al host
   services:
     backend:
       environment:
         TEROS_LLM_RECORD: /app/scripts/playwright-smoke/recordings/llm.json
       volumes:
         - /ABS/PATH/scripts/playwright-smoke/recordings:/app/scripts/playwright-smoke/recordings
   ```
3. `docker compose -f docker-compose.test.yml -f docker-compose.e2e.yml -f /tmp/dc-record.yml up -d --build`
4. `bun run src/scripts/sync-mcas.ts` + `sync-models.ts` + `node scripts/playwright-smoke/seed.mjs`.
5. **Graba con la SUITE COMPLETA — NO `--grep "@llm"`**:
   `docker compose ... exec -T -w /app browser yarn smoke` → graba a `llm.json`.
6. **Re-inyectar a mano** la cassette sintética del Stop test (no se graba sola, ver arriba):
   `python3` que busca el cassette cuyo último user-message contiene `"Cuenta del 1 al 40"` y le
   sustituye `events` por los 81 sintéticos (1..40) + `response.content` por el texto del contador.
7. Restaurar la key dummy en `.secrets-ci` y commitear el `llm.json` actualizado.

> **Contrato (throw-on-miss):** el match por clave de replay es EXACTO. Si cambia lo que el usuario o
> el agente dicen en una conversación (el texto de un spec, el prompt de una llamada interna como la carta
> de bienvenida), el replay **lanza** con la clave esperada y las disponibles: toca regrabar. No hay
> fallback que devuelva la cassette de otra conversación.
