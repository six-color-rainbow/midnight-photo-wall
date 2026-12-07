const photoChunkSize = 256 * 1024;
const chunksPerRequest = 4;
const photoMaxSize = 8 * 1024 * 1024;
const photoSchemas = new WeakMap();

function photoSchema(db) {
  if (!photoSchemas.has(db)) {
    const statements = [
      'CREATE TABLE IF NOT EXISTS wall_file_versions (revision TEXT PRIMARY KEY, path TEXT NOT NULL, created INTEGER NOT NULL, published INTEGER NOT NULL DEFAULT 0)',
      'CREATE INDEX IF NOT EXISTS wall_file_staged ON wall_file_versions(published,created)',
      'CREATE INDEX IF NOT EXISTS wall_file_revisions ON wall_file_versions(path,published)',
      'CREATE TABLE IF NOT EXISTS wall_file_parts (revision TEXT NOT NULL REFERENCES wall_file_versions(revision) ON DELETE CASCADE, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(revision,part)) WITHOUT ROWID',
      'CREATE TABLE IF NOT EXISTS wall_file_heads (path TEXT PRIMARY KEY, revision TEXT NOT NULL REFERENCES wall_file_versions(revision) ON DELETE CASCADE, size INTEGER NOT NULL, mime TEXT NOT NULL)'
    ];
    const ready=db.batch(statements.map(sql=>db.prepare(sql))).catch(error=>{photoSchemas.delete(db);throw error;});
    photoSchemas.set(db,ready);
  }
  return photoSchemas.get(db);
}

export function d1Photos(db) {
  async function metadata(path) {
    await photoSchema(db);
    return db.prepare('SELECT revision,size,mime FROM wall_file_heads WHERE path=?').bind(path).first();
  }
  return {
    async put(path, data, options={}) {
      const bytes=data instanceof Uint8Array ? new Uint8Array(data.buffer,data.byteOffset,data.byteLength) : new Uint8Array(data);
      if (!bytes.length || bytes.length>photoMaxSize) throw new RangeError('Invalid photo size');
      await photoSchema(db);
      const revision=crypto.randomUUID(), mime=options.httpMetadata?.contentType || 'application/octet-stream';
      // Old unfinished uploads are invisible and can be reclaimed if an invocation was interrupted.
      await db.batch([
        db.prepare('DELETE FROM wall_file_versions WHERE revision IN (SELECT revision FROM wall_file_versions WHERE published=0 AND created<? ORDER BY created LIMIT 4)').bind(Date.now()-86400000),
        db.prepare('INSERT INTO wall_file_versions(revision,path,created) VALUES(?,?,?)').bind(revision,path,Date.now())
      ]);
      try {
        const count=Math.ceil(bytes.length/photoChunkSize);
        for (let first=0;first<count;first+=chunksPerRequest) {
          const inserts=[];
          for (let part=first;part<Math.min(count,first+chunksPerRequest);part++) {
            const piece=bytes.slice(part*photoChunkSize,(part+1)*photoChunkSize);
            inserts.push(db.prepare('INSERT INTO wall_file_parts(revision,part,bytes) VALUES(?,?,?)')
              .bind(revision,part,piece.buffer));
          }
          await db.batch(inserts);
        }
        // Every part is durable now. Publish the new head and remove only superseded committed versions.
        await db.batch([
          db.prepare('UPDATE wall_file_versions SET published=1 WHERE revision=?').bind(revision),
          db.prepare('INSERT INTO wall_file_heads(path,revision,size,mime) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET revision=excluded.revision,size=excluded.size,mime=excluded.mime').bind(path,revision,bytes.length,mime),
          db.prepare('DELETE FROM wall_file_versions WHERE path=? AND published=1 AND revision<>?').bind(path,revision)
        ]);
      } catch (error) {
        // A write that committed before a network timeout must survive the cleanup attempt.
        try { await db.prepare('DELETE FROM wall_file_versions WHERE revision=? AND published=0').bind(revision).run(); } catch {}
        throw error;
      }
    },
    async head(path) {
      const row=await metadata(path);
      return row ? {size:row.size,httpMetadata:{contentType:row.mime}} : null;
    },
    async get(path) {
      let row=await metadata(path);
      for (let attempt=0;row && attempt<3;attempt++) {
        const bytes=new Uint8Array(row.size), count=Math.ceil(row.size/photoChunkSize);
        let offset=0;
        for (let first=0;first<count;first+=chunksPerRequest) {
          const end=Math.min(count,first+chunksPerRequest);
          const {results}=await db.prepare('SELECT part,bytes FROM wall_file_parts WHERE revision=? AND part>=? AND part<? ORDER BY part')
            .bind(row.revision,first,end).all();
          if (results.length!==end-first) break;
          for (const [i,part] of results.entries()) {
            const data=part.bytes instanceof ArrayBuffer ? new Uint8Array(part.bytes) : part.bytes;
            if (part.part!==first+i || data.length!==Math.min(photoChunkSize,row.size-offset)) throw new Error('Invalid stored photo part');
            bytes.set(data,offset);
            offset+=data.length;
          }
        }
        if (offset===row.size) return {size:row.size,httpMetadata:{contentType:row.mime},body:bytes,arrayBuffer:async()=>bytes.buffer};
        // A delete or overwrite during the read can remove the old revision, never mix its bytes with another.
        const current=await metadata(path);
        if (current?.revision===row.revision) throw new Error('Incomplete stored photo');
        row=current;
      }
      if (!row) return null;
      throw new Error('Photo changed during read');
    },
    async delete(paths) {
      const keys=Array.isArray(paths) ? [...new Set(paths)] : [paths];
      if (!keys.length) return;
      await photoSchema(db);
      const removals=[];
      for (let offset=0;offset<keys.length;offset+=100) {
        const group=keys.slice(offset,offset+100);
        const slots=group.map(()=>'?').join(',');
        // Cascades also remove heads and staged parts. A superseded in-flight PUT cannot publish.
        removals.push(db.prepare('DELETE FROM wall_file_versions WHERE path IN ('+slots+')').bind(...group));
      }
      await db.batch(removals);
    }
  };
}
