// Veenara engine queue protocol v1. Vendored by Film and Sound for standalone use.
use rusqlite::{params, Connection, TransactionBehavior};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    time::Duration,
};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    format!("Engine queue: {e}")
}
pub fn root() -> Result<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or("Local profile unavailable")?;
    Ok(PathBuf::from(base).join("OpenSchooler/Veenara/Engines"))
}
pub fn open(dir: &Path) -> Result<Connection> {
    fs::create_dir_all(dir).map_err(err)?;
    let db = Connection::open(dir.join("queue.sqlite")).map_err(err)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS jobs(
          id INTEGER PRIMARY KEY AUTOINCREMENT, app TEXT NOT NULL, engine TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'waiting', created INTEGER NOT NULL DEFAULT(unixepoch()),
          started INTEGER, ended INTEGER, progress INTEGER);
        CREATE UNIQUE INDEX IF NOT EXISTS one_running ON jobs(state) WHERE state='running';
        CREATE TABLE IF NOT EXISTS holds(engine TEXT PRIMARY KEY);",
    )
    .map_err(err)?;
    Ok(db)
}
fn path(dir: &Path, id: i64) -> PathBuf {
    dir.join(format!("owner-{id}.lock"))
}
// A slow render and a crashed owner must never be distinguished by elapsed time.
// Call only under BEGIN IMMEDIATE. Owners lock before committing their ticket.
pub fn recover(db: &Connection, dir: &Path) -> Result<()> {
    let mut stmt = db
        .prepare("SELECT id FROM jobs WHERE state IN ('running','waiting')")
        .map_err(err)?;
    let ids = stmt
        .query_map([], |r| r.get::<_, i64>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    for id in ids {
        let file = path(dir, id);
        match File::options().write(true).open(&file) {
            Ok(f) => match f.try_lock() {
                Err(std::fs::TryLockError::WouldBlock) => continue,
                Err(e) => return Err(err(e)),
                Ok(()) => {}
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(err(e)),
        }
        db.execute(
            "UPDATE jobs SET state='interrupted',ended=unixepoch() WHERE id=?",
            [id],
        )
        .map_err(err)?;
        let _ = fs::remove_file(file);
    }
    Ok(())
}
pub struct Ticket {
    dir: PathBuf,
    db: Connection,
    pub id: i64,
    owner: Option<File>,
    running: bool,
}
impl Ticket {
    pub fn new(engine: &str) -> Result<Self> {
        Self::at(root()?, env!("CARGO_PKG_NAME"), engine)
    }
    pub fn at(dir: PathBuf, app: &str, engine: &str) -> Result<Self> {
        let mut db = open(&dir)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        recover(&tx, &dir)?;
        tx.execute(
            "INSERT INTO jobs(app,engine) VALUES(?,?)",
            params![app, engine],
        )
        .map_err(err)?;
        let id = tx.last_insert_rowid();
        let owner = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path(&dir, id))
            .map_err(err)?;
        owner.try_lock().map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(Self {
            dir,
            db,
            id,
            owner: Some(owner),
            running: false,
        })
    }
    pub fn claim(&mut self) -> Result<bool> {
        if self.running {
            return Ok(true);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        recover(&tx, &self.dir)?;
        let state: String = tx
            .query_row("SELECT state FROM jobs WHERE id=?", [self.id], |r| r.get(0))
            .map_err(err)?;
        if state != "waiting" {
            return Err(format!("Engine job {}: {state}", self.id));
        }
        let changed = tx
            .execute(
                "UPDATE jobs SET state='running',started=unixepoch()
            WHERE id=? AND NOT EXISTS(SELECT 1 FROM jobs WHERE state='running')
            AND id=(SELECT min(id) FROM jobs WHERE state='waiting'
                AND NOT EXISTS(SELECT 1 FROM holds WHERE holds.engine IN ('*',jobs.engine)))",
                [self.id],
            )
            .map_err(err)?;
        tx.commit().map_err(err)?;
        self.running = changed == 1;
        Ok(self.running)
    }
    pub fn wait(&mut self, cancel: impl Fn() -> bool) -> Result<()> {
        while !cancel() {
            if self.claim()? {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(350));
        }
        self.finish("cancelled")?;
        Err("Cancelled while waiting for the engine".into())
    }
    pub fn progress(&self, percent: u8) -> Result<()> {
        self.db
            .execute(
                "UPDATE jobs SET progress=? WHERE id=? AND state='running'",
                params![percent.min(100), self.id],
            )
            .map_err(err)?;
        Ok(())
    }
    pub fn finish(&mut self, state: &str) -> Result<()> {
        self.db
            .execute(
                "UPDATE jobs SET state=?,ended=unixepoch() WHERE id=? AND ended IS NULL",
                params![state, self.id],
            )
            .map_err(err)?;
        self.owner.take();
        let _ = fs::remove_file(path(&self.dir, self.id));
        Ok(())
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if self.owner.is_some() {
            let _ = self.finish("interrupted");
        }
    }
}
