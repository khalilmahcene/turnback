// UserPromptSubmit hook for Claude Code and Codex.
// Every prompt saves the project's files first; the prompts "undo" and "redo" restore them.
const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const KEEP = 50;
const MAX_BYTES = 50 * 1024 * 1024;
const ALWAYS_SKIP = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".next/"];
// Store and restore exact bytes: no CRLF conversion, no LFS or other filters.
const ATTRIBUTES = "* -text -filter -ident -working-tree-encoding\n";

// Agents on Windows sometimes create a file called "nul"; git cannot read such names.
const DEVICE_NAME = /(^|\/)(nul|con|prn|aux|com\d|lpt\d)(\.[^/]*)?$/i;

// ENOTDIR: a parent folder of the path has become a file.
const GONE = ["ENOENT", "ENOTDIR"];

// Inherited GIT_* variables would point git at the user's own repository.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));

function run(args, { input, env = {}, cwd, ok = [0] } = {}) {
  const r = spawnSync("git", args, {
    input, cwd, env: { ...cleanEnv, ...env }, windowsHide: true, timeout: 100000, maxBuffer: 1 << 30,
  });
  if (r.error) {
    throw new Error(r.error.code === "ENOENT" ? "git is not installed or not on PATH" : `git: ${r.error.message}`);
  }
  if (!ok.includes(r.status)) throw new Error(`git: ${r.stderr.toString().trim().slice(0, 300)}`);
  return r.stdout;
}
const splitZ = (buf) => buf.toString().split("\0").filter(Boolean);
const joinZ = (list) => list.map((p) => p + "\0").join("");

function projectRoot(cwd) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, env: cleanEnv, windowsHide: true });
  if (r.error && r.error.code === "ENOENT") throw new Error("git is not installed or not on PATH");
  const root = fs.realpathSync.native(r.status === 0 ? r.stdout.toString().replace(/\r?\n$/, "") : process.env.CLAUDE_PROJECT_DIR || cwd);
  const home = fs.realpathSync.native(os.homedir());
  if (root === path.parse(root).root || root === home || home.startsWith(root + path.sep)) {
    throw new Error(`${root} is too broad to save. Open a project folder instead`);
  }
  return root;
}

class Store {
  constructor(root, dataDir) {
    this.root = root;
    this.dir = path.join(dataDir, crypto.createHash("sha256").update(root).digest("hex").slice(0, 16));
    this.lock = this.dir + ".lock";
    this.logFile = path.join(this.dir, "turnback.json");
    this.unread = [];
  }

