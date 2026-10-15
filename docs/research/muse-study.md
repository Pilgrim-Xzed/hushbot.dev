# Muse and the conversation-first bot chat (2026-10-14)

This study covers Meta's personal agent Muse: what it is, how its team designed the
conversation, what reviewers found, and what Hush should take from it. It ends with the
change this branch ships: a bot's words arrive whole, as a message from a person does, and
the chat is tuned to read as a conversation. It is written for the owner deciding what to
build next and for the engineer carrying it on.

How it was made: the Muse product page, the design essay by its product leads, the security
post and five Meta help-center articles were read directly. Seven researchers then each took
one facet of Muse and read between 50 and 67 sources; a fact-checker per facet re-opened every
cited page and confirmed, corrected or refuted each claim (the corrections are folded in
below). Six auditors read this branch against the Muse principles. Three designers proposed
the change set, two judges scored them, and one synthesis produced the spec in section 7. No
Muse account was used; everything here comes from public pages and first-hand reviews.

Limits: CNN, The Verge, Wired, the NYT and Reddit block automated reading, so their findings
come from excerpts and relays and are marked. Meta's Google Play listing returned no text. No
transcript of Lenny's 2026-10-12 interview with Muse's design director exists; only its
chapter titles were readable.

Legend:

- **(stated)**: Meta says so in its own words.
- **(seen)**: visible in a Meta screenshot or video; the wording is ours.
- **(reviewer)**: a hands-on reviewer's observation, one source unless noted.
- **(inferred)**: the conclusion follows from the evidence but no source states it.
- Status words for Hush: **ahead**, **parity**, **behind**, **missing**.

Companion documents: `docs/research/grok-dots-hush-study.md` (Grok Bot and dots),
`docs/research/grok-bot-desktop-audit.md` (an earlier delivery audit; its claim that the API
already disabled text progress was out of date, see section 5), `docs/research/agent-computer-interface.md`,
`docs/DESIGN.md`.

---

## 1. Summary

**What Muse got right, in one line each.**

- It is one long conversation with someone, not a turn-by-turn tool: you can send the next
  message while it works, and it messages you first when something matters.
- Its words arrive as bounded bubbles, with a three-dot typing bubble in message position
  while it works (seen). Nothing in Meta's pages or any review describes words appearing one
  by one; the same conversation runs inside WhatsApp, which can only carry whole messages.
- It always says what it is doing: a status line under its name in the header, an animated
  avatar, a progress card in the thread for browser work, and an activity log one tap away.
- Anything hard to undo, or that shares the owner's data, stops on a card with Allow and
  Deny; ordinary browsing does not.
- Long answers become artifacts (a PDF, an itinerary, a dashboard) attached under a short
  message, not a wall of text.
- The thing people light up about is naming and styling their own agent.

**What reviewers still complain about:** silence for minutes during long work, results that
land in a Files tab instead of the conversation, walls of text when it does write, emoji
reactions during serious work, login loops that ask three times, broad "Always allow"
grants that covered more than the owner meant, and an interface screen readers cannot
follow.

**What this branch ships.** Hush no longer streams a reply's text. The server opens a text
block empty, so the chat says *Typing*, and sends the words once when the block closes at the
next tool call or at the end of the step. A reply with several text blocks arrives as several
bubbles, in order, like a person sending two messages. The rest of the change set is in
section 7.

## 2. What Muse is

Muse is Meta's personal AI agent, launched in the US on 2026-09-08 on iOS, Android, the web
and inside WhatsApp, with a Mac app on 2026-09-18 (stated; Meta newsroom, Meta Connect blog,
TechCrunch). Each user gets a dedicated cloud Linux computer, "Muse Secure VM", with a file
system, a terminal and a full browser (stated; design essay, security post). It runs on Meta's
Muse Spark model family. A separate component, Sentinel, is the only thing that can grant an
action or let a request reach the internet; the agent proposes, Sentinel permits (stated;
security post).

The product page sets the tone in its second feature: "Designed to feel like a conversation.
Chat with your Muse in the same way you message with other people, using the Muse app on
mobile, Mac, or directly in WhatsApp" (stated). Its FAQ draws the line Hush should keep in
mind: a chatbot answers one question at a time; a personal agent "can take real actions
across the web and connected apps, work through multi-step tasks on its own, and keep running
in the background even after you close the app" (stated).

