import type { SkillId } from "@hush/contracts/skills";
import { For } from "solid-js";

/*
 * One pixel-art icon per library skill, in the blocky style of the Hush mark: a
 * 16x16 map drawn as SVG rects with crisp edges. `#` takes the skill's tone, `o`
 * the paper color and `.` stays empty; both colors are theme tokens, so each icon
 * follows light and dark.
 */

/** The token an icon (and its tile) takes its color from. */
export type SkillTone = "accent" | "success" | "warning" | "danger" | "ink";

export const SKILL_ICON_GRID = 16;

type SkillArt = { tone: SkillTone; pixels: readonly string[] };

export const SKILL_ART: Record<SkillId, SkillArt> = {
  // A calendar with a tick: the week, in order.
  chief_of_staff: {
    tone: "accent",
    pixels: [
      "................",
      "....##....##....",
      "...##########...",
      "..############..",
      "..#oooooooooo#..",
      "..#oooooooooo#..",
      "..#oooooo##oo#..",
      "..#ooooo##ooo#..",
      "..#o##o##oooo#..",
      "..#oo###ooooo#..",
      "..#ooo#oooooo#..",
      "..#oooooooooo#..",
      "..#oooooooooo#..",
      "...##########...",
      "................",
      "................",
    ],
  },
  // A magnifying glass.
  researcher: {
    tone: "success",
    pixels: [
      "................",
      "................",
      "....#####.......",
      "...##ooo##......",
      "..##ooooo##.....",
      "..#ooooooo#.....",
      "..#ooooooo#.....",
      "..#ooooooo#.....",
      "..##ooooo##.....",
      "...##ooo##......",
      "....#####.##....",
      "..........###...",
      "...........###..",
      "............###.",
      ".............##.",
      "................",
    ],
  },
  // A ruled notepad on a spiral.
  note_keeper: {
    tone: "warning",
    pixels: [
      "................",
      "................",
      "....#.#..#.#....",
      "....########....",
      "...##########...",
      "...#oooooooo#...",
      "...#o######o#...",
      "...#oooooooo#...",
      "...#o######o#...",
      "...#oooooooo#...",
      "...#o####ooo#...",
      "...#oooooooo#...",
      "...#oooooooo#...",
      "....########....",
      "................",
      "................",
    ],
  },
  // An envelope.
  inbox_manager: {
    tone: "danger",
    pixels: [
      "................",
      "................",
      "................",
      "..############..",
      ".##oooooooooo##.",
      ".#o##oooooo##o#.",
      ".#ooo##oo##ooo#.",
      ".#ooooo##ooooo#.",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      "..############..",
      "................",
      "................",
      "................",
    ],
  },
  // A paper plane, on its way out.
  sales_outbound: {
    tone: "ink",
    pixels: [
      "................",
      "................",
      "..#.............",
      "..###...........",
      "..#oo##.........",
      "..#oooo##.......",
      "..#oooooo##.....",
      "...##oooooo##...",
      ".....####oooo##.",
      "...##oooooo##...",
      "..#oooooo##.....",
      "..#oooo##.......",
      "..#oo##.........",
      "..###...........",
      "..#.............",
      "................",
    ],
  },
  // A person, with a spark for the one who stands out.
  talent_scout: {
    tone: "accent",
    pixels: [
      "................",
      "................",
      "................",
      ".....####....#..",
      "....######..###.",
      "....######...#..",
      "....######......",
      ".....####.......",
      "................",
      "...##oooo##.....",
      "..####oo####....",
      "..##########....",
      "..##########....",
      "..##########....",
      "................",
      "................",
    ],
  },
  // A coin.
  expense_manager: {
    tone: "success",
    pixels: [
      "................",
      ".....######.....",
      "...##oooooo##...",
      "..#oooo##oooo#..",
      ".#ooo######ooo#.",
      ".#oo##o##ooooo#.",
      ".#oo##o##ooooo#.",
      ".#ooo######ooo#.",
      ".#ooooo##o##oo#.",
      ".#ooooo##o##oo#.",
      ".#ooo######ooo#.",
      ".#ooooo##ooooo#.",
      "..#oooooooooo#..",
      "...##oooooo##...",
      ".....######.....",
      "................",
    ],
  },
  // A beetle.
  bug_triage: {
    tone: "warning",
    pixels: [
      "................",
      "................",
      "................",
      "....#......#....",
      ".....#....#.....",
      "......####......",
      ".....#o##o#.....",
      ".##.###oo###.##.",
      "...####oo####...",
      "##.####oo####.##",
      "...####oo####...",
      "...####oo####...",
      ".##.###oo###.##.",
      ".....##oo##.....",
      "................",
      "................",
    ],
  },
  // A briefcase.
  account_manager: {
    tone: "danger",
    pixels: [
      "................",
      "................",
      "................",
      ".....######.....",
      ".....#....#.....",
      "..############..",
      ".#oooooooooooo#.",
      ".#ooooo##ooooo#.",
      ".##############.",
      ".#ooooo##ooooo#.",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      "..############..",
      "................",
      "................",
      "................",
    ],
  },
  // A bar chart, climbing.
  paid_media: {
    tone: "ink",
    pixels: [
      "................",
      "................",
      "..#.............",
      "..#.........###.",
      "..#.........#o#.",
      "..#.........#o#.",
      "..#.....###.#o#.",
      "..#.....#o#.#o#.",
      "..#.....#o#.#o#.",
      "..#.###.#o#.#o#.",
      "..#.#o#.#o#.#o#.",
      "..#.#o#.#o#.#o#.",
      "..#.#o#.#o#.#o#.",
      "..#############.",
      "................",
      "................",
    ],
  },
  // A flag: one clear direction for a campaign.
  product_marketing: {
    tone: "ink",
    pixels: [
      "................",
      "................",
      "...#########....",
      "...#ooooooo##...",
      "...#oooooooo##..",
      "...#ooooooo##...",
      "...#oooooo##....",
      "...#ooooooo##...",
      "...##########...",
      "...#............",
      "...#............",
      "...#............",
      "...#............",
      "..###...........",
      "................",
      "................",
    ],
  },
  // A rising conversation: useful replies that help a community grow.
  social_growth: {
    tone: "success",
    pixels: [
      "................",
      "..........###...",
      ".........#ooo#..",
      "........#ooooo#.",
      ".........##o##..",
      "...........#....",
      "..########......",
      ".#oooooooo#.....",
      ".#o##oo##o#.....",
      ".#oooooooo#.....",
      ".#oooooooo#.....",
      "..###oo###......",
      "....#o#.........",
      "....##..........",
      "................",
      "................",
    ],
  },
  // A target: the query the page should rank for.
  seo: {
    tone: "success",
    pixels: [
      "................",
      "................",
      "......####......",
      "....##oooo##....",
      "...#oo####oo#...",
      "..#oo#oooo#oo#..",
      "..#o#oo##oo#o#..",
      "..#o#o####o#o#..",
      "..#o#o####o#o#..",
      "..#o#oo##oo#o#..",
      "..#oo#oooo#oo#..",
      "...#oo####oo#...",
      "....##oooo##....",
      "......####......",
      "................",
      "................",
    ],
  },
  // A sparkle: being found by an answer engine.
  geo: {
    tone: "accent",
    pixels: [
      "................",
      ".......##.......",
      ".......##.......",
      "......#oo#......",
      "......#oo#......",
      ".....#oooo#.....",
      "..####oooo####..",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      "..####oooo####..",
      ".....#oooo#.....",
      "......#oo#......",
      "......#oo#......",
      ".......##.......",
      ".......##.......",
      "................",
    ],
  },
  // A thread: a bubble with the conversation inside.
  reddit: {
    tone: "warning",
    pixels: [
      "................",
      "................",
      "...##########...",
      "..#oooooooooo#..",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      ".#o##oo##oo##o#.",
      ".#o##oo##oo##o#.",
      ".#oooooooooooo#.",
      ".#oooooooooooo#.",
      "..#oooooooooo#..",
      "...####oo#####..",
      ".......oo#......",
      "......##........",
      "................",
      "................",
    ],
  },
  // The Y in its square.
  hacker_news: {
    tone: "warning",
    pixels: [
      "................",
      "..############..",
      "..#oooooooooo#..",
      "..#oooooooooo#..",
      "..#o#oooooo#o#..",
      "..#o##oooo##o#..",
      "..#oo##oo##oo#..",
      "..#ooo####ooo#..",
      "..#oooo##oooo#..",
      "..#oooo##oooo#..",
      "..#oooo##oooo#..",
      "..#oooo##oooo#..",
      "..#oooooooooo#..",
      "..############..",
      "................",
      "................",
    ],
  },
  // The X.
  x: {
    tone: "ink",
    pixels: [
      "................",
      "................",
      "..##........##..",
      "..###......###..",
      "...###....###...",
      "....###..###....",
      ".....######.....",
      "......####......",
      "......####......",
      ".....######.....",
      "....###..###....",
      "...###....###...",
      "..###......###..",
      "..##........##..",
      "................",
      "................",
    ],
  },
  // The two letters.
  linkedin: {
    tone: "accent",
    pixels: [
      "................",
      "................",
      "...##...........",
      "...##...........",
      "................",
      "...##..#######..",
      "...##..##oooo##.",
      "...##..##....##.",
      "...##..##....##.",
      "...##..##....##.",
      "...##..##....##.",
      "...##..##....##.",
      "...##..##....##.",
      "................",
      "................",
      "................",
    ],
  },
  // A front page: a headline, a picture, the columns.
  articles: {
    tone: "ink",
    pixels: [
      "................",
      "................",
      "..############..",
      "..#oooooooooo#..",
      "..#o####o###o#..",
      "..#o####o###o#..",
      "..#o####ooooo#..",
      "..#o####o###o#..",
      "..#oooooooooo#..",
      "..#o########o#..",
      "..#oooooooooo#..",
      "..#o########o#..",
      "..#oooooooooo#..",
      "..############..",
      "................",
      "................",
    ],
  },
  // A wrench: a small change to the page itself.
  site_fixes: {
    tone: "danger",
    pixels: [
      "................",
      "..........###...",
      ".........#####..",
      ".........##.##..",
      ".........##.##..",
      ".......####o##..",
      "......#oo#####..",
      ".....#oo#.###...",
      "....#oo#........",
      "...#oo#.........",
      "..#oo#..........",
      ".##oo#..........",
      ".#oo#...........",
      ".####...........",
      "................",
      "................",
    ],
  },
  // A clapperboard with the play mark.
  ugc_video: {
    tone: "accent",
    pixels: [
      "................",
      "................",
      "..############..",
      "..#o#o#o#o#o##..",
      "..##o#o#o#o#o#..",
      "..############..",
      "..#oooooooooo#..",
      "..#oooooooooo#..",
      "..#ooo##ooooo#..",
      "..#ooo###oooo#..",
      "..#ooo####ooo#..",
      "..#ooo###oooo#..",
      "..#ooo##ooooo#..",
      "..#oooooooooo#..",
      "..############..",
      "................",
    ],
  },
  // A megaphone: someone else's audience.
  influencer: {
    tone: "warning",
    pixels: [
      "................",
      "................",
      "...........##...",
      ".........##o#...",
      ".......##ooo#...",
      "..######oooo#...",
      "..#ooooooooo#...",
      "..#ooooooooo#...",
      "..#ooooooooo#...",
      "..######oooo#...",
      "...#oo#.##ooo#..",
      "...#oo#...##o#..",
      "...#oo#.....##..",
      "...####.........",
      "................",
      "................",
    ],
  },
};

