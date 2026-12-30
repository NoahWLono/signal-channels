// SPDX-License-Identifier: AGPL-3.0-only
// Evaluated only in the extra, disposable publisher test profile. Record
// status, byte totals and completion signals. Never record request bodies,
// response bodies, headers, keys or individual browser event logs.
() => {
  const observations = [];
  const fetch = window.fetch.bind(window);
  window.fetch = async (request, options) => {
    const entry = { status: 0, received: 0, complete: false, aborted: false };
    observations.push(entry);
    request.signal.addEventListener("abort", () => {
      entry.aborted = true;
    });
    const response = await fetch(request, options);
    entry.status = response.status;
    const getReader = response.body.getReader.bind(response.body);
    response.body.getReader = (...options) => {
      const reader = getReader(...options);
      const read = reader.read.bind(reader);
      reader.read = async (...args) => {
        const result = await read(...args);
        if (result.done) entry.complete = true;
        else entry.received += result.value.byteLength;
        return result;
      };
      return reader;
    };
    return response;
  };
  window.inspectTransfers = () => observations;
};