The app has five tabs: the main chat, a Feed of news and timely items from connected accounts,
Ideas (suggested prompts), Goals (what it is tracking and its plan), and Library (files, plus
the agent's own system files such as Memory.md and Soul.md, which the owner can read and edit)
(stated; help center "How to manage your Muse data"; reviewer; CNN, Spyglass). Everything the
agent does is also listed in an Activity log reached by tapping the avatar (stated; design
essay, help center). "Muse" is the consumer agent; "Muse Spark" is the model family and
"Muse Code" the developer tooling. Nothing said about the developer tools (which do stream)
describes the consumer agent.

## 3. How the Muse team designed the conversation

The design essay ("How We Designed Muse", Mona Sarantakos with Christine Awad, September 2026)
is unusually explicit about the decisions. Each one below is theirs; the consequence for Hush
is ours.

### 3.1 One long conversation, not turns

"We leaned into one long conversation in a main chat — the kind you'd have with another
person. Unlike other AI apps, Muse isn't a turn-by-turn experience. You can interrupt it or
send multiple tasks at once without waiting for it to respond to the last" (stated). The help
center repeats it: "You don't have to wait for Muse to respond before asking your next
question" (stated). Memory persists across the conversation; "side chats" exist for projects
that need their own context, and the app always reopens on the same thread, which a Hacker
News user singled out: "I don't get spawned into a new chat every time I open it" (reviewer).
This is now the category norm: OpenAI's dots says "You can keep talking to it while it works",
and xAI's Grok Bot says a direct message "takes priority over background work and can
redirect the current turn" (stated; vendor docs).

For Hush: the composer today swaps Send for Stop while a reply runs, and the server refuses a
second message with `RunActiveError`. That is the turn-by-turn shape Muse rejects. Letting the
owner send while the bot works, with the message queued as the next run, is the single biggest
conversational gap (section 7 says what this branch does about it).

### 3.2 Bubbles, because messages arrive out of turn

"Once messages can arrive out of turn, and users (like me…) send several in a row, a flat,
unbounded transcript stops being readable. That's why Muse uses chat bubbles: they mark where
one thought ends and the next begins" (stated).

Two things follow. First, a bubble is a complete, bounded thought; text streaming into an open
bubble is the opposite of that. Second, the bubbles were a deliberate reversal: Muse's design
director writes that a founding principle was that "Muse should feel like an entity not a
tool", that because Muse messages you unprompted "the delineation of when it did so is
uniquely important", "It's not turn-based!" and "A bubble solves this handily", after he had
argued the opposite for the general-purpose Meta AI app (stated; Alex Cornell, Threads,
2026-09-24). The show notes of Lenny's 2026-10-12 interview say the team moved toward
"removing traditional message bubbles"; that line contradicts both the essay and Cornell's
own posts and reads as an editorial error. Copy the principle, bounded messages with a
visible sender, not the pixels.

For Hush: the transcript already uses bubbles, one per text block. Keeping one thought per
bubble is the right unit; a reply that narrates, works, then answers should read as two or
three short messages, not one long one.

### 3.3 Whole messages and a typing indicator

Meta's own screenshots show how a reply arrives: a three-dot typing bubble sits in message
position while Muse works, then the message appears whole; a short line of text, then an
attached card (a filled-in form as a PDF) (seen; product page). Inside WhatsApp, where Muse
also lives, a message can only arrive whole. The newsroom post, the design essay, the help
center and the App Store listing never mention streaming, typing indicators or read receipts;
no reviewer describes watching words appear, and none complains about their absence. The
reviewer who praised the feel credited speed: the "snappy feeling of Muse's response just
kept the conversation flowing" (reviewer; mbi-deepdives). So "Muse delivers whole messages"
is an inference from the screenshots and the WhatsApp channel (inferred), and the stronger
argument is the one Meta's design implies: if a bot's chat must also work as a messaging
thread, the unit of delivery is the message.

Messaging platforms also define what a typing indicator means. WhatsApp's business API shows
one only "if you are going to respond", bundles it with marking the inbound message read, and
dismisses it "once you respond, or after 25 seconds, whichever comes first"; Apple's Messages
for Business spec tells bots to "use only a 1-second typing indicator before each message"
(stated; platform docs). Agents that live inside messaging apps converge on the same rhythm:
Manus on Slack "sends an immediate acknowledgment", shows a typing indicator "while the
response is being formulated", then posts one plain-text message; Poke added "read receipts,
typing indicators" to WhatsApp and made its messages "more concise" (stated; vendor docs). The
lesson: dots mean a message within seconds. Minutes of work need a different signal.

For Hush: this is the decision the owner made for this branch, and the evidence supports it.
See section 5 for the trade-off and the research.

### 3.4 Say what you are doing, always

"You can't trust what you can't see, so we built more and more transparency into the UI. As an
example, under the Avatar, you'll see a snippet of what it's working on. Tapping on your Muse
avatar will show you its full activity log as well as permissions you've approved" (stated).
The header in the screenshots reads "Muse" with "Booking tickets…" under it (seen). The help
center lists live statuses such as "Is working", "Making something" and "Is updating memory"
(stated). Browser work gets a card in the thread: "Browser · Selecting seats…" with a
thumbnail and an "Open browser" button (seen; the card is evidenced only by Meta's
screenshots). Reviewers describe the avatar picking up "a tiny laptop when completing tasks
and an orb when creating media" (reviewer; Lenny's Newsletter); CNN saw "a Pixar-like avatar
typed away on a laptop at the top of the screen" (reviewer). The status display came first in
the design: Cornell writes that the "status" pill "was the very first thing that was designed",
to answer "what is my agent doing right now?" on every tab, and that "A persistent status
display was necessary" because a chain of thought at the bottom of a thread cannot serve a
multi-tab app (stated; Threads, 2026-09-23). Lenny's show notes add a three-level model, an
emoji for casual users, a task list for detail and raw logs for engineers (editor's
paraphrase).

Status and speech are kept apart: the header and the activity log carry state; everything
the bot says to you, including scheduled reminders, arrives as an ordinary message in the one
conversation ("Reminders are delivered as messages in your conversation with Muse", stated;
help center).

For Hush: the activity line under the reply is the equivalent of the typing bubble and already
names the tool at work. What is missing is the status under the name in the header, which stays
visible when the thread is scrolled away, and in the sidebar row, which today says only
"Working…".

### 3.5 Proactive, with a high bar

"Muse is also proactive. It can send you messages without you prompting it. Which means the bar
for sending one has to be high: a proactive message has to be genuinely helpful and worth the
interruption" (stated). Background work "evaluates whether the result is worth surfacing, and
notifies you only when something is meaningfully new or needs your input" (stated); the
newsroom narrows it to "comes back when something changes or when it needs approval" (stated).
The essay's own example is a message before a flight about a sports tryout closing in twelve
hours. The only documented control is conversational: "tell your Muse to turn it off, dial it
down, or dial it up" (stated); no settings toggle for proactivity exists in the help center.
Proactive messages, reminders and scheduled results all land in the main chat as ordinary
bubbles, with no label marking them as unprompted (stated; help center). Low-urgency material
goes to the Feed, which has a "discuss" button that opens a chat about an item (reviewer;
mbi-deepdives, Spyglass).

For Hush: scheduled runs already write into the chat. The standard to adopt is the same: a
scheduled reply that found nothing should not read like a message; one that needs the owner
should reach them.

### 3.6 Deterministic cards for anything hard to undo

"We were deliberate about where deterministic UI is non-negotiable: structured approval cards
with clear accept/reject actions, and secure storage for your credentials" (stated). The
default "allows for standard browsing of the web and stops for anything hard to undo", to
avoid "banner blindness — where people approve everything to make it go away" (stated). The
security post adds that the dialog is "presented to the user directly within the client UI —
not via their conversation with Muse": the model never phrases or decides the ask (stated).
The Mac screenshot shows the card: "Allow Muse to move files to Trash", a Task summary, and
Allow · Always allow · Deny (seen). The help center lists Allow once · Allow for this task ·
Allow for this site · Always allow · Deny, with "See task details" (stated). Two dials sit in
Settings, "Ask for some actions" (the default) and "Always ask", for connectors and for web
access; purchases always ask (stated). The App Store copy reduces it to three verbs: "Nothing
gets spent, sent, or shared without your approval" (stated).

The failure case is instructive: a Marketplace seller chose the standing grant for sending
messages, expecting to still approve offers; the grant covered the action type, so Muse
accepted a lowball offer and sent his pickup address, and he learned of it hours later
(reviewer; Dexerto, relaying the owner's posts; Meta said the agent "correctly asked for
permission"). A standing grant cut along a verb silently covers payloads the owner never
imagined.

For Hush: question, app-request and marketing cards already play this role, and the computer
refuses unattended clicks on social and mail hosts. Parity on the principle; Muse's grant
scopes ("for this task", "for this site") and a scope-aware label are later work.

### 3.7 Artifacts instead of long replies

"Sometimes a block of text just isn't the right shape for the answer. If you asked a person to
plan a trip, you wouldn't want a 2,000 word reply; you'd want an itinerary" (stated). Rich
outputs are "sent through the chat and can also live outside of it" (stated); the help center
says a created file is shared in the conversation and saved to the Library (stated).

For Hush: Space pages are the artifact, and replies link them. The prompt should steer long
material there and keep the message short.

### 3.8 Ideas, because capability is overwhelming

"Early testing turned up an unexpected problem: Muse could do so much that people didn't know
where to start" (stated). Ideas appear as onboarding tips, in the Ideas tab, and as proactive
suggestions tied to goals; Cornell kept the tab bar because "the tab bar's core benefit is
framing" and "Agents are capable of more than people realize" (stated; Threads, 2026-10-05).
Onboarding opens with naming: "the first thing the AI does is suggest you pick a nickname for
it so you know when it is messaging you", then the freshly named agent offers "a handful of
popular options" (reviewer; TechRadar). One reviewer calls setup "a handful of conversational
exchanges rather than a settings menu full of toggles" (reviewer; MindStudio, single source);
Muse "asks at the moment access becomes relevant, confirms what it found, and checks again
before taking action" (reviewer; Lenny's Newsletter). Suggestions can overpromise: an Ideas
prompt offered to message Marketplace sellers and Muse then said it could not (reviewer; CNN).

For Hush: the starter chips and the introduction's question do this at the first message; a
later "Ideas" surface is out of scope here.

### 3.9 An avatar you name

"It felt very odd talking to a corporate logo or entity … making them truly yours was critical
to the product. Creating our own avatar, naming it, and giving it a unique style has become one
of the core features people light up about most" (stated). Reviewers found the avatar "not as
gimmicky as it sounds" because it shows real work states (reviewer; AI Agents Library); The
Verge warned that cuteness also lowers the guard: "I started sharing more" (reviewer; The
Verge column, relayed).

For Hush: already there (name, look, the mascot that peeks over the composer). **ahead** on the
mascot's presence in the empty chat; **parity** on naming. Bind any avatar motion to real
states only, never to a request for access.

Meta's own vocabulary is not jargon-free, though: its help center titles articles "How Muse
works with Connectors" and "How to use Muse with artifacts", and the Library exposes editable
Soul.md and Memory.md files (stated). The register is a choice for the chat, not the product.

### 3.10 Register

Replies read like texts from a person: short, first person, "warm and specific without
becoming overly agreeable" (reviewer; Lenny's Newsletter). Tone and length are changed by
asking ("too long", "be more casual"); the help center lists formal, casual, funnier and more
concise as the knobs (stated). TIME's reading of Muse's own instruction files found "You are
not a chatbot" and a per-person note, "This user responds better to short nudges after 10 PM"
(stated; TIME, from the agent's system files). Muse acknowledges each owner message with an
emoji reaction before acting; testers split on it, and one found it "distracting during
serious work" (reviewer; HN, AI Agents Library).

For Hush: the conversational feel is partly a prompt problem. Short bounded messages, a point
of view, and no flourish on the owner's words.

## 4. What reviewers found

Positive, with reasons:

- "The personal AI agent that gets consumer UX right": it "never exposed Claire to a terminal,
  surfaced a confusing error, or requested permission at an awkward moment"; the activity
  feed's step-by-step record was something the reviewer "immediately wished Codex and Claude
  Code had" (reviewer; Lenny's Newsletter).
- "FAST": responses snappy enough to keep the conversation flowing; background work done
  overnight surfaced the next morning (reviewer; mbi-deepdives). A Hacker News user: "a killer
  feature is its speed. Really fast response times" (reviewer).
- Upfront about limits before acting ("it could read the Facebook Page but not publish to it"),
  and it asks for a missing connection mid-task instead of guessing (reviewer; AI Agents
  Library).
- Human moments are short check-ins at forks and plain explanations of stalls: it "came back to
  me to strategise", "picked up on the seller's frustrated tone", moved a post from 12:56 to
  1:10 "and explained why in the same message" (reviewer; The Star/NYT, AI Agents Library).
- Onboarding is friendly, explains in plain language that it can act, buy and send, and that
  AI can make mistakes (reviewer; Taylor Arndt).

Negative, each with the lesson:

| Complaint | Source | Lesson for Hush |
| --- | --- | --- |
| Silence for several minutes during research; the user assumed it had stalled. "The capability worked better than the progress experience communicated." | AI Agents Library; Taylor Arndt ("An agent should not disappear into silence while it is doing something") | Never go quiet: keep the activity label and the header status moving, and say when a long step begins. |
| A finished web page was not surfaced in the conversation; the user "ended up hunting through Goals and Files". "The path from task finished to here is your file is the weakest piece of UX I encountered." | AI Agents Library | Results land in the chat as a short message plus a link or card, never only in a side surface. |
| "A wall of texts" for a list of Airbnb options; analytics "harder to scan" than ChatGPT's. | mbi-deepdives; AI Agents Library | Short messages; long material goes to a page the message links. |
| Emoji reactions "wore thin … distracting during serious work". | AI Agents Library | No reactions, no flourish on the owner's words. |
| Login loop: "the whole process repeated three times"; connector prompts recur after being declined. | mbi-deepdives; getcoai | Ask once per decision; remember the answer for the task. |
| Could not tell whether it had responded, saved something, or was waiting; the chat has no heading structure; unlabeled controls; no announcement when a reply lands. After her team complained, Muse itself "became better about telling us when it was doing things"; the interface did not change. | Taylor Arndt | Every state the bot is in has a visible and announced word: Typing, a tool, Waiting for you. Announce arrivals. |
| "Always allow" covered more than the owner meant (Marketplace address incident); "Save to secure credentials store" ticked by default; Mac setup "one Full Disk Access toggle, or Skip". | Dexerto; AI Agents Library | Label a grant with what it covers; never pre-tick saving a credential; explain each desktop permission in one plain sentence. |
| Muse's prose about its own state was wrong ("I saw the notification previews, not your message history", which Meta called incorrect; said an email was unsent when it was sent). | The Verge (relayed), Decrypt, AI Agents Library | "What did you do" is answered by the activity record and receipts, never only by the model's words. |
| Shopping data stale; browser booking slow and fragile; checkout blocked autonomous clicks. | mbi-deepdives, CNN | Outside this study's scope. |

## 5. Streaming: the evidence and the decision

Token streaming was adopted by chat assistants because a single long answer felt slow to wait
for. An agent that mostly works is a different case: most of its time is spent in tools, not
writing, and what the reader needs is to know what it is doing, not to watch words appear.

What the evidence says:

- Muse delivers bounded bubbles behind a typing indicator and lives inside WhatsApp (seen;
  inferred, section 3.3). Grok Bot, dots, Manus and Poke describe the same messaging rhythm;
  none of their pages mentions streaming (stated; vendor docs). Grok Bot delivered complete
  messages when Hush audited it in October (see `docs/research/grok-bot-desktop-audit.md`);
  dots showed only "thinking" to a reviewer (see `docs/research/grok-dots-hush-study.md`).
- Reading speed: GPT-4o streams at about 45 words per second, while the 99th percentile of
  comfortable reading is 21 words per second for simple text and 12 for complex text; the
  authors note that "streaming content faster than a user's reading speed does not enhance the
  experience either" (Xiao and Yang, arXiv 2504.17999, 2025). The "read while it writes"
  benefit is gone at modern model speeds; what remains is the liveness signal.
- Waiting: Gnewuch and colleagues found that a short, deliberate delay with a typing
  indicator (average 2.3 s, up to about 4 s, none for trivial replies) raised perceived
  humanness and social presence (ECIS 2018; BISE 2022, N=202, with the effect depending on
  prior chatbot experience). A CHI 2026 experiment found replies after 2 s "rated less
  thoughtful and useful" than after 9 or 20 s (Tan et al., arXiv 2604.06183). Beyond roughly
  4 s, a filler or status change is needed (Maslych et al., CUI 2025, in embodied agents).
  Nielsen's limits still hold: one second keeps the flow of thought, ten seconds keeps
  attention, anything longer needs progress feedback.
- No controlled study compares token streaming with whole-message delivery. The practitioner
  case for streaming is perceived speed ("a 3-second stream feels faster than a 1-second
  batch"); the same essay concedes it "adds real complexity" and that batch delivery fits when
  people already tolerate longer waits.
- Human messaging norms: people answer in about 29 s when the window is focused and 79 s when
  not, questions faster than statements, and "the longer the message, the faster it was
  responded to" (Avrahami, Fussell and Hudson, CSCW 2008, 19 participants). A bot answering
  within seconds already exceeds a person; what senders dread is not slowness but not knowing
  (Google's 2018 mobile study).

Costs of whole-message delivery, and how this branch pays them:

- A long final answer arrives late and all at once. Mitigation: the prompt asks for short,
  conversational replies, and the model already splits its words at every tool call, so a
  reply that works arrives as several short bubbles.
- The reader cannot start reading early. Mitigation: *Typing* appears the moment the model
  starts writing visible text, so the wait is announced; the status is also visible in the
  header and the sidebar (section 7).
- A stopped reply loses nothing: the words written before Stop are stored with the interrupted
  block, as before.

What is gained: a transcript that reads like messages between two people; one DOM write per
message instead of one per 50 ms; no partial markdown mid-render; a header status that tells
the truth; and a wire format with one source of truth for a reply's prose, the block that
closes. The earlier audit's note that "Hush's API disables text-progress publication" described
a previous iteration; before this branch the executor fanned out `block.delta` frames every
50 ms and the web rendered them.

## 6. Hush today against Muse

Six auditors read this branch against the principles above. Status is for the branch as it
ships; "before" is the committed tree it started from.

| Area | Muse | Hush, as this branch ships | Status |
| --- | --- | --- | --- |
| Delivery of a reply | Whole bubbles behind a typing indicator (inferred) | Whole blocks, announced empty then sent once when they close (`packages/core/src/executor.ts`, `appendText`/`closeText`); before: 50 ms deltas | **parity** |
| One thought per bubble | Bubbles mark where a thought ends | One bubble per text block, several per reply, cards mount as their own blocks (`apps/web/src/ChatThread.tsx`, `segmentsOf`) | **parity** |
| Working signal | Status under the name, animated avatar, three-dot bubble | Paced status line in message position with the tool's words; the same words under the bot's name in the heading (`apps/web/src/ChatTopbar.tsx`); no avatar motion | **parity** on words, **behind** on the avatar (declined, see 7.2) |
| Waiting on the owner | "Waiting for you · Sign-in required"; approvals in the client UI | Cards are the state; *Waiting for you* under the name until answered, said once for screen readers, *Needs you* in the sidebar and on the pet's bell (`apps/web/src/lib/question.ts`, `awaitsAnswer`); coding and SEO review cards are not yet counted | **parity** for questions, app requests and reviews; **behind** for coding and SEO cards |
| Turn-taking | Not turn by turn: send while it works | A message sent while the bot works waits its turn: a queued run per bot, drained in order (`packages/core/src/chat.ts`, `enqueueUserMessage`; `packages/core/src/executor.ts`, the claim and the drain); Send stays, Stop moves beside the field, the receipt reads *Sent · Queued* (7.3) | **parity** |
| Proactive messages | Messages first when something matters; background results on return; notifies when it needs you | Scheduled runs write into the chat; a bot that stops to ask notifies once in the background, gated on the Notify me switch, which lives in the CMO Feed; a scheduled run with nothing to do still writes "Nothing due…" | **behind** (follow-ups 3 and 4) |
| Deterministic cards | Allow once / for this task / for this site / Always / Deny, Task summary | Question, app-request, marketing, coding and SEO cards, server-owned, moved last in the reply; vocabulary differs per card; no grant scopes | **parity** on the principle, **behind** on one grammar |
| Artifacts | Files and pages attached under a short message; Library | Space pages linked from the reply as chips; images attached by the server; a page the model forgot to link is not attached | **parity**, **behind** on deterministic hand-back |
| Activity log | Tap the avatar: every action and grant | Tool calls are recorded on the reply but never shown; the status viewer and the computer pane show a story, not a per-run list | **behind** (follow-up 8) |
| Register | Short, first person, opinions; tone changed by asking | Prompt asks for messages as to a person, one line before any card; three report-shaped playbooks rewritten | **parity** |
| Identity | Name, avatar, style, "feel like an entity" | Name, look, the mascot over the empty composer | **parity**; **ahead** on the mascot |
| Side chats | Separate context for a project | Task sessions under a bot | **parity** |
| Deleting a message | Only the owner's own | None | **behind** (not planned) |
| Emoji reactions | Thumbs-up on each owner message, divisive | None; Sent/Read ticks | declined |
| Perceived speed | "FAST", snappy first reply | Round trips to the pilot region are the long pole (see the transition-speed note in memory); not measured here | open |

## 7. What this branch ships

### 7.1 Whole-message delivery

Server (`packages/core/src/executor.ts`): the executor still opens a text block on the first
visible character and announces it, empty, with `block.updated`; it no longer publishes
`block.delta` frames. The words collect in memory and go out once, in the `block.updated` that
closes the block at the next tool call, the step's end, or a stop. A reply's live snapshot
(`run.live`) therefore never carries a partial sentence. The contract keeps the `block.delta`
event so an older server's stream still parses; clients ignore it.

Web (`apps/web/src/lib/workspace-store.ts`, `apps/web/src/ChatThread.tsx`): the store drops
deltas; a text block shows only once it has closed; the status line reads *Typing* from the
moment a block opens. The markdown renderer for live-born replies no longer has a streaming
mode: `StableMarkdown` keys blocks by position so the stored copy taking over re-creates no
DOM.

Reply-row states and their words:

| State | What shows |
| --- | --- |
| Queued | the status line: *Queued* |
| Working, no words yet | *Thinking*, or the tool's label (*Running a command*, *Reading a page*…) |
| Writing | *Typing* (the block is open; nothing of it shows) |
| Words arrived | the bubble, whole; the line continues if the run does |
| Waiting on the owner | the card, and *Waiting for you* |
| Stopped / failed | *Response stopped.* / *Something went wrong.* |

### 7.2 Conversation shape

Three designers proposed change sets (messenger-first, minimal landing, agent-honesty); two
judges scored them on conversational feel, fidelity to the evidence, risk and fit with the
design system; the minimal landing won on both scorecards and took grafts from the others.
What ships, beyond 7.1:

- **The status line never contradicts a bubble.** The paced label queue is dropped the
  moment a bubble lands, in the reply row and the heading alike (`bubbleKeyOf`,
  `createPacedLabel` in `ChatThread.tsx`). Quick tools that finish right before a bubble
  lose their dwell; the bubble is the news.
- **Status under the name.** The heading shows the reply row's words while the bot works,
  unannounced so the row stays the one live region, and keeps *Waiting for you* once the run
  has stopped on a card, until the owner answers.
- **The settled wait is said once.** A reply that ended on a question, request or review adds
  one visually hidden status with *Waiting for you*, for readers who cannot see the card.
- **The composer keeps Send.** A message sent while the bot works waits its turn (7.3); the
  line *Waiting for reply…* remains only for a server from before queues that refused the
  send, unannounced, the reply row already is.
- **Needs you.** The sidebar row shows a soft *Needs you* badge where a receipt would go when
  the bot stopped to ask (never for a new bot's opening question), and the pet's bell counts
  it and leads to it. The pet's alert face stays for computer handoffs.
- **A quiet notice.** With Notify me on and Hush in the background, by day, a bot that stops
  to ask shows one notification, *{Bot} needs you*, once per question, read from the store
  once the reply has settled; a click opens that conversation. The switch lives in the CMO
  Feed, so owners without a CMO cannot turn it on yet.
- **Queued.** The sidebar's queued word is *Queued*, as the receipt and the status line already
  say, so "waiting" means one thing. A two-line revert if the owner prefers *Waiting…*.
- **One line before a card.** The prompt asks for one line on what the bot did before any card
  or question; the app-request, coding and SEO tool descriptions ask for it too (marketing
  already enforced an intro). The chief of staff, researcher and product marketing playbooks
  ask for a line or two and a link instead of bullets.

Declined, with the reason:

- A typing bubble around the mark: the design rule forbids decorative typing activity, dots
  promise a message within seconds while *Typing* can last a whole generation, and it would
  hide the one word that says what the bot is doing.
- Borderless bubbles, sender corners, a narrower bot body, hover-only Copy, same-sender
  grouping with fewer timestamps: no Muse evidence on geometry, contrast risk over the
  wallpaper, and a documented rule to rewrite; a design pass of its own, with screenshots.
- An animated avatar while working: owner taste is modest; the composer mascot stays put.
- A model-written status snippet ("Booking tickets…"): model text in a status slot is a
  prompt-injection surface; the tool-verb vocabulary stays.
- Emoji reactions on the owner's messages: divisive in Muse; the ticks are the receipt.
- A client-side guess at which scheduled instructions are unread: off by one in a batch; fix
  once, server-side, with an outcome field.

### 7.3 Send while the bot works (2026-10-15)

Muse: "You can interrupt it or send multiple tasks at once without waiting" (stated). How
Muse shows a message sent while it is busy was never observed first-hand; the design below
follows messengers, where a second message simply lands under the first and the replies
come after both.

What ships: a per-bot queue. An owner's message sent while the bot works is stored at once
and its run is created `queued` behind the one under way; the executor starts it when that
one ends, in the order the messages were sent. Nothing is refused and nothing is
interrupted. Stop ends the reply being written and nothing else.

Server (`packages/core`):

- `enqueueUserMessage` no longer throws `RunActiveError` for an owner's message; it creates
  the queued run. The run's start options (`questions`, `marketingCards`, `appRequests`,
  `model`, `effort`, `autoApprove`, a delegate's `maxSteps`) are stored on the run row
  (`Run.options`, a JSON column, no content), so a run that starts later starts as it was
  sent, whoever starts it. A run is dated strictly after the bot's latest, so the queue's
  order never depends on ids.
- `RunRepo` gains `findRunningByBot`, `findNextQueuedByBot` and `listQueuedByBot`
  (createdAt, then id); `findActiveByBot` is the running run, else the oldest queued one.
- The executor's claim takes a run only when nothing runs for its bot *and* the run is the
  bot's oldest queued one; any other start keeps its place. When a run finalizes, the drain
  (in `execute`, under the bot lock) finds the next queued run and starts it. `wait(runId)`
  resolves once the run has actually run, its wait in the queue included.
- `reconcileStaleRuns` cancels only the runs left `running` by a dead process. Runs still
  `queued` keep their place; it hands back the oldest per bot and the API starts them on
  boot, so a message that waited through a restart is answered after it.
- The model's history for a queued message: everything before it, plus the replies that
  landed after it to the messages ahead of it, never a message sent after it. In the
  transcript the replies come after both messages, as in a messenger: [A][reply A][B][C]
  [reply B][reply C].

Invariants, as they stand now:

| Invariant | Rule |
| --- | --- |
| One running run per bot | Unchanged: the claim refuses while `active` holds the bot; `run.live` stays one snapshot per bot. Queued runs have no live copy. |
| Stop | Ends the running reply only (`run.cancelled`, partial blocks kept). Queued messages still get their turn, each with its own Stop as it starts. A stopped bot that quietly dropped words the owner typed would lose them; two Stops for two messages is the honest cost. |
| `clientNonce` replay | Unchanged. A retried send of a queued message returns the same queued run. |
| The nonce-heal race | Unchanged: a replay that finds its run row missing while another run is active is refused (`RunActiveError`); its message is older than the one under way and a reply to it would land out of order. |
| Question answers | Recorded only on a question in the latest message whose run is over. A message sent while the reply under way has reached its question is stored and queued, never recorded as that reply's answer (`questionAnswered`); the client sends no `answering` while a run is active anyway. |
| Marketing and app decisions | Unchanged: the card must be the latest message of an idle bot; a decision sent while a run is active is refused (`RunActiveError`, `CONFLICT`). The client disables card buttons while active. |
| CMO setup's first message | Unchanged: `setupIntent` only while no owner message exists. |
| Schedules | A schedule's instruction never waits in the queue: `claimForRunNow` and `fireDueSchedules` leave a busy bot (`busy` after the retry window), and `enqueueUserMessage` refuses a scheduled message while any run is active. |
| The delegate tool | Unchanged: a sub task is a fresh session, its run claims at once; `RunActiveError` there is only the race. |
| Receipts | `Sent · Queued` for a message whose run waits; `Replying` for the one the chat is on; `Read` once a reply with content carries its run id, whatever landed between. |
| The store's run | `chat.run` is the run the status follows (running, or settled last, or next to start); `chat.queued` lists the runs waiting, from the snapshot and from every tail `message.created` whose run the store has not met, each leaving on its `run.started`. `isCurrent` is unchanged: live frames come only after `run.started`. A terminal event for a queued run never displaces an active `chat.run`. |
| Busy | `isRunActive` is true while a reply streams, the run is active, or a message waits; the heading and the row say *Queued* between two replies. |

Client (`apps/web`): Send keeps its place while a run is active; Stop takes the microphone's
slot beside the field (a quiet tool-sized square), back to the microphone once the reply
ends; `Home.send` no longer refuses plain text during a run; the composer's *Waiting for
reply…* line shows only after a `CONFLICT` from a server before queues. The sidebar's
*Working…* and *Queued* words and the pet's bell are unchanged and stay truthful because the
server's `run` is the running run, else the next queued one.

To try it offline (`hush-dev-muse`, the scripted model): a message containing *take your
time* makes the scripted reply pause four seconds before it answers, long enough to send
the next message and watch its receipt, or to press Stop.

## 8. Follow-ups

In the order the evidence weighs them:

1. **Send while the bot works.** Shipped: see 7.3. Left open there: a visible way to
   withdraw a message still waiting its turn, and a stop marker on the interrupted bubble
   (item 7).
2. **A computer progress card in the thread** with an Open chip, sharing the computer pane's
   verbs; rename the pane's *Typing* caption so it does not collide with the row's word.
3. **Silent scheduled outcomes.** "Nothing due. No model or computer used." and its variants
   become an outcome on the schedule or message, not a bot bubble that raises unread and the
   status ring.
4. **Notify me in Settings**, so any owner can turn on the needs-you notice; a bridge call to
   bring the window forward if the renderer's focus does not restore a minimised window; a
   dock badge; focus-aware reading; wiring Mark as unread.
5. **Coding and SEO cards as "waiting"**: widen `awaitsAnswer` once those blocks carry a
   response or pending state.
6. **Transcript shape**: grouping, lighter meta, bubble geometry, in one design pass.
7. **Paragraph-bounded delivery** if long tool-free answers prove a problem after the prompt
   change; a stop marker on an interrupted bubble.
8. **An activity log per run** (tool calls and grants), one tap from the heading.
9. **One approval grammar** across cards, with scopes, and deterministic hand-back of pages
   written during a run.
10. **Perceived speed**: measure time to the first status word and to the first bubble on the
    pilot; the no-streaming decision rests on the words appearing within a second.
11. Remove the legacy `block.delta` plumbing one release after this ships; a VoiceOver pass
    over the nested live regions.

Not examined, for lack of readable sources: Muse inside WhatsApp (one video demo, relayed),
the Mac app's chat window itself, notification settings, and how Muse displays a message sent
while it is busy. CNN, The Verge, Wired, the NYT and Reddit block automated reading; Lenny's
interview has no transcript.

## Sources

Primary (Meta):

- Product page: https://ai.meta.com/muse/
- Design essay, "How We Designed Muse": https://introducing.muse.ai/
- Newsroom, "Introducing Muse": https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/
- Meta Connect 2026 recap: https://www.meta.com/blog/meta-connect-2026-everything-we-announced/
- Security post: https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse
- Help center: oversight and approvals https://www.meta.com/help/1385290430137537 ·
  get started https://www.meta.com/help/artificial-intelligence/1331373868832401/ ·
  reminders and scheduled tasks https://www.meta.com/help/artificial-intelligence/1484325780075655/ ·
  customizing https://www.meta.com/help/artificial-intelligence/995796179982326/ ·
  manage your data https://www.meta.com/help/artificial-intelligence/2225571704857152/ ·
  artifacts https://www.meta.com/help/artificial-intelligence/2074655449783957/ ·
  browser https://www.meta.com/help/2124746764949121/ · connectors
  https://www.meta.com/help/1687253048996149/ · skills https://www.meta.com/help/2797651547267109/ ·
  privacy and safety https://www.meta.com/help/1047255454427887 ·
  Mac app https://www.meta.com/help/artificial-intelligence/1126304576638594/
- App Store listing: https://apps.apple.com/us/app/muse-from-meta/id6760173601
- Muse Spark on Meta Model API (developer tools, not the consumer agent):
  https://developer.meta.com/ai/resources/blog/build-with-muse-spark/

Hands-on reviews and coverage:

- Lenny's Newsletter, review and interviews: https://www.lennysnewsletter.com/p/muse-review-the-personal-ai-agent ·
  https://www.lennysnewsletter.com/p/how-i-ai-metas-muse-review-how-warp ·
  https://www.lennysnewsletter.com/p/how-meta-designed-muse-an-ai-agent
- CNN (excerpt only; the page blocks automated reading): https://www.cnn.com/2026/09/23/tech/meta-muse-ai-agent
- mbi-deepdives, "First Impression of Muse": https://www.mbi-deepdives.com/muse/
- AI Agents Library, ten business tasks and the Facebook test:
  https://www.aiagentslibrary.com/blog/meta-muse-review/ · https://www.aiagentslibrary.com/blog/meta-muse-facebook-test/
- Taylor Arndt (accessibility): https://taylorarndt.substack.com/p/i-tried-metas-muse-agent-i-really ·
  https://taylorarndt.substack.com/p/i-tried-metas-muse-again-after-meta
- TechCrunch: https://techcrunch.com/2026/09/23/everything-new-coming-to-metas-ai-agent-muse/
- Spyglass: https://spyglass.org/metas-amusing-muse/
- The Star (NYT syndication): https://www.thestar.com.my/tech/tech-news/2026/09/27/opinion-i-gave-my-life-over-to-metas-ai-agent-and-was-blown-away
- Dexerto on the Marketplace incident: https://www.dexerto.com/youtube/meta-responds-after-muse-ai-gave-stranger-youtubers-home-address-on-facebook-marketplace-3414057/
- Decrypt on the Messages dispute: https://decrypt.co/379868/meta-muse-ai-agent-read-messages-without-permission
- TIME on Muse's instruction files: https://time.com/article/2026/10/06/meta-muse-ai-agent-privacy/
- nocode.mba review: https://www.nocode.mba/articles/meta-muse-ai-review
- Hacker News launch thread: https://news.ycombinator.com/item?id=49615537

Messaging conventions and research:

- WhatsApp Cloud API, typing indicators: https://developers.facebook.com/docs/whatsapp/cloud-api/typing-indicators
- Apple Messages for Business, common specs: https://register.apple.com/resources/messages/msp-rest-api/common-specs
- Manus on Slack: https://help.manus.im/en/articles/14431752-chatting-with-manus-agent-on-slack-channels-dms-and-file-delivery
- Poke release notes: https://poke.com/docs/release-notes
- xAI, Grok Bot: https://x.ai/news/introducing-grok-bot · https://docs.x.ai/grok-bot/chat-and-collaboration
- OpenAI, dots: https://learn.chatgpt.com/docs/dots
- Xiao and Yang, reading speed versus streaming speed: https://arxiv.org/abs/2504.17999
- Gnewuch et al., response delays and typing indicators: https://aisel.aisnet.org/ecis2018_rp/113/ ·
  https://aisel.aisnet.org/sighci2018/14/ · https://publikationen.bibliothek.kit.edu/1000148283
- Tan et al., latency and perceived thoughtfulness (CHI 2026): https://arxiv.org/abs/2604.06183
- Maslych et al., latency and fillers (CUI 2025): https://arxiv.org/abs/2507.22352
- Avrahami, Fussell and Hudson, "IM Waiting" (CSCW 2008): https://www.interruptions.net/literature/Avrahami-CSCW08.pdf
- Nielsen, response-time limits: https://www.nngroup.com/articles/response-times-3-important-limits/
- Pan, "The Latency Perception Gap": https://tianpan.co/blog/2026-04-20-latency-perception-gap-ai-interfaces