const TONE_FILL: Record<SkillTone, string> = {
  accent: "var(--accent)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  ink: "var(--ink)",
};
const PAPER_FILL = "var(--canvas)";

type Run = { x: number; y: number; width: number };
type Layers = { tone: Run[]; paper: Run[] };

/** Each row's horizontal runs of one color, so an icon is a handful of rects. */
export function pixelRuns(pixels: readonly string[]): Layers {
  const layers: Layers = { tone: [], paper: [] };
  pixels.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const cell = row[x];
      let end = x + 1;
      while (end < row.length && row[end] === cell) end += 1;
      if (cell === "#") layers.tone.push({ x, y, width: end - x });
      else if (cell === "o") layers.paper.push({ x, y, width: end - x });
      x = end;
    }
  });
  return layers;
}

const RUNS = Object.fromEntries(
  Object.entries(SKILL_ART).map(([id, art]) => [id, pixelRuns(art.pixels)]),
) as Record<SkillId, Layers>;

/** A skill's pixel icon; decorative, so its name comes from the text beside it. */
export function SkillIcon(props: { skillId: SkillId }) {
  const tone = () => SKILL_ART[props.skillId].tone;
  const runs = () => RUNS[props.skillId];
  return (
    <svg
      class="skill-icon"
      viewBox={`0 0 ${SKILL_ICON_GRID} ${SKILL_ICON_GRID}`}
      shape-rendering="crispEdges"
      aria-hidden="true"
      data-tone={tone()}
    >
      <g stroke="none" style={{ fill: TONE_FILL[tone()] }}>
        <For each={runs().tone}>
          {(run) => <rect x={run.x} y={run.y} width={run.width} height={1} />}
        </For>
      </g>
      <g stroke="none" style={{ fill: PAPER_FILL }}>
        <For each={runs().paper}>
          {(run) => <rect x={run.x} y={run.y} width={run.width} height={1} />}
        </For>
      </g>
    </svg>
  );
}
