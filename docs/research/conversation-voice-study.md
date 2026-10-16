# Conversation voice: Grok Bot, dots, Muse and Hush (2026-10-16)

This study asks one question: why does a Hush bot read like an agent narrating its work,
when Grok Bot, OpenAI's dots and Meta's Muse read like a colleague in Slack? It compares
how the three shape a conversation, audits Hush's prompts and chat view against that, and
records what this branch changes. It is written for the owner and for the engineer who
carries the voice work on.

How it was made: one researcher read the vendors' public docs, design writing and hands-on
reviews (about 30 pages; the list is at the end). The Hush audit read
`packages/core/src/instructions.ts`, `packages/core/src/chat.ts`, the playbooks in
`packages/contracts/src/skills-catalog.ts`, the executor's block assembly in
`packages/core/src/executor.ts` and the chat view in `apps/web/src/ChatThread.tsx`. No vendor
account was used.

Limits: none of the three vendors publishes a chat style guide, so most of what follows is
read from product structure, examples and reviews. Every page went through a fetch tool that
summarizes, so quoted phrases should be spot-checked before reuse. `x.ai/changelog/bot`
returned 403; its facts come from search snippets. The OpenAI Model Spec could not be
fetched. The Lenny's Newsletter episodes on Muse and Grok Bot are show notes without
transcripts.

Legend: **(stated)** the vendor's own words; **(seen)** visible in a vendor example or
screenshot; **(reviewer)** a hands-on reviewer; **(inferred)** our reading of the evidence.

Companion documents: `docs/research/muse-study.md` (whole-message delivery, status line,
cards), `docs/research/grok-dots-hush-study.md` (capabilities and roadmap),
`docs/research/grok-bot-desktop-audit.md`.

---

## 1. Summary

The three products get their voice less from wording than from structure. Progress lives
outside the messages, the bot speaks rarely and briefly, and anything with consequences goes
on a card. What is left for the message is the outcome, said plainly.

The rules Hush adopts, each tied to the evidence in section 2:

1. **Acknowledge in one sentence, then go quiet.** dots answers a task with one sentence that
   names the plan (seen); Grok Bot comes back "only when something needs your approval"
   (stated); Muse's design director treats visible reasoning as a latency workaround Muse
   does not need (stated, interview notes).
2. **Progress goes in a status line, never in messages.** Grok Bot keeps a status line in a
   Slack thread during long steps (stated, changelog via snippet); Muse shows a snippet under
   the avatar (stated); dots keeps progress in an Activity view (stated).
3. **Tool steps sit behind a tap.** Muse layers the same activity as an emoji, a task list
   and raw logs (stated); dots in Activity (stated); Grok gives an action log when asked
   (stated). The message carries the outcome only.
4. **Lead with the result.** Grok's own advice is to "lead with the result you need"
   (stated); dots' examples are one or two sentences a turn (seen).
5. **Prose in chat; structure in a page or card.** Muse turns "wrong shape" answers into
   artifacts (stated); no dots example message has a list (seen); Grok shows results as
   cards (stated). Claude's published system prompt asks for prose and the minimum
   formatting in conversation (stated).
6. **One thought per message.** Muse's bubbles "mark where one thought ends" (stated).
7. **One question, when it matters, after trying first.** dots and Muse ask for access when
   it becomes relevant (reviewer); dots checked the calendar before asking (reviewer);
   Claude's prompt asks at most one question per response (stated).
8. **Consequential choices on a card.** Grok's draft and action cards, dots' sign-in card,
   Muse's approval cards (stated, seen).
9. **A blocker is a plain handoff.** Grok "hands those steps to you" (stated); dots' errors
   are one short line (reviewer); Muse never surfaced a terminal or a confusing error
   (reviewer).
10. **No talk of the machinery.** None of the three explains context windows in chat; dots
    and Grok explain memory limits in their docs, and Grok tells users to have the bot
    reopen current data (stated). Muse avoids words like "tools" and "connectors" (reviewer).
11. **Own mistakes briefly, and stay honest.** dots: "Your dot can make mistakes" (stated).
    Do not copy Muse's reported instruction to stay quiet about a real limit (TIME,
    reported).

## 2. The three products

