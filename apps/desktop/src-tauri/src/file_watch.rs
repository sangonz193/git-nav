use ignore_files::{from_origin, IgnoreFile, IgnoreFilter};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fmt, fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock},
    time::Duration,
};
use tokio::sync::mpsc;
use watchexec::{error::{FsWatcherError, RuntimeError}, filter::Filterer, sources::fs::worker, Config};
use watchexec_events::{filekind::{FileEventKind, ModifyKind}, Event, FileType, Priority, Tag};

use crate::git::{git_output_allow_empty, git_output_bytes};
use crate::projects::{normalize_worktree_record, parse_worktree_records};

const SETTLE: Duration = Duration::from_secs(1);
const START_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(export))]
pub(crate) struct RepositoryChange {
    project_id: String,
    worktree_paths: BTreeSet<String>,
    is_shared: bool,
}

struct Root {
    path: PathBuf,
    worktree: String,
    git_name: Option<String>,
    filter: IgnoreFilter,
    tracked_ignored: Mutex<Option<BTreeSet<PathBuf>>>,
}

struct Project {
    id: String,
    git_dir: PathBuf,
    roots: Vec<Root>,
}

struct Change<'a> {
    worktree: Option<&'a str>,
    is_shared: bool,
    is_stale: bool,
}

impl Root {
    async fn load(worktree: &str, is_main: bool, git_dir: &Path) -> Option<Self> {
        let path = dunce::canonicalize(worktree).ok()?;
        let git_name = fs::read_to_string(path.join(".git"))
            .ok()
            .filter(|_| !is_main)
            .and_then(|link| Some(Path::new(link.trim()).file_name()?.to_str()?.to_string()));
        let mut filter = IgnoreFilter::empty(&path);
        let exclude = git_dir.join("info/exclude");
        if exclude.is_file() {
            let file = IgnoreFile { path: exclude, applies_in: Some(path.clone()), applies_to: None };
            filter.add_file(&file).await.ok()?;
        }
        for file in from_origin(path.as_path()).await.0.into_iter().filter(|file| file.path.ends_with(".gitignore")) {
            filter.add_file(&file).await.ok()?;
        }
        filter.finish();
        Some(Self { path, worktree: worktree.to_string(), git_name, filter, tracked_ignored: Mutex::default() })
    }

    fn includes(&self, path: &Path, is_dir: bool) -> bool {
        if !self.filter.match_path_or_ancestors(path, is_dir).is_ignore() {
            return true;
        }
        let mut tracked = self.tracked_ignored.lock().unwrap_or_else(PoisonError::into_inner);
        if tracked.is_none() {
            *tracked = tokio::task::block_in_place(|| {
                let args = ["--no-optional-locks", "ls-files", "--cached", "--ignored", "--exclude-standard", "-z"];
                let files = git_output_allow_empty(&self.worktree, &args).ok()?;
                Some(files.split_terminator('\0').map(|file| self.path.join(file)).collect())
            });
        }
        tracked.as_ref().is_none_or(|files| {
            files.range(path.to_owned()..).next().is_some_and(|file| file.starts_with(path))
        })
    }
}

impl Project {
    async fn load(id: &str) -> Option<Self> {
        let git_dir = dunce::canonicalize(id).ok()?;
        let output = git_output_bytes(id, &["--git-dir", ".", "worktree", "list", "--porcelain", "-z"])?;
        let mut roots = Vec::new();
        let records = parse_worktree_records(&String::from_utf8(output).ok()?);
        for record in records.into_iter().filter(|record| !record.is_bare && !record.is_prunable) {
            let record = normalize_worktree_record(record);
            let root = Root::load(&record.path, record.is_main, &git_dir).await;
            if Path::new(&record.path).try_exists().ok()? {
                roots.push(root?);
            }
        }
        Some(Self { id: id.to_string(), git_dir, roots })
    }

    fn root(&self, path: &Path) -> Option<&Root> {
        self.roots.iter().filter(|root| path.starts_with(&root.path)).max_by_key(|root| root.path.as_os_str().len())
    }