  git(args, opts = {}) {
    const config = ["core.autocrlf=false", "core.fsmonitor=false", "core.longpaths=true", "core.untrackedCache=false"];
    return run([...config.flatMap((c) => ["-c", c]), ...args], {
      ...opts, cwd: this.root, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.root },
    });
  }

  open() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const start = Date.now(); ; ) {
      try { fs.mkdirSync(this.lock); break; } catch (e) {
        // Windows reports EPERM while another process is removing the lock.
        if (e.code !== "EEXIST" && e.code !== "EPERM") throw e;
        const age = Date.now() - (fs.statSync(this.lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 180000) fs.rmSync(this.lock, { recursive: true, force: true });
        else if (Date.now() - start > 15000) throw new Error("another session is still saving this project");
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    if (!fs.existsSync(path.join(this.dir, "HEAD"))) this.git(["init", "-q"]);
    // A hook killed half-way leaves this behind. We hold the lock, so nobody else owns it.
    fs.rmSync(path.join(this.dir, "index.lock"), { force: true });
    fs.mkdirSync(path.join(this.dir, "info"), { recursive: true });
    fs.writeFileSync(path.join(this.dir, "info", "attributes"), ATTRIBUTES);
    fs.writeFileSync(path.join(this.dir, "info", "exclude"), ALWAYS_SKIP.join("\n") + "\n" + this.userExclude());
    this.log = fs.existsSync(this.logFile) ? JSON.parse(fs.readFileSync(this.logFile, "utf8")) : { points: [], redo: [] };
  }

  userExclude() {
    const r = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: this.root, env: cleanEnv, windowsHide: true });
    if (r.status !== 0) return "";
    const file = path.resolve(this.root, r.stdout.toString().replace(/\r?\n$/, ""));
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  }

  close() { fs.rmSync(this.lock, { recursive: true, force: true }); }

  saveLog() {
    fs.writeFileSync(this.logFile + ".tmp", JSON.stringify(this.log));
    fs.renameSync(this.logFile + ".tmp", this.logFile);
  }

  // Returns the id of a git tree that holds every project file as it is now.
  snapshot() {
    const files = new Set(splitZ(this.git(["ls-files", "-z", "-c", "-o", "--exclude-standard"])));
    // Ignored files such as .env, one by one. A folder ignored as a whole (dist/, node_modules/) comes as "dir/" and is skipped below.
    for (const f of splitZ(this.git(["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"]))) files.add(f);
    this.unread = [];
    const becameFolder = [];
    const keep = [...files].filter((f) => {
      if (f.endsWith("/")) return false; // a nested git repository
      if (process.platform === "win32" && DEVICE_NAME.test(f)) return false;
      try {
        const st = fs.lstatSync(path.join(this.root, f));
        if (st.isDirectory()) becameFolder.push(f);
        return !st.isDirectory() && st.size <= MAX_BYTES;
      }
      catch (e) {
        if (GONE.includes(e.code)) return true; // deleted: git has to see that too
        this.unread.push(f);
        return false;
      }
    });
    if (becameFolder.length) this.git(["update-index", "--force-remove", "-z", "--stdin"], { input: joinZ(becameFolder) });
    const add = (list) => this.git(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { input: joinZ(list) });
    try { add(keep); } catch {
      // One locked or unreadable file must not cost the undo point of all the others.
      this.unread.push(...keep.filter((f) => !this.readable(f)));
      const skip = new Set(this.unread);
      add(keep.filter((f) => !skip.has(f)));
    }
    const tree = this.git(["write-tree"]).toString().trim();
    this.git(["update-ref", `refs/trees/${tree}`, tree]);
    return tree;
  }

  // A tree like `base`, but with `files` as they are in `from` (absent there means removed).
  withFilesFrom(base, from, files) {
    const want = new Set(files);
    const have = new Map();
    for (const e of splitZ(this.git(["ls-tree", "-r", "-z", "--full-tree", from]))) {
      const tab = e.indexOf("\t");
      if (want.has(e.slice(tab + 1))) have.set(e.slice(tab + 1), e.slice(0, tab));
    }
    this.git(["read-tree", base]);
    // ls-tree gives "mode type sha"; index-info takes the same line. Mode 0 removes the path.
    const lines = files.map((f) => (have.has(f) ? have.get(f) : `0 blob ${"0".repeat(40)}`) + "\t" + f);
    this.git(["update-index", "-z", "--index-info"], { input: joinZ(lines) });
    return this.git(["write-tree"]).toString().trim();
  }

  readable(file) {
    try {
      const full = path.join(this.root, file);
      if (fs.lstatSync(full).isFile()) fs.closeSync(fs.openSync(full, "r"));
      return true;
    } catch (e) { return GONE.includes(e.code); }
  }

  changes(from, to) {
    const t = splitZ(this.git(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to]));
    const out = [];
    for (let i = 0; i < t.length; i += 2) out.push({ status: t[i], file: t[i + 1] });
    return out;
  }

  // Makes the project match `tree`. `now` must be a snapshot taken just before.
  restore(now, tree) {
    const all = this.changes(tree, now);
    const isIgnoreFile = (c) => path.posix.basename(c.file) === ".gitignore";
    this.git(["read-tree", "-m", tree]);
    const problems = new Map();
    const files = [];
    // The old .gitignore must be back before deciding what may be deleted: if the agent
    // un-ignored .env, that file shows up as "added" although it was always the user's.
    for (const part of [all.filter(isIgnoreFile), all.filter((c) => !isIgnoreFile(c))]) {
      const added = part.filter((c) => c.status === "A").map((c) => c.file);
      const ignored = new Set(added.length
        ? splitZ(this.git(["check-ignore", "--no-index", "-z", "--stdin"], { input: joinZ(added), ok: [0, 1] })) : []);
      for (const f of added) if (!ignored.has(f)) { this.remove(f, problems); files.push(`${f} (deleted)`); }
      const back = part.filter((c) => c.status !== "A").map((c) => c.file);
      files.push(...back);
      if (back.length) {
        try { this.git(["checkout-index", "-f", "-u", "-z", "--stdin"], { input: joinZ(back) }); }
        catch (e) { problems.set("", e.message); }
      }
    }
    const left = this.changes(tree, this.snapshot()).map((c) => c.file);
    return { files, left, why: [...problems.values()] };
  }

  remove(file, problems) {
    const full = path.join(this.root, file);
    try {
      if (fs.lstatSync(full).isDirectory()) return;
      fs.unlinkSync(full);
      for (let d = path.dirname(full); d !== this.root; d = path.dirname(d)) fs.rmdirSync(d);
    } catch (e) {
      // ENOTEMPTY (EEXIST on some systems) only means the folder still has other files.
      if (![...GONE, "ENOTEMPTY", "EEXIST"].includes(e.code)) problems.set(file, e.message);
    }
  }

  prune() {
    if (this.log.points.length <= KEEP + 10) return;
    this.log.points = this.log.points.slice(-KEEP);
    this.saveLog();
    const used = new Set([...this.log.points, ...this.log.redo, ...this.log.redo.flatMap((r) => r.removed)].map((p) => p.tree));
    const refs = this.git(["for-each-ref", "--format=%(refname)", "refs/trees/"]).toString().split("\n").filter(Boolean);
    const old = refs.filter((r) => !used.has(r.slice("refs/trees/".length)));
    this.git(["update-ref", "--stdin"], { input: old.map((r) => `delete ${r}\n`).join("") });
    this.git(["prune", "--expire=now"]);
  }
}

