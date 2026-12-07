use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, collections::HashSet, path::PathBuf, sync::Arc, sync::Mutex, sync::OnceLock};
use crate::process::{parallel_map, PARALLEL_MAP_WORKERS};
use crate::projects::parse_worktree_records;
use crate::git::{
    default_branch_override, git_output, git_output_allow_empty, git_output_bytes, git_output_bytes_allow_empty,
    git_ref_lines, git_result, git_succeeds, patch_id, primary_local_branch, primary_revision,
    primary_revision_with_override, ref_label, replaced_default_branches, resolve_commit,
};
use crate::pull_requests::{
    GithubRepository, github_repositories, pull_request_database, pull_request_database_path,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchCleanup {
    candidates: Vec<String>,
    deleted: Vec<String>,
    failed: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CleanupReason {
    SquashMergedPullRequest,
    MergedIntoDefaultBranch,
    SquashedIntoDefaultBranch,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CleanupCandidate {
    pub(crate) branch: String,
    reasons: Vec<CleanupReason>,
    missing_worktrees: Vec<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CleanupOptions {
    pub(crate) delete_merged_pull_request_branches: bool,
    pub(crate) delete_merged_branches: bool,
    pub(crate) delete_squash_merged_branches: bool,
}

pub(crate) struct SquashCandidate {
    hash: String,
    tree: String,
    paths: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SquashTipMemo {
    base: String,
    tree: String,
    paths: Vec<String>,
    patch_id: Option<String>,
    result: Option<String>,
    primary: String,
}

#[derive(Clone)]
pub(crate) struct SquashTip {
    hash: String,
    tree: String,
}

static LOCAL_SQUASH_MERGE_MEMO: OnceLock<Mutex<HashMap<String, HashMap<String, SquashTipMemo>>>> = OnceLock::new();
static LOCAL_SQUASH_MERGE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
const MAX_MEMOIZED_SQUASH_TIPS: usize = 4096;

#[cfg(test)]
static SQUASH_CANDIDATE_WALKS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();

#[cfg(test)]
static SQUASH_REACHABILITY_WALKS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();

fn local_squash_merge_memo() -> &'static Mutex<HashMap<String, HashMap<String, SquashTipMemo>>> {
    LOCAL_SQUASH_MERGE_MEMO.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
fn record_squash_candidate_walk(repo_path: &str) {
    *SQUASH_CANDIDATE_WALKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .entry(repo_path.to_string())
        .or_default() += 1;
}

#[cfg(not(test))]
fn record_squash_candidate_walk(_repo_path: &str) {}

#[cfg(test)]
fn record_squash_reachability_walk(repo_path: &str) {
    *SQUASH_REACHABILITY_WALKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .entry(repo_path.to_string())
        .or_default() += 1;
}

#[cfg(not(test))]
fn record_squash_reachability_walk(_repo_path: &str) {}

fn local_squash_merge_lock(repo_path: &str) -> Arc<Mutex<()>> {
    LOCAL_SQUASH_MERGE_LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .entry(repo_path.to_string())
        .or_default()
        .clone()
}

fn store_local_squash_merge_memos(repo_path: &str, mut next: HashMap<String, SquashTipMemo>) {
    if next.len() > MAX_MEMOIZED_SQUASH_TIPS {
        next = next.into_iter().take(MAX_MEMOIZED_SQUASH_TIPS).collect();
    }
    let mut memos = local_squash_merge_memo().lock().unwrap();
    if next.is_empty() {
        memos.remove(repo_path);
    } else {
        memos.insert(repo_path.to_string(), next);
    }
    while memos.values().map(HashMap::len).sum::<usize>() > MAX_MEMOIZED_SQUASH_TIPS {
        let Some(stale_repo) = memos.keys().find(|path| path.as_str() != repo_path).cloned() else {
            break;
        };
        memos.remove(&stale_repo);
    }
}

fn squash_candidates_for_base<'a>(candidates: &'a [SquashCandidate], hashes: &HashSet<&str>) -> Vec<&'a SquashCandidate> {
    candidates
        .iter()
        .filter(|candidate| hashes.contains(candidate.hash.as_str()))
        .collect()
}

// One record per commit, carrying the tree and the paths it touched, so neither the tree comparison
// nor the path filter has to spawn a process per candidate.
fn squash_candidates(repo_path: &str, range: &str) -> Result<Vec<SquashCandidate>, String> {
    record_squash_candidate_walk(repo_path);
    let output = git_output_allow_empty(repo_path, &["log", "--no-merges", "--format=%x00%H %T", "--name-only", range])?;
    Ok(output
        .split('\0')
        .filter_map(|record| {
            let mut lines = record.lines().filter(|line| !line.is_empty());
            let (hash, tree) = lines.next()?.split_once(' ')?;
            let mut paths: Vec<_> = lines.map(str::to_string).collect();
            paths.sort();
            Some(SquashCandidate { hash: hash.to_string(), tree: tree.to_string(), paths })
        })
        .collect())
}

fn git_is_ancestor(repo_path: &str, ancestor: &str, descendant: &str) -> Result<bool, String> {
    let output = git_result(repo_path, &["merge-base", "--is-ancestor", ancestor, descendant])?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(String::from_utf8_lossy(&output.stderr).trim().to_string()),
    }
}

fn cached_squash_targets_reachable(
    repo_path: &str,
    primary_hash: &str,
    targets: impl Iterator<Item = String>,
) -> HashSet<String> {
    record_squash_reachability_walk(repo_path);
    targets
        .collect::<HashSet<_>>()
        .into_iter()
        .filter(|target| git_is_ancestor(repo_path, target, primary_hash).unwrap_or(false))
        .collect()
}

const OCTOPUS_MERGE_BASE_BATCH_SIZE: usize = 128;

fn octopus_merge_base_once(repo_path: &str, revisions: &[&str]) -> Result<Option<String>, String> {
    let output = git_result(repo_path, &[&["merge-base", "--octopus"], revisions].concat())?;
    match output.status.code() {
        Some(0) => Ok(Some(String::from_utf8(output.stdout).map_err(|error| error.to_string())?.trim().to_string())),
        Some(1) => Ok(None),
        _ => Err(String::from_utf8_lossy(&output.stderr).trim().to_string()),
    }
}

fn octopus_merge_base(repo_path: &str, revisions: &[&str]) -> Result<Option<String>, String> {
    if revisions.len() <= OCTOPUS_MERGE_BASE_BATCH_SIZE {
        return octopus_merge_base_once(repo_path, revisions);
    }
    // Windows limits process command lines to 32 KiB.
    let mut bases = Vec::new();
    for batch in revisions.chunks(OCTOPUS_MERGE_BASE_BATCH_SIZE) {
        let Some(base) = octopus_merge_base_once(repo_path, batch)? else {
            return Ok(None);
        };
        bases.push(base);
    }
    let revisions: Vec<_> = bases.iter().map(String::as_str).collect();
    octopus_merge_base(repo_path, &revisions)
}

fn candidate_patch_id(repo_path: &str, hash: &str, patches: &Mutex<HashMap<String, Option<String>>>) -> Result<String, ()> {
    let cached = patches.lock().unwrap().get(hash).cloned();
    let patch = match cached {
        Some(patch) => patch,
        // Computed without the lock so workers run their git processes in parallel.
        None => {
            let patch = patch_id(repo_path, &["show", hash]);
            patches.lock().unwrap().insert(hash.to_string(), patch.clone());
            patch
        }
    };
    patch.ok_or(())
}

fn squash_merge_target_from_memo(
    memo: &SquashTipMemo,
    candidates: &[&SquashCandidate],
    mut candidate_patch: impl FnMut(&str) -> Result<String, ()>,
) -> Result<Option<String>, ()> {
    if let Some(candidate) = candidates.iter().find(|candidate| candidate.tree == memo.tree) {
        return Ok(Some(candidate.hash.clone()));
    }
    if memo.paths.is_empty() {
        return Ok(None);
    }
    let branch_patch = memo.patch_id.as_deref().unwrap();
    for candidate in candidates.iter().filter(|candidate| candidate.paths == memo.paths) {
        if candidate_patch(&candidate.hash)? == branch_patch {
            return Ok(Some(candidate.hash.clone()));
        }
    }
    Ok(None)
}

fn compute_squash_tip_memo(
    repo_path: &str,
    tip: &SquashTip,
    base: &str,
    primary: &str,
    candidates: &[&SquashCandidate],
    candidate_patch: impl FnMut(&str) -> Result<String, ()>,
) -> Result<SquashTipMemo, ()> {
    let mut memo = SquashTipMemo {
        base: base.to_string(),
        tree: tip.tree.clone(),
        paths: Vec::new(),
        patch_id: None,
        result: None,
        primary: primary.to_string(),
    };
    if let Some(candidate) = candidates.iter().find(|candidate| candidate.tree == memo.tree) {
        memo.result = Some(candidate.hash.clone());
        return Ok(memo);
    }
    memo.paths = git_output_allow_empty(repo_path, &["diff", "--name-only", base, &tip.hash])
        .map_err(|_| ())?
        .lines()
        .map(str::to_string)
        .collect();
    memo.paths.sort();
    if memo.paths.is_empty() {
        return Ok(memo);
    }
    memo.patch_id = patch_id(repo_path, &["diff", base, &tip.hash]);
    if memo.patch_id.is_none() {
        return Err(());
    }
    memo.result = squash_merge_target_from_memo(&memo, candidates, candidate_patch)?;
    Ok(memo)
}

fn squash_search_reference(repo_path: &str) -> Result<String, String> {
    let primary = primary_revision(repo_path)?;
    if !primary.starts_with("refs/remotes/") {
        return Ok(primary);
    }
    let local = format!("refs/heads/{}", primary_local_branch(repo_path, &primary));
    let upstream = git_output_bytes(repo_path, &["for-each-ref", "--format=%(refname)%00%(upstream)", &local]);
    let tracks_primary = upstream.as_deref().is_some_and(|output| {
        git_ref_lines(output)
            .filter_map(|line| line.split_once('\0'))
            .any(|(reference, upstream)| reference == local && upstream == primary)
    });
    if tracks_primary
        && git_succeeds(repo_path, &["merge-base", "--is-ancestor", &primary, &local])
    {
        return Ok(local);
    }
    Ok(primary)
}

fn cold_squash_tip_memos(
    repo_path: &str,
    primary_hash: &str,
    tips: &[SquashTip],
    candidate_patches: HashMap<String, Option<String>>,
) -> HashMap<String, SquashTipMemo> {
    let branch_bases: Vec<_> = parallel_map(tips, |tip| {
        git_output(repo_path, &["merge-base", &tip.hash, primary_hash]).map(|base| (tip, base))
    })
    .into_iter()
    .flatten()
    .collect();
    let mut tips_by_base = HashMap::new();
    for (tip, base) in branch_bases {
        tips_by_base.entry(base).or_insert_with(Vec::new).push(tip);
    }
    let bases: Vec<_> = tips_by_base.into_iter().collect();
    if bases.is_empty() {
        return HashMap::new();
    }
    let mut revisions = vec![primary_hash];
    revisions.extend(bases.iter().map(|(base, _)| base.as_str()));
    let Ok(oldest_base) = octopus_merge_base(repo_path, &revisions) else {
        return HashMap::new();
    };
    let Ok(shared) = oldest_base
        .map(|base| squash_candidates(repo_path, &format!("{base}..{primary_hash}")))
        .transpose()
    else {
        return HashMap::new();
    };
    let candidate_patches = Mutex::new(candidate_patches);
    let mut memos = HashMap::new();
    for batch in bases.chunks(PARALLEL_MAP_WORKERS * 2) {
        let separate;
        let candidates = match &shared {
            Some(shared) => parallel_map(batch, |(base, _)| {
                let hashes = git_output_allow_empty(
                    repo_path,
                    &["rev-list", "--no-merges", &format!("{base}..{primary_hash}")],
                )
                .ok()?;
                Some(squash_candidates_for_base(shared, &hashes.lines().collect()))
            }),
            None => {
                separate = parallel_map(batch, |(base, _)| {
                    squash_candidates(repo_path, &format!("{base}..{primary_hash}")).ok()
                });
                separate
                    .iter()
                    .map(|candidates| candidates.as_ref().map(|candidates| candidates.iter().collect()))
                    .collect()
            }
        };
        let jobs: Vec<_> = batch
            .iter()
            .zip(&candidates)
            .filter_map(|((base, tips), candidates)| Some((base, tips, candidates.as_ref()?)))
            .flat_map(|(base, tips, candidates)| tips.iter().map(move |tip| (tip, base, candidates)))
            .collect();
        memos.extend(
            parallel_map(&jobs, |(tip, base, candidates)| {
                compute_squash_tip_memo(repo_path, tip, base, primary_hash, candidates, |hash| {
                    candidate_patch_id(repo_path, hash, &candidate_patches)
                })
                .ok()
                .map(|memo| (tip.hash.clone(), memo))
            })
            .into_iter()
            .flatten(),
        );
    }
    memos
}

// Concurrent callers wait for the first search and reuse its memo.
fn local_squash_merges(repo_path: &str) -> Vec<(String, String)> {
    let lock = local_squash_merge_lock(repo_path);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Ok(primary) = squash_search_reference(repo_path) else {
        return Vec::new();
    };
    let Ok(primary_hash) = resolve_commit(repo_path, &primary) else {
        return Vec::new();
    };
    let Ok(branches) = git_output_allow_empty(
        repo_path,
        &["for-each-ref", "--no-merged", &primary_hash, "--format=%(objectname) %(tree)", "refs/heads"],
    ) else {
        return Vec::new();
    };
    let mut seen_tips = HashSet::new();
    let tips: Vec<_> = branches
        .lines()
        .filter_map(|line| line.split_once(' '))
        .filter(|(hash, _)| seen_tips.insert(*hash))
        .map(|(hash, tree)| SquashTip { hash: hash.to_string(), tree: tree.to_string() })
        .collect();
    let previous = local_squash_merge_memo()
        .lock()
        .unwrap()
        .get(repo_path)
        .cloned()
        .unwrap_or_default();
    let mut next = HashMap::new();
    let mut edges = Vec::new();
    let mut advanced: HashMap<String, Vec<(SquashTip, SquashTipMemo)>> = HashMap::new();
    let mut cold = Vec::new();
    for tip in &tips {
        match previous.get(&tip.hash).cloned() {
            Some(memo) if memo.result.is_some() && memo.primary == primary_hash => {
                edges.push((tip.hash.clone(), memo.result.clone().unwrap()));
                next.insert(tip.hash.clone(), memo);
            }
            Some(memo) if memo.primary == primary_hash => {
                next.insert(tip.hash.clone(), memo);
            }
            Some(memo) => advanced.entry(memo.primary.clone()).or_default().push((tip.clone(), memo)),
            None => cold.push(tip.clone()),
        }
    }
    let candidate_patches = Mutex::new(HashMap::new());
    for (old_primary, entries) in advanced {
        match git_is_ancestor(repo_path, &old_primary, &primary_hash) {
            Ok(true) => {
                let mut pending = Vec::new();
                for (tip, memo) in entries {
                    let Some(base) = git_output(repo_path, &["merge-base", &tip.hash, &primary_hash]) else {
                        cold.push(tip);
                        continue;
                    };
                    if base != memo.base {
                        cold.push(tip);
                    } else if let Some(target) = memo.result.clone() {
                        let mut memo = memo;
                        memo.primary = primary_hash.clone();
                        edges.push((tip.hash.clone(), target));
                        next.insert(tip.hash, memo);
                    } else {
                        pending.push((tip, memo));
                    }
                }
                if pending.is_empty() {
                    continue;
                }
                match squash_candidates(repo_path, &format!("{old_primary}..{primary_hash}")) {
                Ok(candidates) => {
                    let candidates: Vec<_> = candidates.iter().collect();
                    for (tip, mut memo) in pending {
                        match squash_merge_target_from_memo(&memo, &candidates, |hash| {
                            candidate_patch_id(repo_path, hash, &candidate_patches)
                        }) {
                            Ok(result) => {
                                memo.result = result;
                                memo.primary = primary_hash.clone();
                                if let Some(target) = &memo.result {
                                    edges.push((tip.hash.clone(), target.clone()));
                                }
                                next.insert(tip.hash, memo);
                            }
                            Err(()) => {
                                next.insert(tip.hash, memo);
                            }
                        }
                    }
                }
                Err(_) => cold.extend(pending.into_iter().map(|(tip, _)| tip)),
                }
            }
            Ok(false) => {
                if entries.iter().all(|(_, memo)| memo.result.is_none()) {
                    cold.extend(entries.into_iter().map(|(tip, _)| tip));
                    continue;
                }
                let targets = cached_squash_targets_reachable(
                    repo_path,
                    &primary_hash,
                    entries.iter().filter_map(|(_, memo)| memo.result.clone()),
                );
                for (tip, memo) in entries {
                    if memo.result.as_ref().is_some_and(|target| targets.contains(target)) {
                        let target = memo.result.clone().unwrap();
                        let mut memo = memo;
                        memo.primary = primary_hash.clone();
                        edges.push((tip.hash.clone(), target));
                        next.insert(tip.hash, memo);
                    } else {
                        cold.push(tip);
                    }
                }
            }
            Err(_) => cold.extend(entries.into_iter().map(|(tip, _)| tip)),
        }
    }
    let fills = cold_squash_tip_memos(repo_path, &primary_hash, &cold, candidate_patches.into_inner().unwrap());
    for (tip, memo) in fills {
        if let Some(target) = &memo.result {
            edges.push((tip.clone(), target.clone()));
        }
        next.insert(tip, memo);
    }
    store_local_squash_merge_memos(repo_path, next);
    edges
}

fn inferred_squash_merges(repo_path: &str, database_path: PathBuf) -> Vec<(String, String)> {
    let mut edges: HashSet<_> = local_squash_merges(repo_path).into_iter().collect();
    // Pull requests still cover squashes whose conflict resolution changed the content on the way in.
    let Ok(connection) = pull_request_database(database_path) else {
        return edges.into_iter().collect();
    };
    let repositories = github_repositories(&connection, repo_path);
    if repositories.is_empty() {
        return edges.into_iter().collect();
    }
    let Ok(primary) = squash_search_reference(repo_path) else {
        return edges.into_iter().collect();
    };
    let Some(refs) = git_output(repo_path, &["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes"]) else {
        return edges.into_iter().collect();
    };
    let ref_hashes: HashSet<_> = refs.lines().collect();
    let mut statement = match connection.prepare(
        "
        SELECT head_sha, merge_commit_sha
        FROM pull_requests
        WHERE host = ?1 AND repository = ?2 AND merged_at IS NOT NULL AND merge_commit_sha IS NOT NULL
        ",
    ) {
        Ok(statement) => statement,
        Err(_) => return edges.into_iter().collect(),
    };
    for GithubRepository { host, repository } in &repositories {
        let pull_requests = match statement.query_map(params![host, repository], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
            Ok(pull_requests) => pull_requests,
            Err(_) => continue,
        };
        for pull_request in pull_requests.flatten() {
            let (source, target) = pull_request;
            if ref_hashes.contains(source.as_str())
                && !git_succeeds(repo_path, &["merge-base", "--is-ancestor", &source, &primary])
                && git_succeeds(repo_path, &["merge-base", "--is-ancestor", &target, &primary])
            {
                edges.insert((source, target));
            }
        }
    }
    edges.into_iter().collect()
}

// git refuses to delete a branch that a worktree has checked out, so offering one would only end in a
// failure toast. A worktree whose folder is gone still holds its branch, but its record is removed
// before the branch is deleted, so it does not block cleanup.
#[derive(Default)]
struct BranchWorktrees {
    checked_out: HashSet<String>,
    missing: HashMap<String, Vec<String>>,
}

fn branch_worktrees(repo_path: &str) -> Result<BranchWorktrees, String> {
    let worktrees = git_output_allow_empty(repo_path, &["worktree", "list", "--porcelain", "-z"])?;
    let mut branches = BranchWorktrees::default();
    for worktree in parse_worktree_records(&worktrees).into_iter().filter(|worktree| !worktree.is_detached) {
        if worktree.is_prunable {
            branches.missing.entry(worktree.branch).or_default().push(worktree.path);
        } else {
            branches.checked_out.insert(worktree.branch);
        }
    }
    Ok(branches)
}

fn cleanup_protected_branches(repo_path: &str, primary: Option<&str>) -> Result<HashSet<String>, String> {
    let detected = primary_revision_with_override(repo_path, None).ok();
    let defaults = primary.into_iter().chain(detected.as_deref());
    let mut protected = replaced_default_branches(repo_path, default_branch_override(repo_path).as_deref())?;
    protected.extend(
        ["main", "master"]
            .into_iter()
            .chain(defaults.map(|reference| primary_local_branch(repo_path, reference)))
            .map(str::to_string),
    );
    Ok(protected)
}

fn merged_branch_candidates(
    repo_path: &str,
    database_path: PathBuf,
    checked_out: &HashSet<String>,
) -> Result<Vec<String>, String> {
    let connection = pull_request_database(database_path)?;
    let repositories = github_repositories(&connection, repo_path);
    if repositories.is_empty() {
        return Err("Only GitHub remotes are supported.".to_string());
    }
    let refs = git_output_bytes_allow_empty(repo_path, &["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"])?;
    let mut statement = connection
        .prepare(
            "
            SELECT head_sha
            FROM pull_requests
            WHERE host = ?1 AND repository = ?2 AND merged_at IS NOT NULL
            ",
        )
        .map_err(|error| error.to_string())?;
    let mut merged_heads = HashSet::new();
    for GithubRepository { host, repository } in &repositories {
        merged_heads.extend(
            statement
                .query_map(params![host, repository], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .flatten(),
        );
    }
    let protected = cleanup_protected_branches(repo_path, default_branch_override(repo_path).as_deref())?;

    Ok(git_ref_lines(&refs)
        .filter_map(|line| line.split_once('\0'))
        .map(|(reference, hash)| (ref_label(reference), hash))
        .filter(|(branch, hash)| !protected.contains(*branch) && !checked_out.contains(*branch) && merged_heads.contains(*hash))
        .map(|(branch, _)| branch.to_string())
        .collect())
}

fn merged_local_branch_candidates(repo_path: &str, checked_out: &HashSet<String>) -> Result<Vec<String>, String> {
    let primary = primary_revision(repo_path)?;
    let protected = cleanup_protected_branches(repo_path, Some(&primary))?;
    // Reachability is asked of git once for every branch at a time, since this runs on every repository
    // change rather than only when the cleanup dialog is opened.
    let refs = git_output_bytes_allow_empty(
        repo_path,
        &[
            "for-each-ref",
            "--merged",
            &primary,
            "--format=%(refname)",
            "refs/heads",
        ],
    )?;

    Ok(git_ref_lines(&refs)
        .map(ref_label)
        .filter(|branch| !protected.contains(*branch) && !checked_out.contains(*branch))
        .map(str::to_string)
        .collect())
}

// A squash merge leaves no ancestry and needs no pull request, so the branch it replaced is only
// recognisable by the content that landed. That is an inference rather than a record, which is why it is
// offered separately from the rules git and GitHub can prove.
fn squash_merged_branch_candidates(repo_path: &str, checked_out: &HashSet<String>) -> Result<Vec<String>, String> {
    let primary = squash_search_reference(repo_path)?;
    let protected = cleanup_protected_branches(repo_path, Some(&primary))?;
    let squashed = local_squash_merges(repo_path).into_iter().map(|(tip, _)| tip).collect::<HashSet<_>>();
    let refs = git_output_bytes_allow_empty(repo_path, &["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"])?;

    Ok(git_ref_lines(&refs)
        .filter_map(|line| line.split_once('\0'))
        .map(|(reference, hash)| (ref_label(reference), hash))
        .filter(|(branch, hash)| !protected.contains(*branch) && !checked_out.contains(*branch) && squashed.contains(*hash))
        .map(|(branch, _)| branch.to_string())
        .collect())
}

pub(crate) fn cleanup_candidates(
    repo_path: &str,
    options: &CleanupOptions,
    database_path: Option<PathBuf>,
) -> Result<Vec<CleanupCandidate>, String> {
    let BranchWorktrees { checked_out, mut missing } = branch_worktrees(repo_path)?;
    let mut candidates = HashMap::new();
    if let Some(database_path) = database_path {
        for branch in merged_branch_candidates(repo_path, database_path, &checked_out)? {
            candidates
                .entry(branch)
                .or_insert_with(Vec::new)
                .push(CleanupReason::SquashMergedPullRequest);
        }
    }
    if options.delete_merged_branches {
        for branch in merged_local_branch_candidates(repo_path, &checked_out)? {
            candidates
                .entry(branch)
                .or_insert_with(Vec::new)
                .push(CleanupReason::MergedIntoDefaultBranch);
        }
    }
    if options.delete_squash_merged_branches {
        for branch in squash_merged_branch_candidates(repo_path, &checked_out)? {
            candidates
                .entry(branch)
                .or_insert_with(Vec::new)
                .push(CleanupReason::SquashedIntoDefaultBranch);
        }
    }
    let mut candidates = candidates
        .into_iter()
        .map(|(branch, reasons)| CleanupCandidate {
            missing_worktrees: missing.remove(&branch).unwrap_or_default(),
            branch,
            reasons,
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|left, right| left.branch.cmp(&right.branch));
    Ok(candidates)
}

pub(crate) fn cleanup_database_path(options: &CleanupOptions) -> Result<Option<PathBuf>, String> {
    options
        .delete_merged_pull_request_branches
        .then(pull_request_database_path)
        .transpose()
}

fn delete_cleanup_candidates(
    repo_path: &str,
    options: &CleanupOptions,
    database_path: Option<PathBuf>,
    branches: &[String],
) -> Result<BranchCleanup, String> {
    let branches: HashSet<_> = branches.iter().collect();
    let mut candidates = cleanup_candidates(repo_path, options, database_path)?;
    candidates.retain(|candidate| branches.contains(&candidate.branch));
    let mut deleted = Vec::new();
    let mut failed = Vec::new();
    for CleanupCandidate { branch, missing_worktrees, .. } in &candidates {
        let released = missing_worktrees
            .iter()
            .all(|worktree| git_succeeds(repo_path, &["worktree", "remove", "--", worktree]));
        if released && git_succeeds(repo_path, &["branch", "-D", "--", branch]) {
            deleted.push(branch.clone());
        } else {
            failed.push(branch.clone());
        }
    }
    Ok(BranchCleanup {
        candidates: candidates.into_iter().map(|candidate| candidate.branch).collect(),
        deleted,
        failed,
    })
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn inferred_squash_merge_edges(repo_path: String) -> Vec<(String, String)> {
    let Ok(database_path) = pull_request_database_path() else {
        return Vec::new();
    };
    tauri::async_runtime::spawn_blocking(move || inferred_squash_merges(&repo_path, database_path))
        .await
        .unwrap_or_default()
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn squashed_branch_candidates(repo_path: String) -> Result<Vec<String>, String> {
    let database_path = pull_request_database_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        merged_branch_candidates(&repo_path, database_path, &branch_worktrees(&repo_path)?.checked_out)
    })
        .await
        .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn preview_cleanup_candidates(
    repo_path: String,
    options: CleanupOptions,
) -> Result<Vec<CleanupCandidate>, String> {
    let database_path = cleanup_database_path(&options)?;
    tauri::async_runtime::spawn_blocking(move || {
        cleanup_candidates(&repo_path, &options, database_path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn delete_squashed_branches(
    repo_path: String,
    options: CleanupOptions,
    branches: Vec<String>,
) -> Result<BranchCleanup, String> {
    let database_path = cleanup_database_path(&options)?;
    tauri::async_runtime::spawn_blocking(move || {
        delete_cleanup_candidates(&repo_path, &options, database_path, &branches)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs, path::Path};
    use crate::test_support::{remove_scratch_repository, scratch_repository};

    #[test]
    fn slices_shared_squash_candidates_to_each_branch_base() {
        let candidates = vec![
            SquashCandidate { hash: "newest".to_string(), tree: "tree-newest".to_string(), paths: Vec::new() },
            SquashCandidate { hash: "middle".to_string(), tree: "tree-middle".to_string(), paths: Vec::new() },
            SquashCandidate { hash: "oldest".to_string(), tree: "tree-oldest".to_string(), paths: Vec::new() },
        ];
        let hashes: HashSet<_> = ["newest", "oldest"].into_iter().collect();

        let sliced = squash_candidates_for_base(&candidates, &hashes);

        assert_eq!(sliced.iter().map(|candidate| candidate.hash.as_str()).collect::<Vec<_>>(), ["newest", "oldest"]);
    }

    #[test]
    fn batches_octopus_merge_bases() {
        let (path, run) = scratch_repository("squash-octopus-batches");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        let mut revisions = vec![git_output(&path, &["rev-parse", "HEAD"]).unwrap()];
        for index in 1..=OCTOPUS_MERGE_BASE_BATCH_SIZE {
            fs::write(Path::new(&path).join("base.txt"), format!("{index}\n")).unwrap();
            run(&["commit", "--quiet", "--all", "--message", "advance"]);
            revisions.push(git_output(&path, &["rev-parse", "HEAD"]).unwrap());
        }
        let revisions: Vec<_> = revisions.iter().map(String::as_str).collect();

        let base = octopus_merge_base(&path, &revisions).unwrap();
        remove_scratch_repository(&path);

        assert_eq!(base.as_deref(), revisions.first().copied());
    }

    #[test]
    fn excludes_squash_candidates_that_predate_a_branch_base() {
        let (path, run) = scratch_repository("squash-candidate-base");
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        write("base.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["branch", "older"]);
        run(&["checkout", "--quiet", "older"]);
        write("older.txt", "older\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "older branch work"]);
        run(&["checkout", "--quiet", "main"]);
        write("old.txt", "old\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "old squash"]);
        let old_target = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        write("later.txt", "later\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "later primary work"]);
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::remove_file(Path::new(&path).join("later.txt")).unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "revert later primary work"]);
        let feature = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        remove_scratch_repository(&path);

        assert_ne!(feature, old_target);
        assert!(!edges.contains_key(&feature));
    }

    fn clear_squash_memo(repo_path: &str) {
        local_squash_merge_memo().lock().unwrap().remove(repo_path);
        SQUASH_CANDIDATE_WALKS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .remove(repo_path);
        SQUASH_REACHABILITY_WALKS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .remove(repo_path);
    }

    fn squash_memo(repo_path: &str, tip: &str) -> Option<SquashTipMemo> {
        local_squash_merge_memo()
            .lock()
            .unwrap()
            .get(repo_path)
            .and_then(|memos| memos.get(tip))
            .cloned()
    }

    #[test]
    fn concurrent_squash_searches_share_one_candidate_walk() {
        let (path, run) = scratch_repository("squash-memo-concurrent");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "feature\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature"]);
        run(&["checkout", "--quiet", "main"]);

        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| local_squash_merges(&path));
            }
        });
        let walks = SQUASH_CANDIDATE_WALKS.get().unwrap().lock().unwrap()[&path];
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert_eq!(walks, 1);
    }

    #[test]
    fn unchanged_squash_tips_do_not_repeat_the_candidate_walk() {
        let (path, run) = scratch_repository("squash-memo-unchanged");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "feature\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature"]);
        let tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);

        local_squash_merges(&path);
        let memo = squash_memo(&path, &tip).unwrap();
        let walks = SQUASH_CANDIDATE_WALKS.get().unwrap().lock().unwrap()[&path];
        local_squash_merges(&path);
        let repeated = squash_memo(&path, &tip).unwrap();
        let repeated_walks = SQUASH_CANDIDATE_WALKS.get().unwrap().lock().unwrap()[&path];
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert_eq!(memo, repeated);
        assert_eq!(walks, repeated_walks);
    }

    #[test]
    fn primary_advance_finds_a_squash_for_a_memoized_tip() {
        let (path, run) = scratch_repository("squash-memo-primary-advance");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "feature\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature"]);
        let tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);
        assert!(local_squash_merges(&path).is_empty());
        run(&["merge", "--quiet", "--squash", "feature"]);
        run(&["commit", "--quiet", "--message", "squash feature"]);
        let target = git_output(&path, &["rev-parse", "HEAD"]).unwrap();

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        let walks = SQUASH_CANDIDATE_WALKS.get().unwrap().lock().unwrap()[&path];
        let repeated: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        let repeated_walks = SQUASH_CANDIDATE_WALKS.get().unwrap().lock().unwrap()[&path];
        let reachability_walks = SQUASH_REACHABILITY_WALKS
            .get()
            .and_then(|walks| walks.lock().unwrap().get(&path).copied())
            .unwrap_or_default();
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert_eq!(edges.get(&tip), Some(&target));
        assert_eq!(repeated.get(&tip), Some(&target));
        assert_eq!(walks, repeated_walks);
        assert_eq!(reachability_walks, 0);
    }

    #[test]
    fn primary_advance_recomputes_a_stacked_tip_from_its_new_merge_base() {
        let (path, run) = scratch_repository("squash-memo-stacked-primary-advance");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "feature-a"]);
        fs::write(Path::new(&path).join("a.txt"), "a\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature a"]);
        run(&["checkout", "--quiet", "-b", "feature-b"]);
        fs::write(Path::new(&path).join("b.txt"), "b\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature b"]);
        let tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);
        assert!(local_squash_merges(&path).is_empty());
        run(&["merge", "--quiet", "--ff-only", "feature-a"]);
        fs::write(Path::new(&path).join("unrelated.txt"), "unrelated\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "unrelated"]);
        run(&["merge", "--quiet", "--squash", "feature-b"]);
        run(&["commit", "--quiet", "--message", "squash feature b"]);
        let target = git_output(&path, &["rev-parse", "HEAD"]).unwrap();

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        let memo = squash_memo(&path, &tip).unwrap();
        let base = git_output(&path, &["merge-base", &tip, &target]).unwrap();
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert_eq!(edges.get(&tip), Some(&target));
        assert_eq!(memo.base, base);
    }

    #[test]
    fn moved_squash_tip_is_recomputed() {
        let (path, run) = scratch_repository("squash-memo-moved-tip");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "one\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "first"]);
        let old_tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);
        local_squash_merges(&path);
        run(&["checkout", "--quiet", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "two\n").unwrap();
        run(&["commit", "--quiet", "--all", "--message", "second"]);
        let new_tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);

        local_squash_merges(&path);
        let new_memo = squash_memo(&path, &new_tip);
        let old_memo = squash_memo(&path, &old_tip);
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert!(new_memo.is_some());
        assert!(old_memo.is_none());
    }

    #[test]
    fn force_moved_primary_recomputes_after_the_memoized_primary_is_pruned() {
        let (path, run) = scratch_repository("squash-memo-force-moved-primary");
        fs::write(Path::new(&path).join("base.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        let base = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "-b", "feature"]);
        fs::write(Path::new(&path).join("feature.txt"), "feature\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature"]);
        let tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);
        run(&["merge", "--quiet", "--squash", "feature"]);
        run(&["commit", "--quiet", "--message", "squash feature"]);
        let target = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        let initial: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        assert_eq!(initial.get(&tip), Some(&target));
        run(&["update-ref", "refs/heads/main", &base]);
        run(&["reflog", "expire", "--expire=now", "--all"]);
        run(&["gc", "--prune=now"]);
        assert!(!git_result(&path, &["cat-file", "-e", &target]).unwrap().status.success());

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        let memo = squash_memo(&path, &tip).unwrap();
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert!(!edges.contains_key(&tip));
        assert_eq!(memo.result, None);
        assert_eq!(memo.primary, base);
    }

    #[test]
    fn failed_squash_tip_computation_is_not_memoized() {
        let (path, run) = scratch_repository("squash-memo-failed-command");
        fs::write(Path::new(&path).join("main.txt"), "main\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "main"]);
        run(&["checkout", "--quiet", "--orphan", "feature"]);
        run(&["rm", "--quiet", "-rf", "."]);
        fs::write(Path::new(&path).join("feature.txt"), "feature\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "feature"]);
        let tip = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);

        local_squash_merges(&path);
        let memo = squash_memo(&path, &tip);
        clear_squash_memo(&path);
        remove_scratch_repository(&path);

        assert!(memo.is_none());
    }

    #[test]
    fn falls_back_to_per_base_squash_candidates_without_an_octopus_base() {
        let (path, run) = scratch_repository("squash-unrelated-roots");
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        write("base.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "squashed"]);
        write("squashed.txt", "squashed\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "squashed work"]);
        let squashed = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "main"]);
        run(&["merge", "--quiet", "--squash", "squashed"]);
        run(&["commit", "--quiet", "--message", "squash merge"]);
        let target = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "--quiet", "--orphan", "unrelated"]);
        run(&["rm", "--quiet", "-rf", "."]);
        write("unrelated.txt", "unrelated\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "unrelated root"]);
        run(&["checkout", "--quiet", "main"]);
        run(&["merge", "--quiet", "--allow-unrelated-histories", "unrelated", "--message", "join roots"]);
        run(&["checkout", "--quiet", "-b", "other", "unrelated"]);
        write("other.txt", "other\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "other work"]);
        run(&["checkout", "--quiet", "main"]);

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        remove_scratch_repository(&path);

        assert_eq!(edges.get(&squashed), Some(&target));
    }

    #[test]
    fn finds_the_commit_a_branch_was_squashed_into() {
        let path = env::temp_dir()
            .join(format!("git-nav-squash-{}", std::process::id()))
            .to_string_lossy()
            .into_owned();
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let run = |arguments: &[&str]| {
            let output = git_result(&path, arguments).unwrap();
            assert!(output.status.success(), "{arguments:?}: {}", String::from_utf8_lossy(&output.stderr));
        };
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        let sha = |reference: &str| git_output(&path, &["rev-parse", reference]).unwrap();
        run(&["init", "--quiet", "--initial-branch=main"]);
        run(&["config", "user.email", "tests@example.com"]);
        run(&["config", "user.name", "Tests"]);
        run(&["config", "commit.gpgsign", "false"]);
        write("shared.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);

        // Squashed straight onto the branch point, so the trees match.
        run(&["checkout", "--quiet", "-b", "onto-tip"]);
        write("onto-tip.txt", "one\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "first"]);
        write("onto-tip.txt", "one\ntwo\n");
        run(&["commit", "--quiet", "--all", "--message", "second"]);
        let onto_tip = sha("HEAD");
        run(&["checkout", "--quiet", "main"]);
        run(&["merge", "--quiet", "--squash", "onto-tip"]);
        run(&["commit", "--quiet", "--message", "Merge branch 'onto-tip'"]);
        let onto_tip_target = sha("HEAD");

        // Squashed after main moved on, so only the net change still matches.
        run(&["checkout", "--quiet", "-b", "after-drift", &onto_tip_target]);
        write("after-drift.txt", "alpha\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "drifting work"]);
        let after_drift = sha("HEAD");
        run(&["checkout", "--quiet", "main"]);
        write("unrelated.txt", "meanwhile\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "unrelated work on main"]);
        run(&["merge", "--quiet", "--squash", "after-drift"]);
        run(&["commit", "--quiet", "--message", "Merge branch 'after-drift'"]);
        let after_drift_target = sha("HEAD");

        // Genuinely unmerged, and must not be paired with anything.
        run(&["checkout", "--quiet", "-b", "still-open", "main"]);
        write("still-open.txt", "wip\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "work in progress"]);
        let still_open = sha("HEAD");
        run(&["checkout", "--quiet", "main"]);

        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(edges.get(&onto_tip), Some(&onto_tip_target), "tree match failed");
        assert_eq!(edges.get(&after_drift), Some(&after_drift_target), "patch id fallback failed");
        assert!(!edges.contains_key(&still_open));
    }

    #[test]
    fn offers_a_squash_merged_branch_for_cleanup_without_a_pull_request() {
        let path = env::temp_dir()
            .join(format!("git-nav-squash-cleanup-{}", std::process::id()))
            .to_string_lossy()
            .to_string();
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let run = |arguments: &[&str]| {
            let output = git_result(&path, arguments).unwrap();
            assert!(output.status.success(), "{arguments:?}: {}", String::from_utf8_lossy(&output.stderr));
        };
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        run(&["init", "--quiet", "--initial-branch=main"]);
        run(&["config", "user.email", "tests@example.com"]);
        run(&["config", "user.name", "Tests"]);
        run(&["config", "commit.gpgsign", "false"]);
        write("shared.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);

        for branch in ["squashed", "parked", "production"] {
            run(&["checkout", "--quiet", "-b", branch, "main"]);
            write(&format!("{branch}.txt"), "one\n");
            run(&["add", "."]);
            run(&["commit", "--quiet", "--message", branch]);
            run(&["checkout", "--quiet", "main"]);
            run(&["merge", "--quiet", "--squash", branch]);
            run(&["commit", "--quiet", "--message", &format!("Merge branch '{branch}'")]);
        }

        run(&["checkout", "--quiet", "-b", "open", "main"]);
        write("open.txt", "wip\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "work in progress"]);
        run(&["checkout", "--quiet", "main"]);
        let worktree = env::temp_dir().join(format!("git-nav-squash-cleanup-parked-{}", std::process::id()));
        let _ = fs::remove_dir_all(&worktree);
        run(&["worktree", "add", "--quiet", &worktree.to_string_lossy(), "parked"]);

        run(&["update-ref", "refs/remotes/origin/production", "production"]);
        run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/production"]);
        run(&["remote", "add", "origin", "."]);
        run(&["branch", "--track", "deploy", "origin/production"]);
        run(&["update-ref", "refs/remotes/origin/staging", "main"]);
        crate::git::set_repository_default_branch(path.clone(), Some("refs/remotes/origin/staging".to_string())).unwrap();
        let options = CleanupOptions { delete_merged_pull_request_branches: false, delete_merged_branches: true, delete_squash_merged_branches: true };
        let candidates = cleanup_candidates(&path, &options, None).unwrap();
        let _ = fs::remove_dir_all(&worktree);
        fs::remove_dir_all(&path).unwrap();

        let reasons: HashMap<_, _> = candidates.into_iter().map(|candidate| (candidate.branch, candidate.reasons)).collect();
        // A squash leaves no ancestry, so the merged rule cannot be the one claiming it.
        assert_eq!(reasons.get("squashed"), Some(&vec![CleanupReason::SquashedIntoDefaultBranch]));
        assert!(!reasons.contains_key("open"));
        assert!(!reasons.contains_key("parked"), "a branch held by a worktree cannot be deleted");
        assert!(!reasons.contains_key("main"));
        assert!(!reasons.contains_key("production"));
        assert!(!reasons.contains_key("deploy"), "a branch tracking the detected default keeps its place");
    }

    #[test]
    fn protects_checked_out_and_configured_default_branches_from_merged_pr_cleanup() {
        let (path, run) = scratch_repository("pr-cleanup-worktree");
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        let sha = |reference: &str| git_output(&path, &["rev-parse", reference]).unwrap();
        run(&["remote", "add", "origin", "https://github.com/example/repo.git"]);
        write("shared.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        for branch in ["merged", "parked"] {
            run(&["checkout", "--quiet", "-b", branch, "main"]);
            write(&format!("{branch}.txt"), "one\n");
            run(&["add", "."]);
            run(&["commit", "--quiet", "--message", branch]);
        }
        run(&["checkout", "--quiet", "main"]);
        let worktree = env::temp_dir().join(format!("git-nav-pr-cleanup-parked-{}", std::process::id()));
        let _ = fs::remove_dir_all(&worktree);
        run(&["worktree", "add", "--quiet", &worktree.to_string_lossy(), "parked"]);

        let database_path = Path::new(&path).join("pull-requests.sqlite");
        let connection = pull_request_database(database_path.clone()).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        connection
            .execute(
                "INSERT INTO pull_request_syncs (host, repository, synchronized_at) VALUES ('github.com', 'example/repo', ?1)",
                params![now],
            )
            .unwrap();
        for (number, branch) in [(1, "merged"), (2, "parked")] {
            connection
                .execute(
                    "INSERT INTO pull_requests (host, repository, number, head_sha, merged_at, updated_at) VALUES ('github.com', 'example/repo', ?1, ?2, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z')",
                    params![number, sha(branch)],
                )
                .unwrap();
        }
        drop(connection);

        let target = "refs/remotes/team/upstream/staging";
        run(&["remote", "add", "team/upstream", "https://github.com/example/repo.git"]);
        run(&["branch", "staging", "merged"]);
        run(&["branch", "production", "merged"]);
        run(&["update-ref", "refs/remotes/origin/production", "production"]);
        run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/production"]);
        run(&["branch", "--track", "deploy", "origin/production"]);
        run(&["update-ref", target, "refs/heads/staging"]);
        crate::git::set_repository_default_branch(path.clone(), Some(target.to_string())).unwrap();
        let checked_out = branch_worktrees(&path).unwrap().checked_out;
        let candidates = || merged_branch_candidates(&path, database_path.clone(), &checked_out).unwrap();
        assert_eq!(candidates(), ["merged"]);
        assert_eq!(merged_local_branch_candidates(&path, &checked_out).unwrap(), ["merged"]);
        run(&["update-ref", "-d", target]);
        assert_eq!(candidates(), ["merged"]);
        let _ = fs::remove_dir_all(&worktree);
        remove_scratch_repository(&path);
    }

    #[test]
    fn releases_a_merged_branch_whose_worktree_folder_is_gone() {
        let (path, run) = scratch_repository("cleanup-missing-worktree");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let worktree = |branch: &str| env::temp_dir().join(format!("git-nav-cleanup-missing-{branch}-{}", std::process::id()));
        for branch in ["missing", "locked"] {
            run(&["branch", branch]);
            let _ = fs::remove_dir_all(worktree(branch));
            run(&["worktree", "add", "--quiet", &worktree(branch).to_string_lossy(), branch]);
        }
        run(&["worktree", "lock", &worktree("locked").to_string_lossy()]);
        for branch in ["missing", "locked"] {
            fs::remove_dir_all(worktree(branch)).unwrap();
        }
        run(&["branch", "unconfirmed"]);

        let options = CleanupOptions { delete_merged_pull_request_branches: false, delete_merged_branches: true, delete_squash_merged_branches: false };
        let candidates = cleanup_candidates(&path, &options, None).unwrap();
        let cleanup = delete_cleanup_candidates(&path, &options, None, &["missing".to_string()]).unwrap();
        let branches = git_output(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).unwrap();
        let worktrees = git_output(&path, &["worktree", "list", "--porcelain"]).unwrap();
        remove_scratch_repository(&path);

        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].branch, "missing");
        assert_eq!(candidates[0].missing_worktrees.len(), 1);
        assert!(candidates[0].missing_worktrees[0].ends_with(&format!("git-nav-cleanup-missing-missing-{}", std::process::id())));
        assert_eq!(cleanup.deleted, ["missing"]);
        assert!(cleanup.failed.is_empty());
        assert_eq!(branches.lines().collect::<Vec<_>>(), ["locked", "main", "unconfirmed"]);
        assert!(!worktrees.contains("refs/heads/missing"));
        assert!(worktrees.contains("refs/heads/locked"), "a locked worktree is kept even when its folder is gone");
    }

    #[test]
    fn finds_merged_branches_using_the_remote_primary_ref() {
        use crate::test_support::{remove_scratch_repository, scratch_repository};

        let (path, run) = scratch_repository("cleanup-remote-primary");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "origin/release/stable"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "ahead"]);
        run(&["branch", "merged"]);
        run(&["update-ref", "refs/tags/merged", "HEAD"]);
        run(&["branch", "release/stable"]);
        run(&["update-ref", "refs/remotes/origin/release/stable", "HEAD"]);
        run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release/stable"]);

        let checked_out = HashSet::from(["origin/release/stable".to_string()]);
        let candidates = merged_local_branch_candidates(&path, &checked_out).unwrap();
        remove_scratch_repository(&path);

        assert_eq!(candidates, ["merged"]);
    }

    #[test]
    fn detects_a_squash_merge_that_has_not_been_pushed_yet() {
        let path = env::temp_dir()
            .join(format!("git-nav-unpushed-squash-{}", std::process::id()))
            .to_string_lossy()
            .to_string();
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let run = |arguments: &[&str]| {
            let output = git_result(&path, arguments).unwrap();
            assert!(output.status.success(), "{arguments:?}: {}", String::from_utf8_lossy(&output.stderr));
        };
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        let sha = |reference: &str| git_output(&path, &["rev-parse", reference]).unwrap();
        run(&["init", "--quiet", "--initial-branch=main"]);
        run(&["config", "user.email", "tests@example.com"]);
        run(&["config", "user.name", "Tests"]);
        run(&["config", "commit.gpgsign", "false"]);
        write("shared.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);

        // The remote is left at the branch point, so the squash exists only on the local primary branch.
        run(&["remote", "add", "origin", "."]);
        run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        run(&["branch", "--set-upstream-to=origin/main", "main"]);

        run(&["checkout", "--quiet", "-b", "unpushed"]);
        write("unpushed.txt", "one\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "work"]);
        let tip = sha("HEAD");
        run(&["checkout", "--quiet", "main"]);
        run(&["merge", "--quiet", "--squash", "unpushed"]);
        run(&["commit", "--quiet", "--message", "Merge branch 'unpushed'"]);
        let target = sha("HEAD");

        let primary = primary_revision(&path).unwrap();
        let reference = squash_search_reference(&path).unwrap();
        let edges: HashMap<_, _> = local_squash_merges(&path).into_iter().collect();
        run(&["remote", "add", "upstream", "."]);
        let alternate = "refs/remotes/upstream/main";
        run(&["update-ref", alternate, "refs/remotes/origin/main"]);
        crate::git::set_repository_default_branch(path.clone(), Some(alternate.to_string())).unwrap();
        let alternate_reference = squash_search_reference(&path).unwrap();
        let alternate_candidates = squash_merged_branch_candidates(&path, &HashSet::new()).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(primary, "refs/remotes/origin/main");
        assert_eq!(reference, "refs/heads/main");
        assert_eq!(edges.get(&tip), Some(&target));
        assert_eq!(alternate_reference, alternate);
        assert!(!alternate_candidates.iter().any(|branch| branch == "unpushed"));
    }
}
