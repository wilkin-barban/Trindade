#!/usr/bin/env python3
"""Un despacho manual firma y deja el APK como artefacto, sin tocar el canal interno.

El workflow declaraba el despacho como «reemplazo interno» y, sin embargo, el job `channel` no tenía condición:
corría también en `workflow_dispatch` y reemplazaba los tres assets de la release `internal`, que es la que leen
los teléfonos. Este test fija las dos mitades: el ensayo no publica, y la ruta normal sigue publicando.
"""
import pathlib
import re
import sys

WORKFLOW = pathlib.Path(".github/workflows/android-release.yml")


def section(text: str, job: str) -> str:
    match = re.search(rf"^  {job}:\n(.*?)(?=^  [a-z-]+:\n|\Z)", text, re.M | re.S)
    if not match:
        raise SystemExit(f"{job}: job not found")
    return match.group(1)


def main() -> int:
    text = WORKFLOW.read_text(encoding="utf-8")
    failures = []

    dispatch = re.search(r"^  workflow_dispatch:\n(.*?)(?=^\S|\Z)", text, re.M | re.S)
    if not dispatch:
        failures.append("workflow_dispatch: missing")
    else:
        block = dispatch.group(1)
        if "publish_internal_channel:" in block:
            failures.append("dispatch still carries a flag that can publish the channel")

    channel = section(text, "channel")
    if "if:" not in channel:
        failures.append("channel has no condition: a dispatch would replace the internal channel")
    else:
        condition = re.search(r"^    if: (.+)$", channel, re.M)
        if not condition:
            failures.append("channel has no job-level if")
        else:
            expr = condition.group(1)
            if "github.event_name == 'push'" not in expr:
                failures.append("channel no longer publishes on a normal push")
            if "inputs." in expr:
                failures.append("channel is reachable from a manual dispatch: it must publish on push only")
            if expr.strip() != "github.event_name == 'push'":
                failures.append("channel must publish on push only, tags and the parity branch included")

    build = section(text, "build")
    if "environment: signing" not in build:
        failures.append("build does not run inside the protected signing environment")

    publish = section(text, "publish")
    if "refs/tags/" not in publish:
        failures.append("publish is no longer limited to tags")

    for job in ("channel", "publish"):
        if job in text and "permissions:" not in section(text, job):
            failures.append(f"{job} lost its explicit permissions")

    # Un verde falso: si el flujo nuevo leyera los nombres viejos, los secretos de repositorio lo satisfarían y la
    # prueba de que la firma está protegida no probaría nada.
    # Sólo las REFERENCIAS a secretos: los nombres de variable de entorno que alimentan el script de firma
    # (`ANDROID_KEYSTORE_BASE64:`) son legítimos y no indican de dónde viene el valor.
    for legacy in ("ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"):
        if f"secrets.{legacy}" in text:
            failures.append(f"workflow still reads the repository-scope secret {legacy}")
    for scoped in ("SIGNING_KEYSTORE_BASE64", "SIGNING_KEYSTORE_PASSWORD", "SIGNING_KEY_ALIAS", "SIGNING_KEY_PASSWORD"):
        if scoped not in text:
            failures.append(f"workflow does not read the environment-scope secret {scoped}")

    if failures:
        for failure in failures:
            print(f"FAIL: {failure}", file=sys.stderr)
        return 1
    print("ok: channel publishes on push only, signing uses environment-only secret names and is environment-gated, dispatch is artifact-only, push still publishes the channel, publish stays on tags")
    return 0


if __name__ == "__main__":
    sys.exit(main())
