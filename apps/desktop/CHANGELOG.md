# Hush bot desktop

Curated by hand: one `## <version>` section per release, short plain lines. `scripts/changelog.mjs`
turns it into `dist/changelog.json` for "What's new" and the release notes. A section added since
the latest release names the next version; without one, a release is the next patch and says only
"Fixes and improvements." (`.github/workflows/desktop-mac.yml`).

## 0.9.0

- A bot's words arrive whole, as a message does, instead of word by word; while it writes, the chat says Typing.
- What the bot is doing now sits under its name at the top of the chat, and stays there when you scroll.
- A bot that stopped to ask you something says Needs you in the sidebar and counts on the pet's bell; with Notify me on, Hush tells you when it happens in the background.
- The message box says Waiting for reply… while a reply is on its way; a chat queued behind another reads Queued in the sidebar.
- Bots write shorter messages, one thought each, and put long material on a Space page they link.

## 0.8.2

- Your bots' model requests now ask for zero data retention: only providers that keep nothing after the reply, and never train on it, answer them.

## 0.8.0

- Post from the Feed on the bot's computer: Hush opens the composer, you paste and press Post.
- Your bots' computer refuses their clicks and typing on X, LinkedIn and Reddit in every run; they still read there.
- The Claude Code font option is gone; the Hush, macOS and Default fonts stay.

## 0.7.0

- Settings → Bots’ computer: restart the desktop, sign out of every site, or reset the computer to a fresh machine. Reset asks you to type the word, because files and sign-ins on the computer are lost.
- These wait while a bot's desktop is in use or a private sign-in is open, and a reset waits for your bots to finish.

## 0.6.2

- The computer pane now shows just the screen, with your bot's state and what it's doing (clicking, typing, idle) at the top.
- Cards and Mailbox left the computer pane: find cards under Connect apps, and Mailbox in the left rail.


## 0.6.1

- Schedule, Feed, Spaces and Mailbox now sit in the left rail beside Home and Teams.
- Click a bot's picture to open its computer; click it again to close it.
- Sub task is in the + menu under the message box.
- Chat headers show the bot's whole name.

## 0.6.0

- Your bots now work side by side on one shared computer, each on its own screen. One bot's long task no longer makes the others wait.
- The computer starts when a bot needs it, and when you open its panel, with each step shown. Visiting the app no longer starts it.
- Sign in to a site once and every bot can use it. While you sign in, your bots wait; if you step away, Hush reminds you after 15 minutes and hands the screen back after an hour.
- When a site asks whether you're human, your bot stops and leaves the check to you; your own clicks go through.
- On a schedule or in Auto approve, bots keep their hands off your accounts on more sites, including publishing, CRM, chat and mail tools.
- A working bot keeps its cloud session alive; an idle one still stops to save cost.

## 0.5.0

- Meet the CMO, a bot that runs your marketing. Hand it your website and it drafts your product brief, showing each step beside the chat.
- Posts preview as they will look on X, LinkedIn, Reddit and Instagram, and site fixes as a Google result.
- A Feed shows what your CMO proposes, what is going out and what shipped. Post with one tap.
- Autopilot: allow a channel once and posts go out on their own within daily limits and quiet hours, each waiting first so you can stop it.
- Stop, edit, post now or take down anything autopilot queues or sends.
- Connect your accounts and your blog in Settings, under Connections.
- The CMO's Space stays organized into Strategy, Channels, Content and Measure, with a Library of every draft and post.
- When a site asks whether you're human, your bot hands the check to you.

## 0.4.4

- A new Hush icon across the desktop app and computer browser.
- A clearer Hush signature from sign-in through bot setup.

## 0.4.3

- A cleaner computer view, with more room for the screen.
- Manage the shared Mac connection from Settings.
- Computer controls recover when a connection is interrupted.

## 0.4.2

- New desktop workspaces browse through your Mac by default, from the first bot.
- One connection setting covers every bot and subtask, including new ones.
- Existing connection choices are preserved, including another Mac or switching it off.
- Browsing pauses when the chosen Mac is unavailable instead of silently changing networks.
- Smoother computer viewing when switching apps, and faster control handoff.

## 0.4.0

- Settings is redesigned: General, Appearance, Rules, Account and Subscription.
- Rules for your bots: what they may do on their own, and what to ask you first.
- Hush reads in English or Chinese.
- Pick a time zone for scheduled tasks and dates.
- Switch the desktop pet and automatic updates on or off.
- A ready update shows its version and what's new in a toast.
- A bot waiting for its first message peeks over the composer, and ducks away once you send.

## 0.3.0

- A new bot introduces itself and asks where to start; pick an answer or write your own.
- Bots can ask you a question with options right in the chat.
- Replies show what the bot is doing as it works, from thinking to typing.
- Turn through the mascots to pick a bot's look, and set the app's text size in Settings.
- Search sits at the top of the sidebar, and buttons and icons respond as you use them.

## 0.2.0

- Every bot is Confidential: a private model and its own screen on your shared cloud computer.
- The Hush assistant gets a computer like every other bot.
- A new bot starts in chat: name it, pick a look, and its first message saves it.
- Rename a bot by clicking its name in the chat header.

## 0.1.0

- The app is rebuilt on Solid and ships with the desktop app.
- Replies stream live, block by block.
- The desktop app updates itself.
