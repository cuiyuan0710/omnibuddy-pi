import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { copyFile, open } from "node:fs/promises";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PreparedAttachments, AgentRunRequest, AttachmentControls, AttachmentDraft, AttachmentSession, SessionAttachmentStore, attachmentPolicy } from "@omnibuddy/contracts";

// This module also ships with the standalone SSH worker. The host supplies the shared contract helpers.
const ttl = 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const invalid = () => new Error("附件不存在或不属于当前对话，请重新添加。");
const expired = () => new Error("附件草稿已失效，请重新添加文件。");

function checkName(name: string) {
  if (typeof name !== "string" || !name.trim() || /[\\/<>:"|?*\x00-\x1f]|[. ]$/u.test(name)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || Buffer.byteLength(name) > 255) {
    throw new Error("附件名称无效，请重命名后再试。");
  }
}

function createFile(dir: string, original: string) {
  checkName(original);
  const ext = extname(original);
  const base = original.slice(0, original.length - ext.length);
  for (let i = 0; ; i++) {
    const name = i ? base + " (" + i + ")" + ext : original;
    checkName(name);
    try {
      closeSync(openSync(join(dir, name), "wx", 0o600));
      return name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export function openAttachmentStore(
  db: DatabaseSync, root: string, policy: typeof attachmentPolicy,
  verifySession: (session: AttachmentSession) => Promise<void>,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS attachment_drafts (
    draftId TEXT PRIMARY KEY, sessionId TEXT NOT NULL, cwd TEXT, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, draftId TEXT, cwd TEXT, name TEXT NOT NULL, size INTEGER NOT NULL,
    UNIQUE (sessionId, name)
  );
  CREATE INDEX IF NOT EXISTS attachments_draft ON attachments (draftId)`);
  const draftRow = db.prepare("SELECT * FROM attachment_drafts WHERE draftId=? AND sessionId=?");
  const fileRow = db.prepare("SELECT * FROM attachments WHERE id=? AND sessionId=?");
  const touch = db.prepare("UPDATE attachment_drafts SET updated=? WHERE draftId=? AND sessionId=?");
  const removeFile = db.prepare("DELETE FROM attachments WHERE id=?");
  const removeDraft = db.prepare("DELETE FROM attachment_drafts WHERE draftId=?");

  function directory(sessionId: string, create = false) {
    if (typeof sessionId !== "string" || !uuid.test(sessionId)) throw invalid();
    const dir = join(root, sessionId);
    for (const path of [root, dir]) {
      if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info && !info.isDirectory()) throw invalid();
    }
    return dir;
  }

  function pathFor(sessionId: string, name: string) {
    checkName(name);
    const path = join(directory(sessionId), name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1) throw invalid();
    return path;
  }

  function checkDraft({ sessionId, draftId }: AttachmentDraft) {
    if (typeof draftId !== "string" || typeof sessionId !== "string" || !draftRow.get(draftId, sessionId)) throw expired();
    touch.run(Date.now(), draftId, sessionId);
  }

  // Only unlink catalogued files. Never recursively remove an arbitrary directory.
  function clear(sessionId: string, rows: Record<string, unknown>[]) {
    const dir = directory(sessionId);
    for (const row of rows) {
      const name = String(row.name);
      checkName(name);
      try { unlinkSync(join(dir, name)); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      removeFile.run(String(row.id));
    }
    try { rmdirSync(dir); } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }

  function discard({ sessionId, draftId, id }: AttachmentDraft & { id?: string }) {
    if (!draftRow.get(draftId, sessionId)) return;
    const rows = db.prepare("SELECT id,name FROM attachments WHERE sessionId=? AND draftId=? AND (? IS NULL OR id=?)")
      .all(sessionId, draftId, id ?? null, id ?? null);
    clear(sessionId, rows);
    if (id == null) removeDraft.run(draftId);
  }

  function sweep() {
    const rows = db.prepare("SELECT sessionId,draftId FROM attachment_drafts WHERE updated < ?").all(Date.now() - ttl);
    for (const row of rows) {
      try { discard({ sessionId: String(row.sessionId), draftId: String(row.draftId) }); }
      catch (error) { console.warn("Unable to clean up expired attachments", error); }
    }
  }
  sweep();
  const timer = setInterval(sweep, 60 * 60 * 1000);
  timer.unref();

  const controls: AttachmentControls = {
    async reserve(session) {
      if (session != null) {
        if (!uuid.test(session.sessionId) || typeof session.cwd !== "string" || !session.cwd) throw invalid();
        await verifySession(session);
      }
      const sessionId = session?.sessionId ?? randomUUID();
      const draftId = randomUUID();
      directory(sessionId, true);
      db.prepare("INSERT INTO attachment_drafts VALUES (?,?,?,?)").run(draftId, sessionId, session?.cwd ?? null, Date.now());
      return { sessionId, draftId };
    },
    async touch(input) { checkDraft(input); },
    async discard(input) { discard(input); },
    async begin(input) {
      checkDraft(input);
      const { sessionId, draftId, size } = input;
      policy.checkPromptFileLimits(1, size);
      const name = createFile(directory(sessionId, true), input.name);
      const id = randomUUID();
      try {
        db.prepare("INSERT INTO attachments (id,sessionId,draftId,name,size) VALUES (?,?,?,?,?)").run(id, sessionId, draftId, name, size);
      } catch (error) {
        unlinkSync(join(directory(sessionId), name));
        throw error;
      }
      return { id, name, size };
    },
    async write(input) {
      checkDraft(input);
      const { sessionId, draftId, id, offset, data } = input;
      const file = fileRow.get(id, sessionId);
      if (!file || file.draftId !== draftId) throw invalid();
      if (!Number.isSafeInteger(offset) || offset < 0 || typeof data !== "string" || data.length > Math.ceil(policy.chunkBytes / 3) * 4) throw invalid();
      const bytes = Buffer.from(data, "base64");
      if (!bytes.length || bytes.length > policy.chunkBytes || offset + bytes.length > Number(file.size)) throw invalid();
      const path = pathFor(sessionId, String(file.name));
      const fd = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW);
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size !== offset) throw new Error("文件上传进度不一致，请重试。");
        const written = writeSync(fd, bytes, 0, bytes.length, offset);
        if (written !== bytes.length) throw new Error("文件未完整写入，请检查剩余空间。");
        return offset + written;
      } finally { closeSync(fd); }
    },
    async read({ sessionId, cwd, id, offset, end }) {
      const file = fileRow.get(id, sessionId);
      if (!file || file.draftId !== null || file.cwd !== cwd || !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(end) || end <= offset || end > Number(file.size) || end - offset > policy.chunkBytes) throw invalid();
      const fd = openSync(pathFor(sessionId, String(file.name)), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size !== file.size) throw invalid();
        const bytes = Buffer.alloc(end - offset);
        const count = readSync(fd, bytes, 0, bytes.length, offset);
        if (count !== bytes.length) throw invalid();
        return bytes.toString("base64");
      } finally { closeSync(fd); }
    },
  };

  // The host supplies the selected history. Resolve every file against the catalog,
  // never against a path embedded in message text.
  const copy: SessionAttachmentStore["copy"] = async (source, target, files) => {
    const copies = [];
    for (const { id: sourceId, name, size } of files) {
      const row = fileRow.get(sourceId, source.sessionId);
      if (!row || row.cwd !== source.cwd || row.draftId !== null || row.name !== name || row.size !== size) throw invalid();
      const sourcePath = pathFor(source.sessionId, name);
      const path = join(directory(target.sessionId, true), name);
      const id = randomUUID();
      await copyFile(sourcePath, path, constants.COPYFILE_EXCL);
      try {
        db.prepare("INSERT INTO attachments (id,sessionId,cwd,name,size) VALUES (?,?,?,?,?)")
          .run(id, target.sessionId, target.cwd, name, size);
      } catch (error) {
        unlinkSync(path);
        throw error;
      }
      copies.push({ sourceId, sourcePath, id, path });
    }
    return copies;
  };

  return {
    controls, copy,
    close: () => clearInterval(timer),
    async create<T extends { id: string; cwd: string }>(reservation: AttachmentDraft | undefined, create: (id: string) => Promise<T>) {
      if (reservation == null) return create(randomUUID());
      const { draftId, sessionId } = reservation;
      checkDraft(reservation);
      const claim = db.prepare("UPDATE attachment_drafts SET cwd='' WHERE draftId=? AND cwd IS NULL");
      if (!claim.run(draftId).changes) throw new Error("该附件草稿已关联其他对话。");
      try {
        const record = await create(sessionId);
        db.prepare("UPDATE attachment_drafts SET cwd=? WHERE draftId=?").run(record.cwd, draftId);
        return record;
      } catch (error) {
        db.prepare("UPDATE attachment_drafts SET cwd=NULL WHERE draftId=?").run(draftId);
        throw error;
      }
    },
    async prepare({ sessionId, cwd, attachments, edit }: AgentRunRequest, imageInput: boolean): Promise<PreparedAttachments> {
      const files: PreparedAttachments["files"] = [];
      // A replacement may reference both the original session files and new uploads.
      // Only the latter belong to this draft and may be committed or discarded.
      const uploads: { id: string; name: string }[] = [];
      for (const { id, name, size } of attachments ?? []) {
        const row = fileRow.get(id, sessionId);
        if (!row || row.name !== name || row.size !== size) throw invalid();
        if (typeof row.draftId === "string") {
          if (draftRow.get(row.draftId, sessionId)?.cwd !== cwd) throw invalid();
          uploads.push({ id, name });
        } else if (!edit || row.draftId !== null || row.cwd !== cwd) throw invalid();
        const path = pathFor(sessionId, name);
        const mimeType = policy.promptImageType(name);
        if (mimeType && !imageInput) throw new Error("当前模型不支持图片，请更换模型或移除图片。");
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.nlink !== 1 || info.size !== size) throw invalid();
          const image = mimeType ? { mimeType, data: await handle.readFile("base64") } : undefined;
          files.push({ id, name, size, path, image });
        } finally { await handle.close(); }
      }
      return { files, commit() {
        if (!uploads.length) return;
        const keep = db.prepare("UPDATE attachments SET cwd=?, draftId=NULL WHERE sessionId=? AND id=? AND draftId IS NOT NULL");
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const file of uploads) if (!keep.run(cwd, sessionId, file.id).changes) throw invalid();
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }, discard() {
        if (uploads.length) clear(sessionId, uploads);
      } };
    },
    remove(sessionId: string, cwd: string) {
      const rows = db.prepare(`SELECT id,name FROM attachments WHERE sessionId=? AND
        (cwd=? OR draftId IN (SELECT draftId FROM attachment_drafts WHERE sessionId=? AND cwd=?))`).all(sessionId, cwd, sessionId, cwd);
      if (rows.length || db.prepare("SELECT 1 FROM attachment_drafts WHERE sessionId=? AND cwd=?").get(sessionId, cwd)) {
        clear(sessionId, rows);
      }
      db.prepare("DELETE FROM attachment_drafts WHERE sessionId=? AND cwd=?").run(sessionId, cwd);
    },
  };
}
