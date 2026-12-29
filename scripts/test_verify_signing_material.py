#!/usr/bin/env python3
"""Keystore sintético: cada condición ausente falla con su código, y ningún valor aparece en la salida."""
import base64
import io
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

sys.path.insert(0, "scripts")
import verify_signing_material as v  # noqa: E402

PASSWORD = "contrasena-ficticia-para-pruebas"


def make_keystore(directory: str, alias: str = "trindade") -> str:
    path = os.path.join(directory, "synthetic.jks")
    subprocess.run(
        ["keytool", "-genkeypair", "-keystore", path, "-storetype", "PKCS12", "-alias", alias,
         "-storepass", PASSWORD, "-keypass", PASSWORD, "-dname", "CN=synthetic,O=test",
         "-keyalg", "RSA", "-keysize", "2048", "-validity", "1"],
        check=True, capture_output=True,
    )
    return path


def env_for(path: str, alias: str = "trindade", password: str = PASSWORD) -> dict[str, str]:
    with open(path, "rb") as handle:
        return {
            "SIGNING_KEYSTORE_BASE64": base64.b64encode(handle.read()).decode(),
            "SIGNING_KEYSTORE_PASSWORD": password,
            "SIGNING_KEY_ALIAS": alias,
        }


class Preflight(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.keystore = make_keystore(self.tmp.name)
        self.real = env_for(self.keystore)
        self.fingerprint = v._fingerprint(self.keystore, PASSWORD, "trindade")

    def test_each_missing_condition_has_its_code(self):
        for name in v.REQUIRED:
            with self.subTest(name):
                env = dict(self.real)
                env.pop(name)
                with self.assertRaises(v.Failure) as caught:
                    v.check(env, self.tmp.name, expected=self.fingerprint)
                self.assertEqual("MATERIAL_MISSING", caught.exception.code)
                self.assertIn(name, str(caught.exception))

    def test_a_wrong_password_is_named(self):
        with self.assertRaises(v.Failure) as caught:
            v.check(env_for(self.keystore, password="otra"), self.tmp.name, expected=self.fingerprint)
        self.assertEqual("KEYSTORE_WRONG_PASSWORD", caught.exception.code)

    def test_an_unknown_alias_is_named(self):
        with self.assertRaises(v.Failure) as caught:
            v.check(env_for(self.keystore, alias="no-existe"), self.tmp.name, expected=self.fingerprint)
        self.assertEqual("ALIAS_MISSING", caught.exception.code)

    def test_a_different_certificate_is_refused(self):
        with self.assertRaises(v.Failure) as caught:
            v.check(self.real, self.tmp.name, expected="f" * 64)
        self.assertEqual("CERT_MISMATCH", caught.exception.code)

    def test_the_real_path_passes_with_the_expected_fingerprint(self):
        self.assertIsNone(v.check(self.real, self.tmp.name, expected=self.fingerprint))

    def test_no_value_leaks_in_output(self):
        for env, expected in ((env_for(self.keystore, password="mala"), self.fingerprint),
                              (env_for(self.keystore, alias="nope"), self.fingerprint),
                              (self.real, "f" * 64)):
            out, err = io.StringIO(), io.StringIO()
            previous = dict(os.environ)
            os.environ.clear(); os.environ.update(env)
            try:
                with redirect_stdout(out), redirect_stderr(err):
                    v.main([])
            finally:
                os.environ.clear(); os.environ.update(previous)
            blob = out.getvalue() + err.getvalue()
            self.assertNotIn(PASSWORD, blob)
            self.assertNotIn("mala", blob)
            self.assertNotIn("nope", blob)
            self.assertNotIn(env["SIGNING_KEYSTORE_BASE64"][:24], blob)

    def test_the_password_never_travels_in_argv(self):
        seen = {}
        real = v.subprocess.run

        def spy(args, **kwargs):
            seen["args"] = list(args)
            seen["env"] = kwargs.get("env") or {}
            return real(args, **kwargs)

        v.subprocess.run = spy
        try:
            v._fingerprint(self.keystore, PASSWORD, "trindade")
        finally:
            v.subprocess.run = real
        self.assertNotIn(PASSWORD, " ".join(seen["args"]))
        self.assertIn("-storepass:env", seen["args"])
        self.assertEqual(PASSWORD, seen["env"].get(v.PASSWORD_ENV))

    def test_the_workflow_runs_the_preflight_before_compiling(self):
        text = pathlib.Path(".github/workflows/android-release.yml").read_text()
        self.assertIn("verify_signing_material.py", text)
        self.assertLess(text.index("verify_signing_material.py"), text.index("assembleRelease"))

    def test_an_unreadable_store_is_named_without_details(self):
        with self.assertRaises(v.Failure) as caught:
            v.check({"SIGNING_KEYSTORE_BASE64": "no-es-base64", "SIGNING_KEYSTORE_PASSWORD": "x",
                     "SIGNING_KEY_ALIAS": "trindade"}, self.tmp.name, expected=self.fingerprint)
        self.assertEqual("KEYSTORE_UNREADABLE", caught.exception.code)
        self.assertNotIn("binascii", str(caught.exception))

    def test_a_trusted_certificate_entry_is_not_a_signing_key(self):
        cert = os.path.join(self.tmp.name, "cert.der")
        subprocess.run(["keytool", "-exportcert", "-keystore", self.keystore, "-alias", "trindade",
                        "-storepass", PASSWORD, "-file", cert], check=True, capture_output=True)
        store = os.path.join(self.tmp.name, "only-cert.jks")
        subprocess.run(["keytool", "-importcert", "-noprompt", "-keystore", store, "-storetype", "PKCS12",
                        "-alias", "solocert", "-storepass", PASSWORD, "-file", cert], check=True, capture_output=True)
        with self.assertRaises(v.Failure) as caught:
            v._fingerprint(store, PASSWORD, "solocert")
        self.assertEqual("ALIAS_NOT_PRIVATE_KEY", caught.exception.code)

    def test_the_store_password_path_still_reaches_the_fingerprint_check(self):
        self.assertIsNone(v.check(self.real, self.tmp.name, expected=self.fingerprint))
        with self.assertRaises(v.Failure) as caught:
            v.check(self.real, self.tmp.name, expected="f" * 64)
        self.assertEqual("CERT_MISMATCH", caught.exception.code)


if __name__ == "__main__":
    unittest.main(verbosity=1)
