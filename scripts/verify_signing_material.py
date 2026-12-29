#!/usr/bin/env python3
"""Comprueba el material de firma antes de compilar, sin imprimir valores.

Falla temprano con un código accionable cuando falta una condición, la contraseña no abre el almacén, el alias no
existe o el certificado no es el de producción. Nunca imprime contraseñas, rutas completas ni el contenido del
keystore: sólo códigos y frases.
"""
from __future__ import annotations

import base64
import os
import subprocess
import sys
import tempfile

REQUIRED = ("SIGNING_KEYSTORE_BASE64", "SIGNING_KEYSTORE_PASSWORD", "SIGNING_KEY_ALIAS")
EXPECTED_CERT_SHA256 = "ee0e404b211052b311ae0e0730606e9c7d5554315463d02f9ef33c9573c431f6"

MESSAGES = {
    "MATERIAL_MISSING": "faltan variables de firma requeridas: {names}",
    "KEYSTORE_UNREADABLE": "el keystore no se pudo escribir en el temporal del runner",
    "KEYSTORE_WRONG_PASSWORD": "la contraseña no abre el keystore; revisá SIGNING_KEYSTORE_PASSWORD",
    "ALIAS_MISSING": "el alias de SIGNING_KEY_ALIAS no existe en el keystore",
    "CERT_MISMATCH": "el certificado del keystore no es el de producción; no firmes con otra clave",
    "ALIAS_NOT_PRIVATE_KEY": "el alias existe pero no es una clave privada; no sirve para firmar",
    "KEYTOOL_TIMEOUT": "keytool no respondió en el plazo previsto; el material no se pudo comprobar",
}


class Failure(Exception):
    def __init__(self, code: str, **kwargs):
        self.code = code
        self.detail = MESSAGES[code].format(**kwargs)
        super().__init__(f"{code}: {self.detail}")


def _missing_names(env: dict[str, str]) -> list[str]:
    return [name for name in REQUIRED if not env.get(name)]


PASSWORD_ENV = "SIGNING_KEYTOOL_PASSWORD"


def _fingerprint(keystore: str, password: str, alias: str) -> str:
    # La contraseña va por variable de entorno (`-storepass:env`), nunca en argv: argv es visible para otros
    # procesos del runner.
    environ = dict(os.environ)
    environ[PASSWORD_ENV] = password
    try:
        # Locale fijo: las etiquetas de keytool ("Entry type", "SHA256") cambian de idioma y el análisis se rompería.
        result = subprocess.run(
            ["keytool", "-J-Duser.language=en", "-J-Duser.country=US",
             "-list", "-v", "-keystore", keystore, "-alias", alias,
             "-storepass:env", PASSWORD_ENV],
            capture_output=True, text=True, env={**environ, "LC_ALL": "C"}, timeout=60,
        )
    except subprocess.TimeoutExpired:
        raise Failure("KEYTOOL_TIMEOUT")
    if result.returncode != 0:
        # keytool escribe el error por stdout en algunas versiones: se mira la salida completa.
        stderr = ((result.stderr or "") + (result.stdout or "")).lower()
        # El alias se mira primero: keytool menciona "password" en mensajes que no son de contraseña incorrecta.
        if "does not exist" in stderr or "alias" in stderr:
            raise Failure("ALIAS_MISSING")
        if "password" in stderr:
            raise Failure("KEYSTORE_WRONG_PASSWORD")
        raise Failure("KEYSTORE_WRONG_PASSWORD")
    entry_type = None
    for line in result.stdout.splitlines():
        if "Entry type:" in line:
            entry_type = line.split(":", 1)[1].strip()
        if "SHA256:" in line.upper():
            fingerprint = line.split(":", 1)[1].strip().replace(":", "").lower()
            if entry_type is not None and "PrivateKeyEntry" not in entry_type:
                raise Failure("ALIAS_NOT_PRIVATE_KEY")
            return fingerprint
    raise Failure("ALIAS_MISSING")


def check(env: dict[str, str], workdir: str | None = None, expected: str = EXPECTED_CERT_SHA256) -> None:
    missing = _missing_names(env)
    if missing:
        raise Failure("MATERIAL_MISSING", names=", ".join(missing))
    with tempfile.TemporaryDirectory(dir=workdir) as tmp:
        path = os.path.join(tmp, "signing.jks")
        try:
            with open(path, "wb") as handle:
                handle.write(base64.b64decode(env["SIGNING_KEYSTORE_BASE64"]))
        except Exception:
            raise Failure("KEYSTORE_UNREADABLE")
        store_password = env["SIGNING_KEYSTORE_PASSWORD"]
        alias = env["SIGNING_KEY_ALIAS"]
        actual = _fingerprint(path, store_password, alias)
        if actual != expected.lower():
            raise Failure("CERT_MISMATCH")
        # Sólo lectura: el almacén abre con su contraseña y el alias tiene que ser una entrada privada. La contraseña
        # de clave distinta de la del almacén NO se valida acá; el primer síntoma sería packageRelease.


def main(argv: list[str]) -> int:
    try:
        check(dict(os.environ))
    except Failure as failure:
        print(f"::error::{failure}", file=sys.stderr)
        return 1
    print("signing material ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