    fn git_path<'a>(&self, path: &'a Path) -> Option<Vec<&'a str>> {
        let relative = path.strip_prefix(&self.git_dir).ok()?;
        if self.root(path).is_some_and(|root| root.path.starts_with(&self.git_dir)) {
            return None;
        }
        relative.iter().map(|part| part.to_str()).collect()
    }

    fn change(&self, path: &Path, is_dir: bool, kind: FileEventKind) -> Option<Change<'_>> {
        let Some(git_path) = self.git_path(path) else {
            let root = self.root(path)?;
            let is_stale = path.ends_with(".gitignore")
                && path.parent().is_some_and(|dir| dir == root.path || root.filter.check_dir(dir));
            return (is_stale || root.includes(path, is_dir))
                .then_some(Change { worktree: Some(&root.worktree), is_shared: false, is_stale });
        };
        let is_stale = matches!(git_path[..], ["worktrees"] | ["worktrees", _] | ["worktrees", _, "gitdir"] | ["info", "exclude"]);
        let (git_name, file) = match git_path[..] {
            ["worktrees"] | ["worktrees", _]
                if matches!(kind, FileEventKind::Modify(ModifyKind::Any | ModifyKind::Metadata(_) | ModifyKind::Data(_))) => return None,
            [.., name] if name.ends_with(".lock") => return None,
            ["FETCH_HEAD"] | ["worktrees", _, "FETCH_HEAD"] => return None,
            ["modules", ..] => (None, "modules"),
            ["worktrees", name, "modules", ..] => (Some(name), "modules"),
            ["info", "exclude"] | ["config" | "packed-refs" | "worktrees"] | ["refs", ..]
            | ["reftable", _] | ["logs", "refs", "stash"] | ["worktrees", _] => {
                return Some(Change { worktree: None, is_shared: true, is_stale });
            }
            ["worktrees", name, file] => (Some(name), file),
            [file] => (None, file),
            _ => return None,
        };
        let root = self.roots.iter().find(|root| root.git_name.as_deref() == git_name);
        if file == "index" {
            root?.tracked_ignored.lock().unwrap_or_else(PoisonError::into_inner).take();
        }
        Some(Change { worktree: root.map(|root| root.worktree.as_str()), is_shared: file == "HEAD" || root.is_none(), is_stale })
    }

    fn watches_dir(&self, path: &Path) -> bool {
        match self.git_path(path).as_deref() {
            Some(git_path) => {
                matches!(git_path, [] | ["info" | "logs" | "reftable" | "worktrees"] | ["logs", "refs"]
                    | ["refs" | "modules", ..] | ["worktrees", _] | ["worktrees", _, "modules", ..])
            }
            None => self.root(path).is_some_and(|root| root.includes(path, true)),
        }
    }
}

#[derive(Clone, Default)]
struct Projects(Arc<RwLock<Vec<Project>>>);

impl fmt::Debug for Projects {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Projects")
    }
}

impl Filterer for Projects {
    fn check_dir(&self, path: &Path) -> Result<bool, RuntimeError> {
        Ok(self.0.read().unwrap_or_else(PoisonError::into_inner).iter().any(|project| project.watches_dir(path)))
    }

    fn check_event(&self, _event: &Event, _priority: Priority) -> Result<bool, RuntimeError> {
        Ok(true)
    }
}

#[derive(Default)]
struct Batch {
    changes: BTreeMap<String, RepositoryChange>,
    is_stale: bool,
}

impl Batch {
    fn add(&mut self, projects: &Projects, event: &Event) {
        let kind = event.tags.iter().find_map(|tag| match tag {
            Tag::FileEventKind(kind) => Some(*kind),
            _ => None,
        }).unwrap_or_default();
        if kind.is_access() {
            return;
        }
        self.is_stale |= event.paths().next().is_none() || kind == FileEventKind::Other;
        for (path, file_type) in event.paths() {
            for project in projects.0.read().unwrap_or_else(PoisonError::into_inner).iter() {
                let Some(change) = project.change(path, file_type == Some(&FileType::Dir), kind) else {
                    continue;
                };
                self.is_stale |= change.is_stale;
                let entry = self.changes.entry(project.id.clone()).or_default();
                entry.project_id.clone_from(&project.id);
                entry.worktree_paths.extend(change.worktree.map(str::to_string));
                entry.is_shared |= change.is_shared;
            }
        }
    }
}

