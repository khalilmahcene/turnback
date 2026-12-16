<p><img src="media/banner.png" alt="turnback: type undo, get your files back. For Claude Code and Codex." width="100%"></p>

[العربية](README.ar.md)

Type `undo` as a prompt and every file goes back to how it was before your last prompt. That includes files changed by shell commands, files you never committed, and deleted files.

<p><a href="media/turnback.mp4"><img src="media/demo.gif" alt="An agent deletes notes.txt, empties shop.js and adds junk.txt. The user types undo and all three changes are reversed." width="100%"></a></p>

[Watch the 22-second video](media/turnback.mp4)

## Commands

| Type | What happens |
|---|---|
| `undo` | Back to before your last prompt that changed files |
| `undo list` | Show the last 10 points |
| `undo 3` | Go back 3 points |
| `redo` | Reverse the undo |

Arabic works too: `تراجع` and `إعادة`.

Undo uses no tokens: the plugin answers before the prompt reaches the model. Your own git branches, commits and staging area are never touched.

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

Codex then asks you to review the hook. In the app, open Settings > Hooks > Turnback and choose Trust. Until you do, no undo points are saved.

## How it works

<p><img src="media/how.png" alt="You send a prompt and turnback copies your files first. The agent edits, deletes and runs commands. You type undo and your copied files come back." width="100%"></p>

This is the real thing in the Codex app on Windows:

<p><img src="media/codex-app.png" alt="Screenshot of the Codex app. Typing redo and then undo shows turnback's list of the files it put back." width="560"></p>

## Why

- Codex CLI has no undo command.
- `/rewind` in Claude Code does not bring back files that were changed only by shell commands.
- The Codex app has an Undo button for its own edits. In our test it did not appear after Codex deleted a file with a shell command.

## What it does not cover

- Files ignored by `.gitignore` (such as `.env`), `node_modules`, Python virtual environments and `.next`
- Files over 50 MB, and git repositories nested inside the project
- Anything outside the project folder, databases, and commands that already reached the internet
- The conversation. The agent is told which files changed back, but it still remembers the old messages

Undo restores the whole project folder, so edits you made yourself after that prompt go back too. `redo` returns them.

## Speed

Measured on one Windows PC with 2,000 files: about 0.6 seconds per prompt, and 5 to 8 seconds for the first prompt in a project. Large projects take longer the first time.

## Where the copies are

Copies stay on your computer, in the plugin's data folder. The last 50 points of each project are kept. They contain your project's files, so treat that folder as you treat the project. The plugin never connects to the internet.

## Test

`node test.js`

Tested on Windows and Linux. Not tested on macOS yet.

MIT, Khalil Mahsene
