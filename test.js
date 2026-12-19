// Run: node test.js   Uses throwaway folders only.
const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { handle } = require("./plugins/turnback/turnback.js");

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "turnback-")));
const data = path.join(tmp, "data");
const win = process.platform === "win32";
let n = 0;

function project(files, git = true) {
  const dir = path.join(tmp, `مشروع ${++n}`);
  fs.mkdirSync(dir);
  const p = {
    dir,
    say: (prompt) => handle({ prompt, cwd: dir }, data),
    stop: () => handle({ hook_event_name: "Stop", cwd: dir }, data),
    write(f, c) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); },
    read: (f) => fs.readFileSync(path.join(dir, f), "latin1"),
    has: (f) => fs.existsSync(path.join(dir, f)),
    rm: (f) => fs.rmSync(path.join(dir, f), { recursive: true }),
    git: (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir }).toString(),
  };
  if (git) p.git("init", "-q");
  for (const [f, c] of Object.entries(files)) p.write(f, c);
  return p;
}
const tests = {
  "edit, delete and create are undone, then redone"() {
    const p = project({ "a.txt": "1", "src/صفحة.js": "x", "gone.txt": "g" });
    p.say("change things");
    p.write("a.txt", "2"); p.rm("gone.txt"); p.rm("src"); p.write("new/deep/f.txt", "n");
    assert.match(p.say("undo").reason, /4 file\(s\) put back/);
    assert.deepEqual([p.read("a.txt"), p.read("src/صفحة.js"), p.read("gone.txt"), p.has("new")], ["1", "x", "g", false]);
    p.say("redo");
    assert.deepEqual([p.read("a.txt"), p.has("src"), p.has("gone.txt"), p.read("new/deep/f.txt")], ["2", false, false, "n"]);
    p.say("تراجع");
    assert.equal(p.read("a.txt"), "1");
  },
  "the user's own git is untouched"() {
    const p = project({ "a.txt": "1", "b.txt": "1" });
    p.git("add", "."); p.git("commit", "-qm", "c"); p.write("a.txt", "staged"); p.git("add", "a.txt"); p.write("b.txt", "unstaged");
    const state = () => [p.git("status", "--porcelain"), p.git("rev-parse", "HEAD"), p.git("diff", "--cached"), p.git("for-each-ref")];
    const before = state();
    p.say("go"); p.write("a.txt", "bad"); p.write("b.txt", "bad"); p.say("undo");
    assert.deepEqual(state(), before);
  },
  "undo works after the agent committed or ran git checkout"() {
    const p = project({ "a.txt": "1" });
    p.git("add", "."); p.git("commit", "-qm", "c"); p.write("a.txt", "my uncommitted work");
    p.say("go"); p.git("checkout", "-q", "--", "a.txt"); p.say("undo");
    assert.equal(p.read("a.txt"), "my uncommitted work");
  },
  "secrets survive when the agent un-ignores them"() {
    const p = project({ ".gitignore": ".env\n", ".env": "SECRET", "sub/.gitignore": "key\n", "sub/key": "K" });
    p.say("go"); p.rm(".gitignore"); p.rm("sub/.gitignore"); p.say("undo");
    assert.deepEqual([p.read(".env"), p.read(".gitignore"), p.read("sub/key")], ["SECRET", ".env\n", "K"]);
  },
  "secrets survive when .gitignore was edited, not deleted"() {
    const p = project({ ".gitignore": ".env\n", ".env": "SECRET" });
    p.say("go"); p.write(".gitignore", "dist\n"); p.say("undo");
    assert.equal(p.read(".env"), "SECRET");
  },
  "bytes are exact: CRLF, binary, .gitattributes"() {
    const bin = Buffer.from([0, 13, 10, 255, 10]);
    const p = project({ ".gitattributes": "* text=auto eol=crlf\n*.b filter=lfs\n", "lf.txt": "a\nb\n", "crlf.txt": "a\r\nb\r\n", "x.b": bin });
    p.say("go"); for (const f of ["lf.txt", "crlf.txt", "x.b"]) p.write(f, "bad"); p.say("undo");
    assert.deepEqual([p.read("lf.txt"), p.read("crlf.txt"), p.read("x.b")], ["a\nb\n", "a\r\nb\r\n", bin.toString("latin1")]);
  },
  "several steps, unchanged prompts skipped, list matches"() {
    const p = project({ "a.txt": "0" });
    p.say("one"); p.write("a.txt", "1"); p.say("just a question"); p.say("two"); p.write("a.txt", "2"); p.say("thanks");
    const l = p.say("undo list").reason;
    assert.match(l, /undo 1 +"two"/); assert.match(l, /undo 2 +"one"/);
    p.say("undo 2"); assert.equal(p.read("a.txt"), "0");
    p.say("redo"); assert.equal(p.read("a.txt"), "2");
    p.say("undo"); assert.equal(p.read("a.txt"), "1");
    p.say("undo"); assert.equal(p.read("a.txt"), "0");
    assert.match(p.say("undo").reason, /Nothing to undo/);
    p.say("new question"); p.say("redo"); assert.equal(p.read("a.txt"), "1", "redo still works after another prompt");
  },
  "redo never loses work done after the undo"() {
    const p = project({ "a.txt": "0" });
    p.say("one"); p.write("a.txt", "1"); p.say("undo"); p.write("a.txt", "by hand"); p.say("redo");
    assert.equal(p.read("a.txt"), "1");
    p.say("undo"); assert.equal(p.read("a.txt"), "by hand");
  },
  "file replaced by folder and folder by file"() {
    const p = project({ "x": "file", "y/z": "in folder" });
    p.say("go"); p.rm("x"); p.write("x/inner", "i"); p.rm("y"); p.write("y", "now a file"); p.say("undo");
    assert.deepEqual([p.read("x"), p.read("y/z")], ["file", "in folder"]);
  },
  "ignored files like .env are restored, ignored folders are skipped"() {
    const p = project({ ".gitignore": ".env*\n*.pem\ndist/\n", ".env": "SECRET", "cfg/.env.local": "L", "keys/a.pem": "K", "dist/big.js": "D", "a.txt": "1" });
    p.say("go");
    p.rm(".env"); p.write("cfg/.env.local", "BROKEN"); p.rm("keys"); p.write("dist/big.js", "D2"); p.write("a.txt", "2"); p.write(".env.new", "made by agent");
    assert.match(p.say("undo").reason, /\.env/);
    assert.deepEqual([p.read(".env"), p.read("cfg/.env.local"), p.read("keys/a.pem"), p.read("a.txt")], ["SECRET", "L", "K", "1"]);
    assert.equal(p.read("dist/big.js"), "D2", "a wholly ignored folder is not saved, so it is left as it is");
    assert.equal(p.read(".env.new"), "made by agent", "a new ignored file is never deleted");
    p.say("redo");
    assert.deepEqual([p.read(".env"), p.read("cfg/.env.local")], ["SECRET", "BROKEN"], "redo changes ignored files back but never deletes one");
  },
  "undo agent puts back only the agent's files and keeps yours"() {
    const p = project({ "a.txt": "1", "b.txt": "1", "mine.txt": "1" });
    p.say("go"); p.write("a.txt", "2"); p.rm("b.txt"); p.write("new.txt", "n"); assert.deepEqual(p.stop(), {});
    p.write("mine.txt", "my edit"); p.write("own.txt", "o");
    assert.match(p.say("undo agent").reason, /Your own edits after it stay/);
    assert.deepEqual([p.read("a.txt"), p.read("b.txt"), p.has("new.txt"), p.read("mine.txt"), p.read("own.txt")], ["1", "1", false, "my edit", "o"]);
    p.say("redo");
    assert.deepEqual([p.read("a.txt"), p.has("b.txt"), p.read("new.txt"), p.read("mine.txt")], ["2", false, "n", "my edit"]);
  },
  "undo agent also puts back a file you edited after it, redo returns your edit"() {
    const p = project({ "a.txt": "1" });
    p.say("go"); p.write("a.txt", "2"); p.stop(); p.write("a.txt", "3");
    assert.match(p.say("تراجع الوكيل").reason, /your edits went back with them:\n {2}a\.txt/);
    assert.equal(p.read("a.txt"), "1");
    p.say("redo"); assert.equal(p.read("a.txt"), "3");
  },
  "undo agent skips turns that changed nothing and steps back one turn at a time"() {
    const p = project({ "a.txt": "0" });
    p.say("one"); p.write("a.txt", "1"); p.stop();
    p.say("two"); p.write("b.txt", "b"); p.stop();
    p.say("just a question"); p.stop(); p.write("u.txt", "mine");
    p.say("undo agent"); assert.deepEqual([p.read("a.txt"), p.has("b.txt"), p.read("u.txt")], ["1", false, "mine"]);
    p.say("undo agent"); assert.deepEqual([p.read("a.txt"), p.read("u.txt")], ["0", "mine"]);
    assert.match(p.say("undo agent").reason, /has not changed any files/);
  },
  "undo agent refuses when the end of the turn was not seen"() {
    const p = project({ "a.txt": "0" });
    p.say("go"); p.write("a.txt", "1");
    assert.match(p.say("undo agent").reason, /did not see the end of the turn/);
    assert.equal(p.read("a.txt"), "1");
  },
  "names with special characters"() {
    const names = ["[id].js", "a b.txt", "*x".replace("*", win ? "+" : "*"), "!neg", "#hash", "é.txt"];
    const p = project(Object.fromEntries(names.map((f) => [f, "1"])));
    p.say("go"); for (const f of names) { p.write(f, "2"); p.write("new/" + f, "n"); } p.say("undo");
    assert.deepEqual([names.map(p.read), p.has("new")], [names.map(() => "1"), false]);
  },
  "works without git in the project and skips node_modules"() {
    const p = project({ "a.txt": "1", "node_modules/m/i.js": "m" }, false);
    p.say("go"); p.write("a.txt", "2"); p.write("node_modules/m/i.js", "m2"); p.say("undo");
    assert.deepEqual([p.read("a.txt"), p.read("node_modules/m/i.js"), p.has(".git")], ["1", "m2", false]);
  },
  "nested repository is left alone"() {
    const p = project({ "a.txt": "1" });
    p.say("go"); p.write("inner/f", "1"); execFileSync("git", ["init", "-q"], { cwd: path.join(p.dir, "inner") }); p.write("a.txt", "2"); p.say("undo");
    assert.deepEqual([p.read("a.txt"), p.read("inner/f")], ["1", "1"]);
  },
  "agent is told about the undo exactly once"() {
    const p = project({ "a.txt": "1" });
    p.say("go"); p.write("a.txt", "2"); p.say("undo");
    assert.match(p.say("next").hookSpecificOutput.additionalContext, /a\.txt/);
    assert.deepEqual(p.say("next"), {});
  },
  "ordinary prompts that mention undo are not commands"() {
    const p = project({ "a.txt": "1" });
    for (const s of ["undo the login change", "add an undo button", "undo 0"]) assert.equal(p.say(s).decision, undefined);
  },
  "home folder is refused"() {
    assert.match(handle({ prompt: "hi", cwd: os.homedir() }, data).systemMessage, /too broad/);
  },
  "a killed run does not block the next one"() {
    const p = project({ "a.txt": "1" });
    p.say("go"); const store = fs.readdirSync(data).map((d) => path.join(data, d)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    fs.writeFileSync(path.join(store, "index.lock"), ""); fs.mkdirSync(store + ".lock"); fs.utimesSync(store + ".lock", 1, 1);
    p.write("a.txt", "2"); p.say("undo"); assert.equal(p.read("a.txt"), "1");
  },
  "old points are pruned, recent ones still work"() {
    const p = project({ "a.txt": "0" });
    for (let i = 1; i <= 65; i++) { p.say("p" + i); p.write("a.txt", String(i)); }
    p.say("undo 40"); assert.equal(p.read("a.txt"), "25");
    p.say("redo"); assert.equal(p.read("a.txt"), "65");
  },
  "a locked file is reported, the rest is still saved"() {
    if (process.getuid?.() === 0) return "skipped (root can read everything)";
    const p = project({ "a.txt": "1", "locked.txt": "L" });
    const full = path.join(p.dir, "locked.txt");
    if (win) execFileSync("icacls", [full, "/deny", `${os.userInfo().username}:(RD)`]); else fs.chmodSync(full, 0);
    const r = p.say("go"); p.write("a.txt", "2"); p.say("undo");
    if (win) execFileSync("icacls", [full, "/remove:d", os.userInfo().username]); else fs.chmodSync(full, 0o600);
    assert.match(r.systemMessage, /locked\.txt/); assert.equal(p.read("a.txt"), "1");
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { console.log("ok  ", name, fn() ?? ""); } catch (e) { failed++; console.log("FAIL", name, "\n", e.message); }
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `${failed} FAILED` : "all passed", `(${process.platform}, node ${process.version})`);
process.exit(failed ? 1 : 0);
