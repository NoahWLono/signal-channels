// SPDX-License-Identifier: AGPL-3.0-only
async ([target, mode, samples]) => {
  const body = new Uint8Array(1188);
  const parameters = {
    method: "POST",
    body,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    headers: { "Content-Type": "application/octet-stream" },
  };
  let complete = 0;
  for (let i = 0; i < samples; i++) {
    const request = new Request(target, { ...parameters, signal: new AbortController().signal });
    const res = await fetch(request);
    if (!res.ok || res.status !== 200) throw Error("Missing 200");
    let size = 0;
    function verify(bytes) {
      for (const value of bytes) if (value !== 65) throw Error("Different bytes");
      size += bytes.length;
    }
    if (mode === "bytes") {
      verify(new Uint8Array(await res.arrayBuffer()));
    } else {
      const input = res.body.getReader();
      while (true) {
        const chunk = await input.read();
        if (chunk.done) break;
        verify(chunk.value);
      }
      if (mode === "release") input.releaseLock();
    }
    if (size !== 1110 || request.signal.aborted) throw Error("Incomplete");
    complete++;
  }
  return complete;
};
