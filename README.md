<p><img src="media/banner.png" alt="turnback: type undo, get your files back. For Claude Code and Codex." width="100%"></p>

[العربية](README.ar.md)

Type `undo` as a prompt and every file goes back to how it was before your last prompt. That includes files changed by shell commands, files you never committed, deleted files, and secrets such as `.env`.

Type `undo agent` to put back only what the agent changed, and keep the edits you made yourself after it.

<p><a href="media/turnback.mp4"><img src="media/demo.gif" alt="An agent deletes .env, empties shop.js and adds junk.txt, and the user types undo to reverse all three. Then the agent adds login.js and changes app.js, the user edits notes.md, and undo agent puts back only the agent's two changes." width="100%"></a></p>

[Watch the 30-second video](media/turnback.mp4)

## Commands

| Type | What happens |
|---|---|
| `undo` | Back to before your last prompt that changed files |
| `undo agent` | Put back only the files the agent changed in its last turn. Your own edits stay |
| `undo list` | Show the last 10 points |
| `undo 3` | Go back 3 points |
| `redo` | Reverse the undo |

Arabic works too: `تراجع`, `تراجع الوكيل` and `إعادة`.

Undo uses no tokens: the plugin answers before the prompt reaches the model. Your own git branches, commits and staging area are never touched.

## undo or undo agent

`undo` restores the whole project folder, so edits you made yourself after that prompt go back too. `redo` returns them.

`undo agent` looks at what the agent changed between your prompt and the end of its turn, and puts back only those files. A file you wrote or edited after the agent finished stays as it is. Type it again to go back one more agent turn.

- If you also edited a file the agent changed, that file still goes back, and the reply names it. `redo` returns your edit.
- Edits you make while the agent is still working count as the agent's.
- If you stopped the agent before it finished, turnback cannot tell its changes from yours, and asks you to use `undo` instead.

## Install

Needs [Node.js](https://nodejs.org) 18 or later and [Git](https://git-scm.com).

Claude Code:

```
claude plugin marketplace add khalilmahcene/turnback
claude plugin install turnback@turnback
```

Codex:

```
codex plugin marketplace add khalilmahcene/turnback
codex plugin add turnback@turnback
```

Codex then asks you to review the hooks. In the app, open Settings > Hooks > Turnback and choose Trust for both. Until you do, no undo points are saved.

## How it works

<p><img src="media/how.png" alt="You send a prompt and turnback copies your files first. The agent edits, deletes and runs commands, and turnback notes what it changed. You type undo and your copied files come back, or undo agent and only the agent's changes go back." width="100%"></p>

This is the real thing in the Codex app on Windows:

<p><img src="media/codex-app.png" alt="Screenshot of the Codex app. Typing redo and then undo shows turnback's list of the files it put back." width="560"></p>

## Why

- Codex CLI has no undo command.
- `/rewind` in Claude Code does not bring back files that were changed only by shell commands.
- The Codex app has an Undo button for its own edits. In our test it did not appear after Codex deleted a file with a shell command.

## What it does not cover

- Folders ignored as a whole, such as `dist/` or `build/`, plus `node_modules`, Python virtual environments and `.next`
- Files over 50 MB, and git repositories nested inside the project
- Anything outside the project folder, databases, and commands that already reached the internet
- The conversation. The agent is told which files changed back, but it still remembers the old messages

Files that git ignores one by one, such as `.env` or `key.pem`, are covered. turnback never deletes an ignored file, so one the agent created stays after undo, and one it deleted stays back after redo.

## Speed

Measured on one Windows PC with 2,000 files: about 0.6 seconds per prompt, and 5 to 8 seconds for the first prompt in a project. Large projects take longer the first time. A second save of the same kind runs when the agent finishes its turn.

## Where the copies are

Copies stay on your computer, in the plugin's data folder. The last 50 points of each project are kept. They contain your project's files, `.env` and other secrets included, so treat that folder as you treat the project. The plugin never connects to the internet.

## Test

`node test.js`

Tested on Windows and Linux. Not tested on macOS yet.

MIT, Khalil Mahsene
