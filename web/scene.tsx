// Original vector landscape. Decorative only.
export function Scene() {
  const pine = (x: number, y: number, h: number, k: number) => (
    <path
      key={k}
      transform={"translate(" + x + " " + y + ") scale(" + h / 100 + ")"}
      d="M-2 0v-10h-24l13-23h-7l11-23h-5l14-44 14 44H9l11 23h-7l13 23H2V0Z"
    />
  );
  const ridge = (n: number, y: number, delta: number, scale: number) =>
    Array.from({ length: n }, (_, i) =>
      pine(
        (i * 600) / n,
        y + (delta * i) / n + 18 * Math.sin((i / n) * 6),
        scale * (0.32 + 0.7 * (Math.sin(i * 973) + 1) * 0.5),
        i,
      ),
    );
  return (
    <svg
      aria-hidden="true"
      class="scene"
      viewBox="0 0 600 530"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stop-color="#8fbdfa" />
          <stop offset=".48" stop-color="#d2eaff" />
          <stop offset=".71" stop-color="#ffecd7" />
          <stop offset="1" stop-color="#ffaf83" />
        </linearGradient>
        <linearGradient id="lake" x2="0" y2="1">
          <stop stop-color="#9ac6ff" />
          <stop offset="1" stop-color="#518ee3" />
        </linearGradient>
        <linearGradient id="land" x2="0" y2="1">
          <stop stop-color="#295cc1" />
          <stop offset="1" stop-color="#163d98" />
        </linearGradient>
      </defs>
      <path fill="url(#sky)" d="M0 0h600v530H0z" />
      <circle cx="424" cy="293" r="59" fill="#fffcdf" />
      <g stroke="white" stroke-width="2">
        {[35, 74, 113, 152, 191, 230, 269].map((r, i) => (
          <circle key={r} opacity={0.95 - i * 0.12} cx="236" cy="164" r={r} />
        ))}
      </g>
      <g fill="#fff" opacity=".65">
        <path d="M369 174q22-5 31-3 10-20 30-9 27-41 68-6 15-4 27 8l40 10zM-21 123q20-16 44-12 15-22 48-4 12-5 25 6l44 10zM274 243q23-10 33-8 27-21 50 1l28 7z" />
      </g>
      <path
        fill="#a3c4f1"
        d="M0 292l57-47 19 6 31-20 78 52 48-15 88 42 25-7 19 5 37-17 19 13 50-24 27 6 84-66 35 13v191H0z"
      />
      <path
        fill="#77a5e7"
        d="M0 278l49-8 50 20 22-2 68 28 60-19 42 19 22-4 54 17 48-7 28 4 84-45 22 5 52-34v131H0z"
      />
      <path
        fill="#5289db"
        d="M0 349l94-26 31 15 51-19 65 15 20 8 28-8 58 15 41-2 7 3 24-8 23-2 55-14 40-29 70-13v90H0z"
      />
      <path fill="url(#lake)" d="M0 366h600v164H0z" />
      <path
        stroke="#ffecd7"
        stroke-width="3"
        stroke-linecap="round"
        opacity=".8"
        d="M376 370h80m-52 6h42m-53 6h25m10 0h30m-48 6h30m-46 8h40m-11 8h12m-48 13h30m6-5h12"
      />
      <path fill="#366ac6" d="M600 306q-46 21-70 36l-86 25 156 4z" />
      <path fill="#204fac" d="M600 330q-22 6-50 24l-33 15-26 6-19 9 128 3z" />
      <g stroke="#153f98" stroke-width="6" stroke-linejoin="round">
        <path d="M204 361l32-184 32 184m-54-52h44m-35-49h26m-53 98h78m-45-150h14" />
        <path
          stroke-width="3"
          d="M212 308l36-48-17-45m29 93-36-48 18-45m-38 146 54-52m-44 0 54 52"
        />
        <path d="M236 218v-54" stroke-width="9" />
      </g>
      <circle cx="236" cy="164" r="18" fill="#fff" />
      <circle cx="236" cy="164" r="12" fill="#255be1" />
      <g stroke="#24498f" stroke-width="2.4" stroke-linecap="round">
        <path d="M386 118q6 0 10 5 1-6 7-9m-36 23q7 0 9 5 2-7 10-9m17 5q5-1 7 3 2-5 7-6" />
      </g>
      <path fill="#356cd1" d="M0 314l84 8 48-6 70 24 67 10 70 18 65 25-404 8z" />
      <g fill="#3163be">{ridge(53, 315, 142, 48).slice(0, 28)}</g>
      <path fill="url(#land)" d="M0 290q127 67 202 62t124 34l94 49L0 483z" />
      <g fill="#163f92">
        {ridge(62, 385, 120, 83).slice(0, 38)}
        <path d="M0 376q158 16 277 65l133 52v37H0z" />
      </g>
      <g fill="#102f75">
        {ridge(47, 469, 102, 143).slice(0, 28)}
        <path d="M0 457q94 20 205 30t196 43H0z" />
      </g>
      <g fill="#102b69">
        {Array.from({ length: 28 }, (_, i) =>
          pine(344 + i * 10, 545 - i * 3, Math.max(25, i * 4 + 25 * Math.sin(i * 49)), i),
        )}
        <path d="M300 530q174-40 300-91v91z" />
      </g>
    </svg>
  );
}
