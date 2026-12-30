// SPDX-License-Identifier: AGPL-3.0-only
// Entirely local. Render only module coordinates, never untrusted SVG text.
import { useMemo } from "preact/hooks";
import qrcode from "qrcode-generator";
export function Code({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value, "Byte");
    qr.make();
    const n = qr.getModuleCount();
    const runs: string[] = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n;) {
        if (!qr.isDark(row, col)) {
          col++;
          continue;
        }
        const from = col;
        while (col < n && qr.isDark(row, col)) col++;
        runs.push(
          "M" + (from + 4) + " " + (row + 4) + "h" + (col - from) + "v1H" + (from + 4) + "z",
        );
      }
    }
    return { size: n + 8, path: runs.join("") };
  }, [value]);
  return (
    <div class="qr">
      <svg
        viewBox={"0 0 " + size + " " + size}
        shape-rendering="crispEdges"
        role="img"
        aria-label={label + " QR code"}
      >
        <rect width={size} height={size} fill="white" />
        <path d={path} fill="black" />
      </svg>
      <small>Scan with a trusted offline reader. Copy the text and paste it in Channels.</small>
    </div>
  );
}
