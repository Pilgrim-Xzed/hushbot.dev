import { createUniqueId, For } from "solid-js";

const doodles = [
  ["hush", "translate(13 15) rotate(-12 19 18)"],
  ["tabs", "translate(77 5) rotate(9 19 16)"],
  ["plane", "translate(139 4) rotate(11 20 16)"],
  ["lock", "translate(206 20) rotate(12 13 18)"],
  ["plant", "translate(259 2) rotate(-8 15 22)"],
  ["chat", "translate(309 20) rotate(12 20 16)"],
  ["key", "translate(4 75) rotate(-32 20 10)"],
  ["orbit", "translate(62 62) rotate(-14 19 13)"],
  ["laptop", "translate(114 71) rotate(7 21 16)"],
  ["chat", "translate(180 79) rotate(-16 20 16) scale(.84)"],
  ["clip", "translate(239 68) rotate(26 9 17)"],
  ["hush", "translate(287 79) rotate(9 19 18)"],
  ["plant", "translate(20 119) rotate(16 15 22)"],
  ["tabs", "translate(77 125) rotate(-10 19 16)"],
  ["plane", "translate(135 124) rotate(-10 20 16)"],
  ["key", "translate(191 132) rotate(-42 20 10)"],
  ["star", "translate(244 127) rotate(14 11 11) scale(1.15)"],
  ["laptop", "translate(289 135) rotate(-9 21 16)"],
  ["cloud", "translate(342 119) rotate(14 17 11)"],
  ["cloud", "translate(-18 119) rotate(14 17 11)"],
  ["hush", "translate(343 183) rotate(-15 19 18)"],
  ["hush", "translate(-17 183) rotate(-15 19 18)"],
  ["lock", "translate(45 185) rotate(-9 13 18)"],
  ["note", "translate(100 182) rotate(12 18 15)"],
  ["leaf", "translate(164 186) rotate(-13 14 17)"],
  ["tabs", "translate(216 184) rotate(9 19 16)"],
  ["chat", "translate(280 191) rotate(-7 20 16)"],
  ["laptop", "translate(8 247) rotate(7 21 16)"],
  ["plane", "translate(65 239) rotate(-8 20 16)"],
  ["hush", "translate(125 246) rotate(12 19 18)"],
  ["orbit", "translate(187 243) rotate(18 19 13)"],
  ["key", "translate(246 247) rotate(33 20 10)"],
  ["plant", "translate(311 247) rotate(-11 15 22)"],
  ["chat", "translate(16 311) rotate(-11 20 16)"],
  ["clip", "translate(80 297) rotate(29 9 17)"],
  ["note", "translate(122 312) rotate(-9 18 15)"],
  ["plant", "translate(185 297) rotate(13 15 22)"],
  ["lock", "translate(240 306) rotate(-13 13 18)"],
  ["plane", "translate(299 312) rotate(14 20 16)"],
] as const;