const label = (p) => `"${p.prompt}" (${new Date(p.time).toLocaleString()})`;
const short = (files) => files.slice(0, 15).map((f) => `  ${f}`).join("\n") + (files.length > 15 ? `\n  ...and ${files.length - 15} more` : "");

function savePoint(store, prompt) {
  const { log } = store;
  const tree = store.snapshot();
  // The previous prompt changed nothing, so its point would be a duplicate.
  if (log.points.at(-1)?.tree === tree) log.points.pop();
  log.points.push({ tree, time: Date.now(), prompt: prompt.trim().replace(/\s+/g, " ").slice(0, 60) });
  // The Stop hook may record where this turn ended, until an undo or redo moves the files.
  log.open = tree;
  const notice = log.notice;
  delete log.notice;
  store.saveLog();
  store.prune();
  return {
    ...(notice && { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: notice } }),
    ...(store.unread.length && { systemMessage: `turnback: these files could not be read, so undo will not cover them:\n${short(store.unread)}` }),
  };
}

// A prompt that changed nothing is not worth an undo step.
function dropUnchanged(points, now) {
  while (points.at(-1)?.tree === now) points.pop();
}

function report(store, verb, r, hint) {
  store.log.notice = `The user ran "${verb}" in turnback, which changed these files on disk since your last turn. Read them again before relying on their content:\n${short(r.files)}`;
  store.saveLog();
  const unread = store.unread.length ? `\nNot covered (unreadable):\n${short(store.unread)}` : "";
  const failed = r.left.length ? `\nWARNING: ${r.left.length} file(s) could NOT be restored:\n${short(r.left)}\n${r.why.join("\n")}` : "";
  return `${r.files.length} file(s) put back:\n${short(r.files)}${failed}${unread}\n${hint}`;
}

// Stop hook: the files as the agent left them at the end of its turn.
function endTurn(store) {
  const last = store.log.points.at(-1);
  if (!last || last.tree !== store.log.open) return;
  last.after = store.snapshot();
  store.saveLog();
}