| | Grok Bot (xAI) | dots (OpenAI) | Muse (Meta) |
| --- | --- | --- | --- |
| Framing | "Message them like a colleague" (stated) | Always-on agents in one thread (stated) | "You are not a chatbot" in its instruction files (TIME, reported) |
| Message length | Not documented; one notification per reply (stated, via snippet) | One or two sentences per turn in every example (seen); "fast and concise" (reviewer) | Not published; one thought per bubble (stated) |
| Lists and markdown | Not documented for chat; structure goes into result cards and files (stated) | No list in any example (seen) | Long or structured answers become artifacts (stated) |
| Progress | Desktop transcript shows tool activity (stated); in Slack a thread status line (stated, via snippet); action log on request (stated) | Not inline: the dot's Activity view (stated) | Snippet under the avatar, full log one tap away (stated); three layers of detail (stated) |
| Visible thinking | Not described | Not shown (inferred from examples) | None by design (stated, interview notes) |
| Before work | Not documented; comes back for approvals (stated) | One sentence restating the plan, then silence (seen) | Not published; reports back and checks at forks (reviewer) |
| Questions | Questions, forms and approvals are their own items; Slack action cards only the owner answers (stated) | "When a decision needs you" (stated); sign-in card (seen) | When access becomes relevant (reviewer); approval cards in the client UI (stated) |
| Limits and errors | Hands blocked steps to you; reports failure rather than old data (stated) | Short error lines (reviewer); completion "doesn't by itself confirm" delivery (stated) | No terminal or confusing errors exposed (reviewer) |