#[derive(Default)]
struct Health {
    watched: HashSet<String>,
    has_failed: bool,
    is_stale: bool,
    shown: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct FileWatch {
    config: Arc<Config>,
    projects: Projects,
    health: Arc<Mutex<Health>>,
    emit: Arc<dyn Fn(RepositoryChange) + Send + Sync>,
}

impl FileWatch {
    pub(crate) fn start(emit: impl Fn(RepositoryChange) + Send + Sync + 'static) -> Self {
        #[cfg(target_os = "macos")]
        raise_open_file_limit();
        let watch = Self {
            config: Arc::default(),
            projects: Projects::default(),
            health: Arc::default(),
            emit: Arc::new(emit),
        };
        watch.config.follow_symlinks.replace(false);
        let (event_sender, events) = async_priority_channel::unbounded();
        let (error_sender, mut errors) = mpsc::channel::<RuntimeError>(64);
        let failing = watch.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(error) = errors.recv().await {
                if let RuntimeError::FsWatcher { err, .. } = &error {
                    if failing.lost_coverage(err) {
                        failing.fail(&error.to_string());
                    }
                }
            }
        });
        let running = watch.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = worker(running.config.clone(), error_sender, event_sender).await {
                running.fail(&error.to_string());
            }
        });
        let reporting = watch.clone();
        tauri::async_runtime::spawn(async move {
            while let Ok((event, _)) = events.recv().await {
                let mut batch = Batch::default();
                batch.add(&reporting.projects, &event);
                let settled = tokio::time::sleep(SETTLE);
                tokio::pin!(settled);
                loop {
                    tokio::select! {
                        () = &mut settled => break,
                        Ok((event, _)) = events.recv() => batch.add(&reporting.projects, &event),
                    }
                }
                reporting.health().is_stale |= batch.is_stale;
                batch.changes.into_values().for_each(|change| (reporting.emit)(change));
            }
        });
        watch
    }

    fn health(&self) -> MutexGuard<'_, Health> {
        self.health.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn lost_coverage(&self, error: &FsWatcherError) -> bool {
        match error {
            FsWatcherError::PathRemove { .. } => false,
            FsWatcherError::PathAdd { path, .. } if matches!(path.try_exists(), Ok(false)) => {
                self.config.pathset.get().iter().any(|root| root.as_ref().starts_with(path))
            }
            FsWatcherError::PathScan { err, .. } => err.kind() != std::io::ErrorKind::NotFound,
            FsWatcherError::Event(err) => !matches!(&err.paths[..], [path] if matches!(path.try_exists(), Ok(false))),
            _ => true,
        }
    }

    fn fail(&self, error: &str) {
        log::warn!("Stopped watching files: {error}");
        let mut health = self.health();
        health.watched.clear();
        health.has_failed = true;
        drop(health);
        self.config.pathset(Vec::<PathBuf>::new());
    }

    pub(crate) fn is_watching(&self, project_id: &str) -> bool {
        self.health().watched.contains(project_id)
    }

    pub(crate) fn show(&self, project_ids: impl IntoIterator<Item = String>) {
        let shown: Vec<_> = project_ids.into_iter().collect();
        let mut health = self.health();
        if shown == health.shown && !health.is_stale {
            return;
        }
        *health = Health { shown: shown.clone(), ..Health::default() };
        drop(health);
        tauri::async_runtime::block_on(self.watch(&shown));
    }

    async fn watch(&self, shown: &[String]) {
        let mut projects = Vec::new();
        for id in shown {
            projects.extend(Project::load(id).await);
        }
        let paths: Vec<_> = projects
            .iter()
            .flat_map(|project| project.roots.iter().map(|root| root.path.clone()).chain([project.git_dir.clone()]))
            .collect();
        // Changing the watched paths can drop events, so every worktree counts as changed afterwards.
        let changes: Vec<_> = projects
            .iter()
            .map(|project| RepositoryChange {
                project_id: project.id.clone(),
                worktree_paths: project.roots.iter().map(|root| root.worktree.clone()).collect(),
                is_shared: true,
            })
            .collect();
        *self.projects.0.write().unwrap_or_else(PoisonError::into_inner) = projects;
        // A new filter forces traversal even when the roots are unchanged.
        self.config.filterer.replace(self.projects.clone());
        let mut ready = self.config.fs_ready();
        self.config.pathset(paths);
        let is_ready = tokio::time::timeout(START_TIMEOUT, ready.changed()).await.is_ok_and(|ready| ready.is_ok());
        let mut health = self.health();
        if !is_ready || health.has_failed {
            return;
        }
        health.watched = changes.iter().map(|change| change.project_id.clone()).collect();
        drop(health);
        changes.into_iter().for_each(|change| (self.emit)(change));
    }
}

#[cfg(target_os = "macos")]
const MAX_OPEN_FILES: u64 = 10_240;

