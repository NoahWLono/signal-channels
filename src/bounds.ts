// SPDX-License-Identifier: AGPL-3.0-only
// Both the relay and the browser must bound the opaque bytes before the
// standard OHTTP response is buffered. Enforce the bound on the stream even
// with no Content-Length, including after HTTP decompression.
export const MAX_RESPONSE = 400_000;

export async function boundedBody(response: Response, maximum = MAX_RESPONSE) {
  const stream = response.body;
  if (!stream) throw Error("Empty response");
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("Content-Length")) > maximum) throw Error("Oversized response");
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maximum) throw Error("Oversized response");
      if (part.value.length) chunks.push(part.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
