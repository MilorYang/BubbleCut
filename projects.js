import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function projectStore(dir, clean) {
  const db = new DatabaseSync(join(dir, 'projects.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT, created INTEGER, modified INTEGER, opened INTEGER,
      revision INTEGER DEFAULT 0, body TEXT
    );
    CREATE TABLE IF NOT EXISTS versions (
      id INTEGER PRIMARY KEY, project TEXT REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT, saved INTEGER, body TEXT
    );
    CREATE INDEX IF NOT EXISTS byProject ON versions(project,id);
    CREATE TABLE IF NOT EXISTS migration (source TEXT PRIMARY KEY);
  `);
  const query = sql => db.prepare(sql);
  function checkpoint(id, kind) {
    if (kind === '自动存档' && query('SELECT body FROM versions WHERE project=? ORDER BY id DESC LIMIT 1')
      .get(id)?.body === query('SELECT body FROM projects WHERE id=?').get(id).body) return;
    query('INSERT INTO versions(project,kind,saved,body) SELECT id,?,?,body FROM projects WHERE id=?')
      .run(kind, Date.now(), id);
    query(`DELETE FROM versions WHERE id IN (SELECT id FROM versions WHERE project=?
      AND kind IN ('自动存档','恢复前备份') ORDER BY id DESC LIMIT -1 OFFSET 20)`).run(id);
  }
  function create(name, body, created = Date.now(), modified = created) {
    const id = randomUUID();
    query('INSERT INTO projects(id,name,created,modified,opened,body) VALUES(?,?,?,?,?,?)')
      .run(id, name, created, modified, 0, body);
    query("INSERT INTO versions(project,kind,saved,body) VALUES(?,'项目创建',?,?)")
      .run(id, created, body);
    return { id };
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  transaction(() => {
    if (query('SELECT source FROM migration').get()) return;
    for (const file of ['draft-v2.json','draft.json']) {
      const path = join(dir, file);
      if (!existsSync(path)) continue;
      const old = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
      if (!old) continue;
      const info = statSync(path);
      create(old.name || old.title || '旧版草稿', JSON.stringify(clean(old)), Math.floor(Math.min(info.birthtimeMs,info.mtimeMs)), Math.floor(info.mtimeMs));
      break;
    }
    query("INSERT INTO migration VALUES ('single-draft')").run();
  });
  function handle({ action, id, name, body, revision, version }) {
    const title = typeof name === 'string' && name.trim().slice(0,64);
    if (action === 'list') return query(`SELECT id,name,created,modified,opened,
      json_extract(body,'$.mode') mode,json_array_length(body,'$.roles') roles,
      json_array_length(body,'$.messages') messages FROM projects ORDER BY modified DESC,rowid DESC`).all();
    if (action === 'create') return create(title || '未命名项目', JSON.stringify(clean({})));
    const current = query('SELECT * FROM projects WHERE id=?').get(id);
    if (!current) throw Error('项目不存在，请刷新草稿箱');
    if (action === 'delete') return query('DELETE FROM projects WHERE id=?').run(id);
    if (action === 'copy') return create(current.name.slice(0,59) + ' · 副本', current.body);
    if (action === 'rename' && title) return query('UPDATE projects SET name=?,modified=? WHERE id=?').run(title,Date.now(),id);
    if (action === 'open') {
      query('UPDATE projects SET opened=? WHERE id=?').run(Date.now(),id);
      checkpoint(id,'自动存档');
      return { name: current.name, revision: current.revision, body: JSON.parse(current.body) };
    }
    if (revision !== current.revision) throw Error('其他窗口已修改此项目，为保护内容已暂停写入，请重新打开项目');
    if (action === 'history') return { modified:current.modified, entries:query(`SELECT id,kind,saved,json_array_length(body,'$.messages') messages
      FROM versions WHERE project=? ORDER BY id DESC`).all(id) };
    if (action === 'archive' || action === 'close') {
      checkpoint(id, action === 'archive' ? '手动存档' : '自动存档');
      return {};
    }
    let next;
    if (action === 'restore') {
      next = query('SELECT body FROM versions WHERE project=? AND id=?').get(id, version)?.body;
      if (!next) throw Error('版本不存在');
      checkpoint(id, '恢复前备份');
    } else if (action === 'save' && Array.isArray(body?.messages)) {
      next = JSON.stringify(clean(body));
      if (next === current.body) return { revision };
      const previous = JSON.parse(current.body);
      if (previous.roles.length > body.roles.length || previous.messages.length - body.messages.length >= 3)
        checkpoint(id, '自动存档');
    } else throw Error('无效的项目操作');
    query('UPDATE projects SET body=?,revision=revision+1,modified=? WHERE id=?').run(next, Date.now(), id);
    if (action === 'save') {
      const last = query('SELECT json_array_length(body,\'$.messages\') n FROM versions WHERE project=? ORDER BY id DESC LIMIT 1').get(id);
      if (body.messages.length - last.n >= 20) checkpoint(id,'自动存档');
    }
    return { revision: revision + 1, body: action === 'restore' ? JSON.parse(next) : undefined };
  }
  return request => transaction(() => handle(request));
}
