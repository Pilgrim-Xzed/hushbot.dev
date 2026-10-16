/** The CMO's entry points: starters in an empty chat, Start work in the composer's + menu. */
export const CMO_WORKFLOWS = [
  {
    id: "growth",
    label: "Grow our audience",
    text: "Use social_growth to execute our approved campaign across authorized connected social accounts and Discord. Research relevant communities and their current rules, publish useful native posts, reply to comments, and help interested people try the product. Follow our saved publishing scope without repeating approvals already granted. Prioritize actual users, keep action receipts, and report verified outcomes and the next experiment.",
    path: "M4 20V10h5v10M10 20V6h5v14M16 20V2h5v18M2 20h21",
  },
  {
    id: "queue",
    label: "Review today's queue",
    text: "Review today's queue. Call items_list for what waits on me (proposed and waiting) and tell me, per channel, what is ready in the Feed. Then read ## Proposals on each Space page and present anything not yet in the Feed as publish or fixes cards, newest first. Skip anything already authorized, skipped or expired.",
    path: "M4 6h16M4 12h10M4 18h7M17 15l2 2 4-4",
  },
  {
    id: "campaign",
    label: "Plan a campaign",
    text: "Read our product brief and plan one focused campaign. Recommend a measurable goal, up to three channels, and the next useful step for review.",
    path: "M9 5h11M9 12h11M9 19h11M3 5h1M3 12h1M3 19h1",
  },
  {
    id: "shipped",
    label: "What shipped",
    text: "Tell me what shipped. Call items_list for published, draft, removed and failed items and browser_activity_list for browser work. Read the Results page and summarize what is confirmed live, what was removed, what is uncertain, and what still waits on me. Claim nothing a receipt does not confirm.",
    path: "M4 4v16h16M8 16v-5M13 16V7M18 16v-8M3 20l4-4 4 2 5-6",
  },
  {
    id: "demand",
    label: "Research demand",
    text: "Use our product brief to find relevant demand signals and community opportunities. Show dated sources, why each matters, and a useful next action.",
    path: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm5-1 5 5",
  },
  {
    id: "competitors",
    label: "Compare competitors",
    text: "Compare our positioning with relevant competitors using dated sources. Show meaningful differences, unknowns, and one opportunity to sharpen our story.",
    path: "M4 20V10h6v10M14 20V4h6v16M2 20h20",
  },
  {
    id: "social",
    label: "Review social drafts",
    text: "Turn our campaign into up to three useful social or community drafts. Check the claims and channel rules, then bring the exact drafts together for review.",
    path: "M4 4h16v12H9l-5 4V4Zm4 4h8M8 12h5",
  },
  {
    id: "search",
    label: "Search & articles",
    text: "Review our search and AI discoverability using available evidence. Prioritize one content improvement and prepare a sourced article outline or draft for review.",
    path: "M5 3h10l4 4v14H5V3Zm9 0v5h5M8 12h8M8 16h6",
  },
  {
    id: "creative",
    label: "Shape a creative brief",
    text: "Shape a creative brief for our campaign: a concept, hook, script, shot list, format, and review criteria. Start with what we know about the product.",
    path: "M4 5h16v14H4V5Zm6 4 5 3-5 3V9Z",
  },
  {
    id: "results",
    label: "Learn from results",
    text: "Review our campaign and aggregate results. Explain what the evidence supports, ask for any missing totals, and propose one bounded experiment.",
    path: "M4 4v16h16M8 16v-5M13 16V7M18 16v-8",
  },
  {
    id: "conversion",
    label: "Improve conversion",
    text: "Review our product story for unclear value, missing proof, and friction. Propose one copy change and a measurable experiment for review.",
    path: "M3 5h18l-7 8v6l-4 2v-8L3 5Z",
  },
] as const;

/** The workflow ids offered as chips in an empty CMO chat, in order. */
export const CMO_STARTER_IDS = ["campaign", "growth", "shipped"] as const;
