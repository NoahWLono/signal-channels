// SPDX-License-Identifier: AGPL-3.0-only
// Disposable CA, certificate and port helpers for loopback integration checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
export function pki(dir: string) {
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-sha256"];
  run(
    "req",
    "-new",
    "-x509",
    ...ec,
    "-subj",
    "/CN=Local test CA",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "1",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  );
  const ca = dir + "/ca.pem";
  function leaf(name: string, server: boolean) {
    writeFileSync(
      dir + "/ext",
      "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=" +
        (server ? "serverAuth\nsubjectAltName=IP:127.0.0.1" : "clientAuth") +
        "\n",
    );
    run(
      "req",
      "-new",
      ...ec,
      "-subj",
      "/CN=" + name,
      "-keyout",
      name + ".key",
      "-out",
      name + ".csr",
    );
    run(
      "x509",
      "-req",
      "-in",
      name + ".csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-sha256",
      "-extfile",
      "ext",
      "-out",
      name + ".pem",
    );
    const key = dir + "/" + name + ".key",
      cert = dir + "/" + name + ".pem";
    return {
      env: { TLS_CA_FILE: ca, TLS_KEY_FILE: key, TLS_CERT_FILE: cert },
      pin: new X509Certificate(readFileSync(cert)).fingerprint256.replaceAll(":", "").toLowerCase(),
      tls: { ca: readFileSync(ca), key: readFileSync(key), cert: readFileSync(cert) },
    };
  }
  return {
    leaf,
    server: leaf("ledger", true),
    one: leaf("gateway-one", false),
    two: leaf("gateway-two", false),
    unapproved: leaf("unapproved", false),
  };
}
export async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const a = s.address();
  assert(a && typeof a === "object");
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return String(a.port);
}
