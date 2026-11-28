import fs from "node:fs";
import path from "node:path";

export const MAX_FILE_BYTES = 1_000_000;
const SENSITIVE = [/(^|\/)\.env(\.|$)/i, /\.(pem|key|p12|pfx)$/i, /(^|\/)(secrets?|credentials?)(\.|\/|$)/i, /id_(rsa|ed25519)/i];

export type FileSnapshot = { path: string; previous: string | null };

/** All agent file access is confined to one workspace directory. */
export class Workspace {
  readonly root: string;
  constructor(root: string) {
    fs.mkdirSync(root, { recursive: true });
    this.root = fs.realpathSync(root);
  }

  /**
   * Resolve an agent-supplied path. Rejects traversal (../), absolute paths outside the
   * workspace, symlinks that point outside it, and the .git directory (hooks = code execution).
   */
  resolve(p: string): { abs: string; rel: string } {
    if (typeof p !== "string" || p.includes("\0")) throw new Error("invalid path");
    const abs = path.resolve(this.root, p);
    const rel = path.relative(this.root, abs);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`path is outside the workspace: ${p}`);
    if (rel.split(path.sep).some((seg) => seg === ".git")) throw new Error("the .git directory is off limits");
    // Walk up to the nearest existing ancestor and make sure its real location is still inside.
    let probe = abs;
    while (!fs.existsSync(probe)) probe = path.dirname(probe);
    const real = fs.realpathSync(probe);
    if (real !== this.root && !real.startsWith(this.root + path.sep)) throw new Error(`path escapes the workspace via a symlink: ${p}`);
    if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) throw new Error("symlinks cannot be read or written by agents");
    return { abs, rel: rel.split(path.sep).join("/") };
  }

  isSensitive(rel: string) {
    return SENSITIVE.some((r) => r.test(rel));
  }

  read(p: string) {
    const { abs, rel } = this.resolve(p);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error(`${rel} is not a file`);
    if (st.size > MAX_FILE_BYTES) throw new Error("file too large");
    return { rel, content: fs.readFileSync(abs, "utf8") };
  }

  list(dir = ".") {
    const abs = dir === "." || dir === "" ? this.root : this.resolve(dir).abs;
    return fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.name !== ".git")
      .map((d) => (d.isDirectory() ? d.name + "/" : d.name));
  }

  exists(p: string) {
    try {
      return fs.existsSync(this.resolve(p).abs);
    } catch {
      return false;
    }
  }

  move(from: string, to: string) {
    const a = this.resolve(from);
    const b = this.resolve(to);
    if (!fs.existsSync(a.abs) || !fs.statSync(a.abs).isFile()) throw new Error(`${a.rel} is not a file`);
    if (fs.existsSync(b.abs)) throw new Error(`${b.rel} already exists`);
    fs.mkdirSync(path.dirname(b.abs), { recursive: true });
    fs.renameSync(a.abs, b.abs);
    return { from: a.rel, to: b.rel };
  }

  write(p: string, content: string): FileSnapshot {
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error("content too large");
    const { abs, rel } = this.resolve(p);
    const previous = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return { path: rel, previous };
  }

  remove(p: string): FileSnapshot {
    const { abs, rel } = this.resolve(p);
    if (!fs.statSync(abs).isFile()) throw new Error(`${rel} is not a file`);
    const previous = fs.readFileSync(abs, "utf8");
    fs.unlinkSync(abs);
    return { path: rel, previous };
  }

  undo(s: FileSnapshot) {
    const { abs } = this.resolve(s.path);
    if (s.previous === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
      return `removed ${s.path} (it did not exist before)`;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, s.previous);
    return `restored previous version of ${s.path}`;
  }
}