// Puts back only the files the agent changed in its last turn that changed any. Edits you made after it stay.
function undoAgent(store) {
  const { log } = store;
  const now = store.snapshot();
  delete log.open;
  dropUnchanged(log.points, now);
  let i = log.points.length - 1;
  for (; i >= 0; i--) {
    const p = log.points[i];
    if (!p.after) return `turnback did not see the end of the turn for ${label(p)} (it may have been stopped), so it cannot tell the agent's changes from yours. Type undo to put back everything.`;
    if (p.after !== p.tree) break;
  }
  if (i < 0) return "The agent has not changed any files in this project yet.";
  const p = log.points[i];
  const agentFiles = store.changes(p.tree, p.after).map((c) => c.file);
  const target = store.withFilesFrom(now, p.tree, agentFiles);
  const yoursToo = new Set(store.changes(p.after, now).map((c) => c.file));
  const both = agentFiles.filter((f) => yoursToo.has(f));
  log.redo = [...log.redo, { tree: now, after: target, removed: log.points.slice(i) }].slice(-10);
  log.points = log.points.slice(0, i);
  store.saveLog();
  const r = store.restore(now, target);
  const note = both.length ? `\nYou had also edited these, and your edits went back with them:\n${short(both)}` : "";
  return `The agent's changes from ${label(p)} are undone. Your own edits after it stay.\n` + report(store, "undo agent", r, "Changed your mind? Type: redo") + note;
}

function undo(store, n) {
  const { log } = store;
  const now = store.snapshot();
  delete log.open;
  dropUnchanged(log.points, now);
  if (!log.points.length) return "Nothing to undo in this project.";
  if (n > log.points.length) return `Only ${log.points.length} undo point(s) available. Type: undo list`;
  const removed = log.points.slice(-n);
  // Saved before touching any file, so a crash half-way can still be reversed with redo.
  log.redo = [...log.redo, { tree: now, after: removed[0].tree, removed }].slice(-10);
  log.points = log.points.slice(0, -n);
  store.saveLog();
  const r = store.restore(now, removed[0].tree);
  return `Back to before ${label(removed[0])}\n` + report(store, "undo", r, "Changed your mind? Type: redo");
}

function redo(store) {
  const { log } = store;
  const last = log.redo.at(-1);
  if (!last) return "Nothing to redo in this project.";
  const now = store.snapshot();
  delete log.open;
  log.points.push(...last.removed);
  if (now !== last.after) log.points.push({ tree: now, time: Date.now(), prompt: "redo" });
  store.saveLog();
  const r = store.restore(now, last.tree);
  log.redo.pop();
  return "Undo reversed.\n" + report(store, "redo", r, "Type undo to go back again.");
}

function list(store) {
  const now = store.snapshot();
  const { points } = store.log;
  dropUnchanged(points, now);
  if (!points.length) return "No undo points in this project yet.";
  return points.slice(-10).reverse()
    .map((p, i) => `undo ${i + 1}  ${label(p)}: ${store.changes(p.tree, now).length} file(s) differ from now`).join("\n");
}

function handle(input, dataDir) {
  const prompt = input.prompt ?? "";
  const cmd = /^\s*(undo|redo|تراجع|إعادة)(?:\s+(list|agent|الوكيل|[1-9]\d?))?\s*$/i.exec(prompt);
  const isStop = input.hook_event_name === "Stop";
  const isRedo = cmd && /^(redo|إعادة)$/i.test(cmd[1]);
  const block = (reason) => ({ decision: "block", reason: "turnback: " + reason });
  let store;
  try {
    store = new Store(projectRoot(input.cwd), dataDir);
    store.open();
    try {
      if (isStop) { endTurn(store); return {}; }
      if (cmd && isRedo) return block(redo(store));
      if (cmd && cmd[2]?.toLowerCase() === "list") return block(list(store));
      if (cmd && /^(agent|الوكيل)$/i.test(cmd[2] ?? "")) return block(undoAgent(store));
      if (cmd) return block(undo(store, Number(cmd[2] ?? 1)));
      return savePoint(store, prompt);
    } finally { store.close(); }
  } catch (e) {
    // A failed end-of-turn save only means undo agent will say it did not see that turn end.
    if (isStop) return {};
    if (cmd) return block(`failed, ${e.message}.`);
    return { systemMessage: `turnback: no undo point for this prompt (${e.message}).` };
  }
}

function main() {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const out = handle(input, process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), ".turnback"));
  if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
}

module.exports = { handle, main };