The owner's own Grok Bot conversation shows the same shape: a short acknowledgement that
names the plan ("I'm reading through the Hush site first … then I'll come back with a growth
plan"), a result that leads with the point ("Read it, and the pitch is clear: …"), and short,
opinionated answers ("No, I'd skip it."). Lists appear only where the owner asked for options
(handle suggestions, bio variants).

## 3. Hush before this branch

A real Hush reply, abridged: it opened with "Let me look — I don't have that command's output
in front of me anymore", explained what was or wasn't "in my context", listed missing and
present command-line tools as dash bullets, then gave the result, a correction and two
questions. Every habit the rules above avoid is there: process narration, talk about its own
context, an inventory, bullets and em dashes, several questions.

What produced it:

| Source | What it did | Rule broken |
| --- | --- | --- |
| Grounding paragraph, `instructions.ts` | "Past tool results and screenshots may be absent from later context" and "Explain a limitation…" were stated as facts with no word on keeping them out of the reply, so the model told the owner | 10 |
| Model history, `modelHistoryText` in `chat.ts` | Every earlier reply the model reads, in its own voice, ends with "Tool inputs, results and screenshots are not retained in this history" | 10 |
| Chat paragraphs, `instructions.ts` | Allowed "brief updates" mid-work and "structure when it helps"; said nothing about lists, dashes, inventories, or where the answer goes | 1, 4, 5 |
| Playbooks, `skills-catalog.ts` | Eight "How to reply" sections prescribed report shapes: "Counts first …", "Totals first …", "one line each" | 4, 5 |
| Chat view, `ChatThread.tsx` | Tool calls were hidden, but every text block between calls showed as its own bubble, so the step narration became messages | 2, 3 |

What was already right: replies arrive whole (no token streaming); one status line under the
reply says what the bot is doing; cards carry questions and approvals; Copy, previews and the
model's own history already keep only the answer after the last working tool call
(`narrationBoundary`), so only the chat view still showed the notes.

## 4. What this branch changes

**Prompt** (`packages/core/src/instructions.ts`, ordinary chat only; the browser slot's "Nobody
is reading along" report and every scheduled behaviour are unchanged):

- Voice: talk the way a capable colleague messages in Slack; lead with the answer, the result
  or the decision needed; short plain sentences; a straight opinion when asked.
- Format: ordinary replies are prose, with no headings, bold labels, bullet or numbered lists,
  and no em or en dashes. A short list only when the owner asks for options or variants, or the
  content really is a list. No inventories, logs, paths, sizes or command names unless the
  owner needs them to act.
- Work: one optional short line before longer work, then no commentary; words between tool
  calls are folded away, so the answer comes after the last call. Never narrate the process or
  the bot's own state (context, memory, what it can see); check again instead. A failure is
  what it means and what happens next, not the diagnostic trail. At most one question, at the
  end.
- Grounding: every honesty rule stays. One sentence is added: the rules decide what the bot
  checks and claims, not what it talks about, so it never tells the owner what is or isn't in
  its context, only what it found.
- Playbooks: "a playbook's How to reply says what to cover, not a layout: say it in
  sentences", and the eight report-shaped sections are rewritten to lead with the one thing
  that matters and point to the page for the rest.

**History** (`packages/core/src/chat.ts`): the recorded-activity note keeps its facts and adds
that it was never shown to the owner, so the bot checks again instead of mentioning a missing
result.

**Chat view** (`apps/web/src/lib/message-content.ts` `replyLayout`, `apps/web/src/ChatThread.tsx`):

- Words before the first working tool call (the acknowledgement) and after the last one (the
  answer) are messages. Words between are working notes.
- Once the reply settles, its working calls and notes fold into one quiet line at the place of
  the first call: a chevron and "4 steps", closed. Opening it lists the calls by name (repeats
  counted, a failed or stopped call marked) and the notes in muted type. Nothing inside renders
  until it is opened.
- While the run works, words after the first call wait (another call may follow them), unless
  a card already closes the reply; the status line says *Thinking* rather than *Typing* for
  them, since nothing will appear at once. Words before the first call still read *Typing* and
  land as a message.
- A settled reply that never answered after its last call keeps its last note as the answer:
  those were its last words.
- Workflow replies (the research card) keep their own rule: the card tells the work.

**Tests**: `packages/core/src/instructions.test.ts` (voice, format, no-narration and grounding
sentences, the browser slot untouched), `packages/core/src/chat.test.ts` (history note),
`packages/contracts/src/skills.test.ts` (no report shapes in any playbook),
`apps/web/src/lib/message-content.test.ts` (`replyLayout`) and
`apps/web/src/chat-stream-rendering.test.tsx` (live and settled replies, the folded line).

## 5. Not done, and why

- **No post-processing of the model's words.** Stripping dashes or bullets in the client would
  rewrite what the bot said and break the owner's real lists; the prompt carries the rule.
- **The live steps line.** The fold appears when the reply settles; while it runs, the status
  line is the one moving thing. A live, openable log (Muse's "one tap away") is follow-up 8 in
  the Muse study.
- **Splitting an answer into several bubbles.** One thought per message holds already: the
  acknowledgement and the answer are separate bubbles, and cards are their own.
- **Measuring the change.** The prompt is tested for its wording, not for the model's
  behaviour. A small offline evaluation (a fixed set of tasks, scored for narration, lists,
  dashes and questions) is the next step, run against the pilot's default models.

## Sources

Vendors:

- xAI, Grok Bot launch: https://x.ai/news/introducing-grok-bot
- Grok Bot docs: https://docs.x.ai/grok-bot · chat and collaboration
  https://docs.x.ai/grok-bot/chat-and-collaboration · files and results
  https://docs.x.ai/grok-bot/files-and-results · bots https://docs.x.ai/grok-bot/bots · mobile
  https://docs.x.ai/grok-bot/mobile · skills and routines
  https://docs.x.ai/grok-bot/skills-routines-and-automations · settings and notifications
  https://docs.x.ai/grok-bot/settings-and-notifications · computer and apps
  https://docs.x.ai/grok-bot/computer-and-apps
- Grok Bot changelog (403; search snippets only): https://x.ai/changelog/bot
- OpenAI, dots: https://learn.chatgpt.com/docs/dots · channels
  https://learn.chatgpt.com/docs/dots/channels · tasks and memory
  https://learn.chatgpt.com/docs/dots/tasks-and-memory
- Meta, "How We Designed Muse": https://introducing.muse.ai/
- Meta, Muse security: https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse
- Anthropic, Claude system prompt release notes:
  https://platform.claude.com/docs/en/release-notes/system-prompts/claude-opus-5-5
- Slack, AI apps best practices: https://docs.slack.dev/ai/ai-apps-best-practices

Reviews and press:

- MacStories, dots first look: https://www.macstories.net/stories/openais-dots-a-first-look/
- TechCrunch on dots: https://techcrunch.com/2026/09/29/openai-launches-dots-its-bubbly-agentic-avatar/
- TIME on Muse's instruction files: https://time.com/article/2026/10/06/meta-muse-ai-agent-privacy/
- Lenny's Newsletter (show notes only): https://www.lennysnewsletter.com/p/how-meta-designed-muse-an-ai-agent ·
  https://www.lennysnewsletter.com/p/muse-review-the-personal-ai-agent ·
  https://www.lennysnewsletter.com/p/how-i-ai-how-meta-designed-muse-with ·
  https://www.lennysnewsletter.com/p/i-tested-grok-bot-grok-46-and-cursor
- Vellum on Grok Bot: https://www.vellum.ai/blog/official-grok-bot-breakdown
- Composio on Grok Bot: https://composio.dev/content/guide-to-frok-bot

Could not be read: https://ai.meta.com/muse/ (rendered by script), the OpenAI Model Spec
(https://model-spec.openai.com/, fetch failed).