/** A hand-drawn tile, rendered locally with no image request or animation. */
export function ChatWallpaper() {
  const id = createUniqueId();
  const patternId = `${id}-wallpaper`;

  return (
    <svg
      class="chat-wallpaper"
      width="100%"
      height="100%"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      // Solid's SVG typings omit `focusable`; the spread still sets the attribute as before.
      {...{ focusable: "false" }}
    >
      <defs>
        <g id={`${id}-hush`}>
          <path d="M5 3 28 2l8 8 .5 19c0 3-2 5-5 5L5 35c-3 0-5-2-5-5L.5 8C.5 5 2 3 5 3Z" />
          <path d="m28 2 .5 8 7.5.5M8.5 14.5l.2 4m15.8-4.5.2 4M15 23c2.5 3 5 3 7-.5M4.5 29l.1 1.5 5.5.2" />
          <path d="m10 35-1 4m17-5 1.5 4M0 20l-3 2m40-4 3 2" />
        </g>
        <g id={`${id}-chat`}>
          <path d="M7 2C2 2 0 6 .5 11l1 12c.5 4 3 6 7 6l3 .1-1 7 9-7 13-.8c4-.3 7-3 7-7l-1-12c-.5-5-3-7-8-7Z" />
          <path d="m10 12 18-.6M11 18l11-.2" />
        </g>
        <g id={`${id}-plane`}>
          <path d="m1 12 38-11-9 32-10-12-10 5 1-10Z" />
          <path d="M11 16 39 1 20 21m-10 5 5-10" />
          <path d="m3 29-3 3m8 1-4 4" />
        </g>
        <g id={`${id}-lock`}>
          <path d="M6 14 5.7 9C5.2-1 22-2 22 8.5l.2 5.2M2 15l24-1 1 20c0 2-1 3-3 3L4 38c-2 0-3-1-3-3Z" />
          <path d="M16 25a2.5 2.5 0 1 0-4 2l-.4 4 4-.1-.5-4a3 3 0 0 0 .9-1.9Z" />
          <path d="m5 32 .1 2 4 .1" />
        </g>
        <g id={`${id}-plant`}>
          <path d="m7 29 23-1-4 16-14 .5ZM18 29C16 18 20 9 18 1M17 16C8 17 2 10 3 5c8 0 13 3 14 11ZM19 22c0-9 5-15 13-15 1 8-4 14-13 15Z" />
          <path d="m13 33 1.5 7m9-9-1.5 7M8 10l8 5m6 3 5-6" />
        </g>
        <g id={`${id}-tabs`}>
          <path d="m8 1 31 1 .5 26-5 .2M5 6l29 .5L34 34 1 33 2 6Zm-3 8 31 1" />
          <path d="M7 10h.2m4.8 0h.2m4.8 0h.2M8 22l5-3 4 3-5 4Zm15-1 5 .2m-6 5 6 .2" />
        </g>
        <g id={`${id}-laptop`}>
          <path d="m7 2 29-1 1 23-31 1Zm-1 23-6 7 43-1-6-7M11 6l21-.5.4 14-21 .5Z" />
          <path d="m17 28 10-.3M17 12l-3 2 3 2m9-5 3 2-3 2" />
        </g>
        <g id={`${id}-key`}>
          <path d="M16 7c-3-9-17-7-16 2 0 9 12 13 16 4l23 1 .5-6-8-.3-.4 4-5-.2.2-3.8Z" />
          <path d="M8 6C3 5 3 12 8 12s5-7 0-6Z" />
        </g>
        <g id={`${id}-clip`}>
          <path d="m5 27 .4-20c.2-8 13-8 12.8.4l-.5 23c-.2 11-18 10-17.7-.5L.5 10m5 16 .3-17c.1-3 6-3 5.9.1l-.5 20c-.1 4-6.5 4-6.2-2.1Z" />
        </g>
        <g id={`${id}-note`}>
          <path d="m1 3 32-3 4 29-33 3ZM2 4l18 12L33 1M4 32l10-14m13-3 9 13" />
          <path d="m11 5 9-1" />
        </g>
        <g id={`${id}-leaf`}>
          <path d="M4 28C-6 13 3 1 25 0c4 20-4 34-21 28Zm-3 8 18-28M7 23l-1-9m6 3 8-2" />
        </g>
        <g id={`${id}-star`}>
          <path d="m11 0 3 8 9 1-7 5 1 10-7-6-8 5 3-9-6-6 9 .1Z" />
        </g>
        <g id={`${id}-orbit`}>
          <path d="M11 7C13-2 29 0 30 11c2 12-13 18-20 10C4 15 6 9 11 7Z" />
          <path d="M8 9C-5 13-2 23 13 22c14-1 27-9 23-14-2-3-5-2-8-1M18 6l3-1m-2 17 3-1" />
        </g>
        <g id={`${id}-cloud`}>
          <path d="M7 22C-3 23-3 9 5 8 3-4 23-3 24 7c12-4 16 12 6 14Z" />
          <path d="m10 28-1 4m9-5-1 5m9-6-1 4" />
        </g>
        <pattern id={patternId} width="360" height="360" patternUnits="userSpaceOnUse">
          <g
            fill="none"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <For each={doodles}>
              {([name, transform]) => <use href={`#${id}-${name}`} transform={transform} />}
            </For>
            {/* Wandering pen marks give the spaces between doodles a little life. */}
            <path d="m58 38 2 7 7 1-7 2-2 7-2-7-6-1 6-2Zm65 15 1 3m-2 8 1 3M179 49l5-5m-4 0 4 4M243 9l3-3m0 7 4 1M304 7l1 4m-2 42 5 2m31 10 2 6 6 2-6 1-2 6-1-6-6-1 6-2Z" />
            <path d="M41 97c3-5 7-4 9-1s6 3 8-2M95 104l-2 3m7 0-2 3M169 108l6 2m-6 3 4 2M218 107c2-5 6-5 8-1s5 5 7 1M269 111l3-4m-1 10 4-2M343 103l4-3m-1-7 4 1" />
            <path d="m3 166 6 3m-4 4 3 1M63 159l2 6 6 1-6 2-2 6-2-6-5-1 5-2ZM117 167l4-3m6 3 2-3M175 162c4-4 8-2 8 2s3 6 7 3M229 158l1 4m7-3 2 3M273 166l4-2m-2-5 3-3M335 169l3 4m2-10 4 1" />
            <path d="M25 224c5-4 8-2 8 2s4 5 7 2M78 220l3 3m4-7 1 5M111 233l4-2m-1-5 3-3M177 221l2 7 7 1-7 2-2 6-1-6-6-2 6-1ZM241 227l3-4m3 6 3-2M294 237l3-4m4 5 1-4M351 239l3 1" />
            <path d="m3 293 2 5 5 1-5 2-2 5-1-5-5-2 5-1ZM56 287l4 2m-3 5 3 2M109 288c2-5 7-5 8-1s5 5 8 2M173 294l2-4m-1-7 3 1M227 279l4-2m4 4 3-2M280 287l2 6 6 1-6 2-2 6-1-6-6-2 6-1ZM353 297l3-3" />
            <path d="M67 344c4-4 7-3 8 1s4 5 8 2M108 344l2-4m63 9 4-1M225 349l4 3m5-7 1 4M280 350l2-4m-1-5 3-2M346 349l4 2M118 354l3 2M12 353l4-2" />
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} stroke="none" />
    </svg>
  );
}
