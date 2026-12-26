//! Which agents use `Delve mcp`. Each has an empty file named after it: its
//! time is when the agent was last here, and every open session holds a lock
//! on it. macOS drops the lock when the process ends, however it ends.

use serde::Serialize;
use std::{
    fs::{self, File, TryLockError},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Debug, PartialEq)]
pub struct Agent {
    /// What it calls itself, such as "claude-code".
    name: String,
    connected: bool,
    /// Milliseconds since 1970.
    seen: u64,
}

pub struct Session(File);

impl Session {
    /// Only for the user's information, so failing to record it is fine.
    pub fn open(data_dir: &Path, name: &str) -> Option<Session> {
        let name: String = name.chars().map(|c| if c.is_alphanumeric() || "-_ ".contains(c) { c } else { '-' }).take(60).collect();
        let dir = data_dir.join("agents");
        fs::create_dir_all(&dir).ok()?;
        let file = File::create(dir.join(if name.trim().is_empty() { "unknown" } else { name.trim() })).ok()?;
        file.lock_shared().ok()?;
        let s = Session(file);
        s.seen();
        Some(s)
    }
    pub fn seen(&self) {
        let _ = self.0.set_modified(SystemTime::now());
    }
}

/// Connected ones first, then the most recent.
pub fn list(data_dir: &Path) -> Vec<Agent> {
    let Ok(dir) = fs::read_dir(data_dir.join("agents")) else { return vec![] };
    let mut all: Vec<Agent> = dir
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| !n.starts_with('.'))?;
            let file = File::open(e.path()).ok()?;
            let seen = file.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
            Some(Agent { name, connected: matches!(file.try_lock(), Err(TryLockError::WouldBlock)), seen })
        })
        .collect();
    all.sort_by_key(|a| std::cmp::Reverse((a.connected, a.seen)));
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_sessions() {
        let t = tempfile::tempdir().unwrap();
        let state = || list(t.path()).into_iter().map(|a| (a.name, a.connected)).collect::<Vec<_>>();
        assert_eq!(state(), []);
        let one = Session::open(t.path(), "claude-code").unwrap();
        let two = Session::open(t.path(), "claude-code").unwrap();
        drop(Session::open(t.path(), "../../evil").unwrap());
        assert_eq!(state(), [("claude-code".into(), true), ("------evil".into(), false)]);
        drop(one);
        assert!(state()[0].1, "another session is still open");
        drop(two);
        assert!(state().iter().all(|a| !a.1));
        assert!(list(t.path())[0].seen > 1_700_000_000_000);
    }
}