#[cfg(target_os = "macos")]
fn raise_open_file_limit() {
    // Each watched folder uses file descriptors. Watching 41 worktrees took 477, above the usual macOS default of 256.
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: both calls only access `limit`, which outlives them.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) == 0 && limit.rlim_cur < MAX_OPEN_FILES {
            limit.rlim_cur = limit.rlim_max.min(MAX_OPEN_FILES);
            libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{project_id, worktree_path};
    use crate::test_support::{remove_scratch_repository, scratch_repository};
    use std::{sync::mpsc::channel, time::Instant};
    use watchexec_events::filekind::{AccessKind, CreateKind, FileEventKind::*, RemoveKind, RenameMode};

    #[test]
    fn reports_only_the_changed_worktree_and_ignores_reads() {
        let (path, run) = scratch_repository("file-watch");
        let linked = format!("{path}-linked");
        let main = worktree_path(&path).unwrap();
        let root = Path::new(&main);
        fs::create_dir(root.join("ignored")).unwrap();
        let rules = "ignored/\nignored.txt\n";
        fs::write(root.join(".gitignore"), rules).unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "first"]);
        run(&["worktree", "add", "--detach", &linked]);
        let other = worktree_path(&linked).unwrap();
        let id = project_id(&path).unwrap();
        let project = tauri::async_runtime::block_on(Project::load(&id)).unwrap();
        let git = project.git_dir.clone();
        let admin = git.join("worktrees").join(Path::new(&linked).file_name().unwrap());
        assert!(!project.watches_dir(&root.join("ignored")));
        let projects = Projects(Arc::new(RwLock::new(vec![project])));
        let report = |path: PathBuf, kind| {
            let file_type = path.is_dir().then_some(FileType::Dir);
            let tags = vec![Tag::FileEventKind(kind), Tag::Path { path, file_type }];
            let mut batch = Batch::default();
            batch.add(&projects, &Event { tags, ..Event::default() });
            (batch.changes.remove(&id), batch.is_stale)
        };
        let modified = |path| report(path, Modify(ModifyKind::Any));
        let change = |worktree: Option<&String>, is_shared| {
            let worktree_paths = worktree.into_iter().cloned().collect();
            Some(RepositoryChange { project_id: id.clone(), worktree_paths, is_shared })
        };
        let local = |worktree| (change(Some(worktree), false), false);

        assert_eq!(report(admin.join("index.lock"), Create(CreateKind::File)), (None, false));
        assert_eq!(modified(admin.clone()), (None, false));
        assert_eq!(report(admin.join("index"), Modify(ModifyKind::Name(RenameMode::To))), local(&other));
        assert_eq!(modified(Path::new(&other).join("file")), local(&other));
        assert_eq!(modified(admin.join("HEAD")), (change(Some(&other), true), false));
        assert_eq!(modified(git.join("FETCH_HEAD")), (None, false));
        assert_eq!(modified(git.join("refs/heads/FETCH_HEAD")), (change(None, true), false));
        assert_eq!(modified(git.join("info/exclude")), (change(None, true), true));
        assert_eq!(modified(admin.join("gitdir")), (change(Some(&other), false), true));
        for kind in [Create(CreateKind::Folder), Remove(RemoveKind::Folder), Modify(ModifyKind::Name(RenameMode::From))] {
            assert_eq!(report(admin.clone(), kind), (change(None, true), true));
        }

        assert_eq!(report(git.join("index"), Access(AccessKind::Read)), (None, false));
        assert_eq!(report(root.to_owned(), Other), (change(Some(&main), false), true));
        assert_eq!(modified(root.join(".gitignore")), (change(Some(&main), false), true));
        assert_eq!(modified(root.join("ignored/.gitignore")), (None, false));
        assert_eq!(modified(root.join("ignored/file")), (None, false));
        let ignored = root.join("ignored.txt");
        fs::write(&ignored, "one").unwrap();
        assert_eq!(modified(ignored.clone()), (None, false));
        run(&["add", "-f", "ignored.txt"]);
        assert_eq!(modified(git.join("index")), local(&main));
        assert_eq!(modified(ignored.clone()), local(&main));
        run(&["restore", "--staged", "ignored.txt"]);
        assert_eq!(modified(git.join("index")), local(&main));
        assert_eq!(modified(ignored), (None, false));

        let index = || fs::read(git.join("index")).unwrap();
        let before = index();
        fs::write(root.join(".gitignore"), rules).unwrap();
        crate::worktrees::worktree_status(path.clone(), None).unwrap();
        crate::worktrees::worktree_is_dirty(&path).unwrap();
        crate::working_tree::working_tree_fingerprint(path.clone()).unwrap();
        crate::worktrees::repository_state(path.clone()).unwrap();
        crate::graph::repository_fingerprint(path.clone());
        assert_eq!(index(), before);
        remove_scratch_repository(&linked);
        remove_scratch_repository(&path);
    }

    fn watch(worktree: &str) -> (FileWatch, impl Fn(&str)) {
        let id = project_id(worktree).unwrap();
        let (sender, changes) = channel();
        let watch = FileWatch::start(move |change| drop(sender.send(change)));
        let running = watch.clone();
        let wait_for = move |expected: &str| {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                running.show([id.clone()]);
                assert!(running.is_watching(&id));
                let timeout = deadline.saturating_duration_since(Instant::now());
                if changes.recv_timeout(timeout).unwrap().worktree_paths.contains(expected) { break; }
            }
        };
        wait_for(worktree);
        (watch, wait_for)
    }

    #[test]
    fn follows_a_moved_worktree_even_if_a_locked_one_is_missing() {
        let (path, run) = scratch_repository("watch-bare");
        run(&["commit", "--quiet", "--allow-empty", "-m", "base"]);
        run(&["clone", "--bare", ".", "bare"]);
        run(&["--git-dir=bare", "worktree", "add", "--detach", "--lock", "bare/missing"]);
        remove_scratch_repository(&format!("{path}/bare/missing"));
        run(&["--git-dir=bare", "worktree", "add", "--detach", "bare/one"]);
        let (watch, wait_for) = watch(&worktree_path(&format!("{path}/bare/one")).unwrap());
        run(&["--git-dir=bare", "worktree", "move", "bare/one", "bare/two"]);
        let moved = worktree_path(&format!("{path}/bare/two")).unwrap();
        wait_for(&moved);
        fs::write(Path::new(&moved).join("file"), "edit").unwrap();
        wait_for(&moved);
        watch.show([]);
        assert!(!watch.is_watching(&project_id(&moved).unwrap()));
        remove_scratch_repository(&path);
    }

    #[test]
    fn tracks_ignored_files_and_submodule_commits_in_a_linked_worktree() {
        let (path, run) = scratch_repository("watch-ignored");
        let linked = format!("{path}-linked");
        run(&["commit", "--quiet", "--allow-empty", "-m", "base"]);
        run(&["worktree", "add", "--detach", &linked]);
        let other = worktree_path(&linked).unwrap();
        let root = Path::new(&other);
        fs::create_dir(root.join("ignored")).unwrap();
        fs::write(root.join("ignored/file"), "original").unwrap();
        run(&["-C", &linked, "add", "ignored/file"]);
        let id = project_id(&path).unwrap();
        fs::write(Path::new(&id).join("info/exclude"), "ignored/\nskip\n").unwrap();
        run(&["-C", &linked, "-c", "protocol.file.allow=always", "submodule", "add", &path, "sub"]);
        let project = tauri::async_runtime::block_on(Project::load(&id)).unwrap();
        assert!(project.watches_dir(&root.join("ignored")));
        assert!(project.change(&root.join("ignored/other"), false, Any).is_none());
        assert!(project.change(&root.join("skip"), false, Any).is_none());
        let (watch, wait_for) = watch(&other);
        fs::write(root.join("ignored/file"), "tracked").unwrap();
        wait_for(&other);
        run(&["-C", &linked, "-C", "sub", "-c", "user.email=t@example.com", "-c", "user.name=Test",
            "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "next"]);
        wait_for(&other);
        watch.show([]);
        remove_scratch_repository(&linked);
        remove_scratch_repository(&path);
    }

    #[test]
    fn ignores_vanished_lock_files() {
        let watch = FileWatch::start(|_| {});
        assert!(!watch.config.follow_symlinks.get());
        let scan = |kind| FsWatcherError::PathScan { path: "index.lock".into(), err: std::io::Error::from(kind) };
        assert!(!watch.lost_coverage(&scan(std::io::ErrorKind::NotFound)));
        assert!(watch.lost_coverage(&scan(std::io::ErrorKind::PermissionDenied)));
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(watch.lost_coverage(&FsWatcherError::PathAdd { path: ".".into(), err: denied.into() }));
    }
}
