use serde::Deserialize;
use std::fs;
use crate::git::{
    CompletedOperation, FailedOperation, OperationResult, RefSnapshot, RefUpdate, completed_operation, conflicted_files,
    default_branch_override, failed_operation, git_error_message, git_output, git_output_allow_empty, git_result,
    git_result_with_stdin, is_ancestor, ref_label, ref_shas, resolve_commit, undone_operation,
    set_repository_default_branch, worktree_path,
};
use crate::worktrees::{
    idle_worktree, pending_operation, pending_operation_label, worktree_for_branch,
    worktree_is_dirty,
};

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) fn delete_branch(
    repo_path: String,
    branch: String,
    remote_tracking: bool,
) -> Result<OperationResult, String> {
    let scope = if remote_tracking { "--remotes" } else { "--force" };
    run_worktree_operation(
        &repo_path,
        &repo_path,
        format!("Deleted {branch}."),
        &["branch", "--delete", scope, "--", &branch],
        None,
    )
}

fn with_temporary_worktree(
    repo_path: &str,
    option: &str,
    reference: &str,
    run: impl FnOnce(&str) -> Result<OperationResult, String>,
) -> Result<OperationResult, String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let checkout = directory.path().join("checkout");
    let worktree = checkout.to_str().ok_or("The temporary worktree path is not valid UTF-8.")?;
    let result = git_output_allow_empty(repo_path, &["worktree", "add", "--no-checkout", option, worktree, reference])
        .and_then(|_| git_output_allow_empty(worktree, &["reset", "--hard", "--quiet"]))
        .and_then(|_| {
            let result = run(worktree);
            let _ = git_result(worktree, &["rebase", "--abort"]);
            result
        });
    let _ = git_result(repo_path, &["worktree", "remove", "--force", "--", worktree]);
    drop(directory);
    let _ = git_result(repo_path, &["worktree", "prune"]);
    result
}

// A branch checked out somewhere is worked on in its own worktree, which has to be clean for the result to be
// trusted. One checked out nowhere gets a throwaway worktree, so none of the user's checkouts move.
fn on_branch(
    repo_path: &str,
    branch: &str,
    run: impl FnOnce(&str) -> Result<OperationResult, String>,
) -> Result<OperationResult, String> {
    if let Some(worktree) = worktree_for_branch(repo_path, branch)? {
        if let Some(operation) = pending_operation(&worktree) {
            return Err(format!("{worktree} is already {}.", pending_operation_label(&operation)));
        }
        if worktree_is_dirty(&worktree)? {
            return Err(format!("{worktree} has uncommitted changes."));
        }
        return run(&worktree);
    }
    resolve_commit(repo_path, &format!("refs/heads/{branch}"))?;
    with_temporary_worktree(repo_path, "--quiet", branch, run)
}

pub(crate) fn rebase_branch_onto(repo_path: &str, onto: &str, upstream: &str, branch: &str) -> Result<OperationResult, String> {
    let reference = format!("refs/heads/{branch}");
    resolve_commit(repo_path, &reference)?;
    resolve_commit(repo_path, onto)?;
    resolve_commit(repo_path, upstream)?;
    let summary = format!("Rebased {branch} onto {}.", ref_label(onto));
    let before = ref_shas(repo_path)?;

    if let Some(worktree) = worktree_for_branch(repo_path, branch)? {
        if pending_operation(&worktree).is_some() {
            return Err(format!("{worktree} already has a Git operation in progress."));
        }
        if worktree_is_dirty(&worktree)? {
            return Err(format!("{worktree} has uncommitted changes."));
        }
        let output = git_result(&worktree, &["rebase", "--onto", onto, upstream, branch])?;
        if output.status.success() {
            return completed_operation(repo_path, summary, &before);
        }
        let failure = undone_operation(&output, conflicted_files(&worktree));
        let _ = git_result(&worktree, &["rebase", "--abort"]);
        return Ok(failure);
    }

    // Rebasing an unchecked-out branch from the user's own worktree would move that worktree onto it.
    with_temporary_worktree(repo_path, "--detach", &reference, |worktree| {
        let output = git_result(worktree, &["rebase", "--onto", onto, upstream, branch])?;
        if output.status.success() {
            completed_operation(repo_path, summary, &before)
        } else {
            Ok(undone_operation(&output, conflicted_files(worktree)))
        }
    })
}

fn restore_refs(repo_path: &str, updates: &[RefUpdate]) -> Result<(), String> {
    if let Some((branch, name, sha)) = reversed_branch_rename(updates) {
        let before = ref_shas(repo_path)?;
        if before.get(format!("refs/heads/{branch}").as_bytes()).map(String::as_str) != Some(sha) {
            return Err(format!("{branch} no longer points to {sha}."));
        }
        move_branch(repo_path, branch, name, &before)?;
    } else {
        restore_ref_updates(repo_path, updates)?;
    }
    if let Some(reference) = renamed_back_default_branch(repo_path, updates) {
        set_repository_default_branch(repo_path.to_string(), Some(reference))
            .map_err(|error| format!("Restored the branches, but could not update the default branch: {error}"))?;
    }
    Ok(())
}

fn reversed_branch_rename(updates: &[RefUpdate]) -> Option<(&str, &str, &str)> {
    let [first, second] = updates else {
        return None;
    };
    let (created, removed) = if first.before.is_empty() { (first, second) } else { (second, first) };
    if !created.before.is_empty() || created.after.is_empty() || !removed.after.is_empty() || removed.before != created.after {
        return None;
    }
    Some((
        created.reference.strip_prefix("refs/heads/")?,
        removed.reference.strip_prefix("refs/heads/")?,
        &created.after,
    ))
}

fn restore_ref_updates(repo_path: &str, updates: &[RefUpdate]) -> Result<(), String> {
    let mut worktrees = Vec::new();
    for update in updates {
        let Some(branch) = update.reference.strip_prefix("refs/heads/") else {
            continue;
        };
        let Some(worktree) = worktree_for_branch(repo_path, branch)? else {
            continue;
        };
        if pending_operation(&worktree).is_some() {
            return Err(format!("{worktree} has a Git operation in progress."));
        }
        if worktree_is_dirty(&worktree)? {
            return Err(format!("{worktree} has uncommitted changes."));
        }
        if update.before.is_empty() {
            return Err(format!("{branch} is checked out at {worktree}."));
        }
        worktrees.push(worktree);
    }
    let mut ordered = updates.iter().collect::<Vec<_>>();
    // A case-insensitive filesystem would delete the ref we just restored.
    ordered.sort_by_cached_key(|update| {
        if !update.before.is_empty() {
            return true;
        }
        let reference = update.reference.to_lowercase();
        !updates.iter().any(|other| !other.before.is_empty() && other.reference.to_lowercase() == reference)
    });
    for update in ordered {
        let arguments = match (update.before.as_str(), update.after.as_str()) {
            ("", after) => vec!["update-ref", "-d", &update.reference, after],
            (before, "") => vec!["update-ref", &update.reference, before],
            (before, after) => vec!["update-ref", &update.reference, before, after],
        };
        git_output_allow_empty(repo_path, &arguments)?;
    }
    for worktree in worktrees {
        git_output_allow_empty(&worktree, &["reset", "--hard"])?;
    }
    Ok(())
}

fn renamed_back_default_branch(repo_path: &str, updates: &[RefUpdate]) -> Option<String> {
    let current = default_branch_override(repo_path)?;
    let removed = updates.iter().find(|update| update.before.is_empty() && update.reference == current)?;
    let recreated = updates.iter().filter(|update| update.after.is_empty()).collect::<Vec<_>>();
    let [recreated] = recreated.as_slice() else {
        return None;
    };
    (recreated.before == removed.after).then(|| recreated.reference.clone())
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn rebase_onto(
    repo_path: String,
    onto: String,
    upstream: String,
    branch: String,
) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || rebase_branch_onto(&repo_path, &onto, &upstream, &branch))
        .await
        .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn undo_ref_updates(repo_path: String, updates: Vec<RefUpdate>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || restore_refs(&repo_path, &updates))
        .await
        .map_err(|error| error.to_string())?
}

fn ensure_ref_name(repo_path: &str, prefix: &str, name: &str) -> Result<(), String> {
    let reference = format!("{prefix}{name}");
    let output = git_result(repo_path, &["check-ref-format", &reference])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("{name} is not a name Git can use."))
    }
}

pub(crate) fn run_worktree_operation(
    repo_path: &str,
    worktree: &str,
    summary: String,
    arguments: &[&str],
    abort: Option<&[&str]>,
) -> Result<OperationResult, String> {
    let before = ref_shas(repo_path)?;
    let existing_conflicts = conflicted_files(worktree);
    let output = git_result(worktree, arguments)?;
    if output.status.success() {
        return completed_operation(repo_path, summary, &before);
    }
    let files = conflicted_files(worktree)
        .into_iter()
        .filter(|file| !existing_conflicts.contains(file))
        .collect();
    let Some(abort) = abort else {
        return Ok(failed_operation(&output, files));
    };
    let failure = undone_operation(&output, files);
    let _ = git_result(worktree, abort);
    Ok(failure)
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckoutOptions {
    create: Option<String>,
    track: bool,
    detach: bool,
    stash: bool,
}

const CHECKOUT_STASH_MESSAGE: &str = "git-nav: set aside before checkout";

fn checkout_reference(repo_path: &str, reference: &str, options: &CheckoutOptions) -> Result<OperationResult, String> {
    let worktree = idle_worktree(repo_path)?;
    if let Some(name) = &options.create {
        ensure_ref_name(repo_path, "refs/heads/", name)?;
    }
    let mut arguments = vec!["switch".to_string()];
    if options.detach {
        arguments.push("--detach".to_string());
    } else if let Some(name) = &options.create {
        arguments.push("-c".to_string());
        arguments.push(name.clone());
        if options.track {
            arguments.push("--track".to_string());
        }
    } else if options.track {
        arguments.push("--track".to_string());
    }
    arguments.push(reference.to_string());
    let arguments: Vec<_> = arguments.iter().map(String::as_str).collect();
    let before = ref_shas(repo_path)?;

    if options.stash {
        let stashed = git_result(&worktree, &["stash", "push", "--include-untracked", "--message", CHECKOUT_STASH_MESSAGE])?;
        if !stashed.status.success() {
            return Ok(failed_operation(&stashed, Vec::new()));
        }
    }

    let output = git_result(&worktree, &arguments)?;
    let label = if options.create.is_some() || options.detach { ref_label(reference) } else { reference };
    if !output.status.success() {
        if options.stash {
            let _ = git_result(&worktree, &["stash", "pop"]);
        }
        return Ok(OperationResult::Failed(FailedOperation {
            message: git_error_message(&output).replace(reference, label),
            files: Vec::new(),
        }));
    }

    let landed = options.create.as_deref().unwrap_or(label);
    let mut summary = format!("Checked out {landed}.");
    if options.stash && !git_result(&worktree, &["stash", "pop"])?.status.success() {
        summary = format!("{summary} The set aside changes conflicted, so they are still in the stash and the files carry conflict markers.");
    }
    completed_operation(repo_path, summary, &before)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn checkout_ref(repo_path: String, reference: String, options: CheckoutOptions) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || checkout_reference(&repo_path, &reference, &options))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushOptions {
    remote: String,
    force: bool,
    set_upstream: bool,
    delete: bool,
}

fn push_reference(repo_path: &str, reference: &str, options: &PushOptions) -> Result<OperationResult, String> {
    let worktree = worktree_path(repo_path)?;
    let mut arguments = vec!["push".to_string()];
    if options.force {
        arguments.push("--force-with-lease".to_string());
        arguments.push("--force-if-includes".to_string());
    }
    if options.set_upstream {
        arguments.push("--set-upstream".to_string());
    }
    if options.delete {
        arguments.push("--delete".to_string());
    }
    arguments.push(options.remote.clone());
    arguments.push(reference.to_string());
    let arguments: Vec<_> = arguments.iter().map(String::as_str).collect();
    let output = git_result(&worktree, &arguments)?;
    if !output.status.success() {
        return Ok(failed_operation(&output, Vec::new()));
    }
    let summary = if options.delete {
        format!("Deleted {} from {}.", ref_label(reference), options.remote)
    } else {
        let name = reference.strip_prefix("refs/heads/").unwrap_or(reference);
        format!("Pushed {name} to {}.", options.remote)
    };
    // Rewinding the local remote-tracking ref would hide the push rather than reverse it, so this reports no undo.
    Ok(OperationResult::Completed(CompletedOperation { summary, updates: Vec::new() }))
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn push_ref(repo_path: String, reference: String, options: PushOptions) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || push_reference(&repo_path, &reference, &options))
        .await
        .map_err(|error| error.to_string())?
}

fn fast_forward_branch(repo_path: &str, branch: &str) -> Result<OperationResult, String> {
    let local_ref = format!("refs/heads/{branch}");
    let output = git_output_allow_empty(
        repo_path,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream:short)",
            &local_ref,
        ],
    )?;
    let prefix = format!("{local_ref}\0");
    let mut fields = output
        .lines()
        .find_map(|line| line.strip_prefix(&prefix))
        .unwrap_or_default()
        .split('\0');
    let (Some(upstream), Some(remote), Some(remote_ref), Some(upstream_short)) = (
        fields.next().filter(|upstream| !upstream.is_empty()),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return Err(format!("{branch} has no upstream branch."));
    };
    let before = ref_shas(repo_path)?;
    let fetched = git_result(repo_path, &["fetch", "--", remote, remote_ref])?;
    if !fetched.status.success() {
        return Ok(failed_operation(&fetched, Vec::new()));
    }

    let summary = format!("Fast-forwarded {branch} to {upstream_short}.");
    if let Some(worktree) = worktree_for_branch(repo_path, branch)? {
        if pending_operation(&worktree).is_some() {
            return Err(format!("{worktree} has a Git operation in progress."));
        }
        let output = git_result(&worktree, &["merge", "--ff-only", upstream])?;
        if !output.status.success() {
            return Ok(failed_operation(&output, Vec::new()));
        }
        return completed_operation(repo_path, summary, &before);
    }

    let refspec = format!("{remote_ref}:{local_ref}");
    let output = git_result(repo_path, &["fetch", "--", remote, &refspec])?;
    if !output.status.success() {
        return Ok(failed_operation(&output, Vec::new()));
    }
    completed_operation(repo_path, summary, &before)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn pull_branch(repo_path: String, branch: String) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || fast_forward_branch(&repo_path, &branch))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct MergeOptions {
    mode: String,
    message: Option<String>,
}

// Git ignores -m under --squash and writes no MERGE_HEAD, so the commit that lands the squash and the
// recovery that undoes a conflicted one both have to be spelled out here.
fn squash_into_branch(repo_path: &str, worktree: &str, source: &str, into: &str, message: Option<&str>) -> Result<OperationResult, String> {
    let message = message
        .map(str::trim)
        .filter(|message| !message.is_empty())
        .ok_or_else(|| "A squash merge needs a commit message.".to_string())?;
    let before = ref_shas(repo_path)?;
    let merged = git_result(worktree, &["merge", "--squash", source])?;
    if !merged.status.success() {
        let failure = undone_operation(&merged, conflicted_files(worktree));
        let _ = git_result(worktree, &["reset", "--merge"]);
        return Ok(failure);
    }
    if !worktree_is_dirty(worktree)? {
        let _ = git_result(worktree, &["reset", "--merge"]);
        return completed_operation(repo_path, format!("{into} already has every change in {}.", ref_label(source)), &before);
    }
    let committed = git_result(worktree, &["commit", "--message", message])?;
    if !committed.status.success() {
        let failure = undone_operation(&committed, Vec::new());
        let _ = git_result(worktree, &["reset", "--merge"]);
        return Ok(failure);
    }
    completed_operation(repo_path, format!("Squashed {} into a single commit on {into}.", ref_label(source)), &before)
}

fn merge_into_branch(repo_path: &str, source: &str, into: &str, options: &MergeOptions) -> Result<OperationResult, String> {
    let source_sha = resolve_commit(repo_path, source)?;
    on_branch(repo_path, into, |worktree| merge_in_worktree(repo_path, worktree, source, &source_sha, into, options))
}

fn merge_in_worktree(
    repo_path: &str,
    worktree: &str,
    source: &str,
    source_sha: &str,
    into: &str,
    options: &MergeOptions,
) -> Result<OperationResult, String> {
    let source_sha = source_sha.to_string();
    if options.mode == "squash" {
        return squash_into_branch(repo_path, worktree, source, into, options.message.as_deref());
    }

    let mut arguments = vec!["merge", "--no-edit"];
    match options.mode.as_str() {
        "noFastForward" => arguments.push("--no-ff"),
        "fastForwardOnly" => arguments.push("--ff-only"),
        _ => {}
    }
    let label = ref_label(source);
    let summary = format!("Merged {label} into {into}.");
    let abort = Some(["merge", "--abort"].as_slice());
    let kind = [
        ("refs/heads/", "branch"),
        ("refs/remotes/", "remote-tracking branch"),
        ("refs/tags/", "tag"),
    ].into_iter().find_map(|(prefix, kind)| source.starts_with(prefix).then_some(kind));
    let revision = if kind.is_some()
        && !matches!(label, "-" | "FETCH_HEAD")
        && git_output(worktree, &[
            "-c", "core.warnAmbiguousRefs=true", "rev-parse", "--symbolic-full-name",
            "--verify", "--end-of-options", label,
        ]).as_deref() == Some(source)
    {
        label
    } else {
        source
    };
    if let Some(message) = options.message.as_deref().filter(|message| !message.trim().is_empty()) {
        arguments.extend(["--message", message]);
    } else if let Some(kind) = kind.filter(|_| {
        revision == source && options.mode != "fastForwardOnly"
            && resolve_commit(worktree, "HEAD").is_ok_and(|head| !is_ancestor(worktree, &source_sha, &head))
    }) {
        let object = if kind == "tag" {
            git_output_allow_empty(worktree, &["rev-parse", "--verify", "--end-of-options", source])?.trim().to_string()
        } else {
            source_sha
        };
        let input = format!("{object}\t\t{kind} '{label}' of .\n");
        let mut format_args = vec!["fmt-merge-msg"];
        if kind == "branch" {
            format_args.push("--no-log");
        } else {
            arguments.push("--no-log");
        }
        let output = git_result_with_stdin(worktree, &format_args, input.as_bytes())?;
        if !output.status.success() {
            return Err(git_error_message(&output));
        }
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let path = directory.path().join("message");
        fs::write(&path, output.stdout).map_err(|error| error.to_string())?;
        let path = path.to_str().ok_or("The merge message path is not valid UTF-8.")?;
        arguments.extend(["--file", path, "--", revision]);
        return run_worktree_operation(repo_path, worktree, summary, &arguments, abort);
    }
    arguments.extend(["--", revision]);
    run_worktree_operation(repo_path, worktree, summary, &arguments, abort)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn merge_ref(repo_path: String, source: String, into: String, options: MergeOptions) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || merge_into_branch(&repo_path, &source, &into, &options))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchOptions {
    checkout: bool,
    track: bool,
}

fn create_branch_at(repo_path: &str, name: &str, start_point: &str, options: &BranchOptions) -> Result<OperationResult, String> {
    ensure_ref_name(repo_path, "refs/heads/", name)?;
    resolve_commit(repo_path, start_point)?;
    if options.checkout {
        return checkout_reference(
            repo_path,
            start_point,
            &CheckoutOptions { create: Some(name.to_string()), track: options.track, detach: false, stash: false },
        );
    }
    let mut arguments = vec!["branch"];
    if options.track {
        arguments.push("--track");
    }
    arguments.push(name);
    arguments.push(start_point);
    run_worktree_operation(repo_path, repo_path, format!("Created {name} at {}.", ref_label(start_point)), &arguments, None)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn create_branch(repo_path: String, name: String, start_point: String, options: BranchOptions) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || create_branch_at(&repo_path, &name, &start_point, &options))
        .await
        .map_err(|error| error.to_string())?
}

fn differs_only_in_case(branch: &str, name: &str) -> bool {
    branch != name && branch.to_lowercase() == name.to_lowercase()
}

fn is_case_only_rename(branch: &str, name: &str) -> bool {
    differs_only_in_case(branch, name)
        && branch.rsplit_once('/').map(|(folder, _)| folder) == name.rsplit_once('/').map(|(folder, _)| folder)
}

fn move_branch(repo_path: &str, branch: &str, name: &str, before: &RefSnapshot) -> Result<(), String> {
    let tip = before.get(format!("refs/heads/{branch}").as_bytes());
    if !differs_only_in_case(branch, name) {
        let tip = tip.filter(|_| !before.contains_key(format!("refs/heads/{name}").as_bytes()));
        return move_branch_ref(repo_path, branch, name, tip);
    }

    let folded_name = name.to_lowercase();
    let colliding = before
        .keys()
        .filter_map(|reference| std::str::from_utf8(reference).ok()?.strip_prefix("refs/heads/"))
        .filter(|other| *other != branch && other.to_lowercase() == folded_name)
        .min();
    // A loose ref resolves under any spelling, so moving the branch away could delete a case-colliding one.
    if let Some(other) = colliding {
        return Err(format!("A branch named {other} already exists."));
    }
    // A case-insensitive filesystem finds the old spelling's loose ref under the new name, so Git refuses a direct move.
    let temporary = format!("{branch}-renaming");
    let temporary_tip = tip.filter(|_| !before.contains_key(format!("refs/heads/{temporary}").as_bytes()));
    move_branch_ref(repo_path, branch, &temporary, temporary_tip)?;
    if let Err(error) = move_branch_ref(repo_path, &temporary, name, tip) {
        git_output_allow_empty(repo_path, &["branch", "--move", "--", &temporary, branch])
            .map_err(|rollback| format!("{error}\nCould not move {temporary} back to {branch}: {rollback}"))?;
        return Err(error);
    }
    Ok(())
}

fn move_branch_ref(repo_path: &str, branch: &str, name: &str, tip: Option<&String>) -> Result<(), String> {
    let Err(error) = git_output_allow_empty(repo_path, &["branch", "--move", "--", branch, name]) else {
        return Ok(());
    };
    // Git can move the ref before failing to update HEAD or config.
    if let Some(tip) = tip {
        let after = ref_shas(repo_path).map_err(|inspect| format!("{error}\nCould not check the branch refs: {inspect}"))?;
        if !after.contains_key(format!("refs/heads/{branch}").as_bytes())
            && after.get(format!("refs/heads/{name}").as_bytes()) == Some(tip)
        {
            git_output_allow_empty(repo_path, &["branch", "--move", "--", name, branch])
                .map_err(|rollback| format!("{error}\nGit reported an error moving {name} back to {branch}: {rollback}"))?;
        }
    }
    Err(error)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn rename_branch(repo_path: String, branch: String, name: String) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_ref_name(&repo_path, "refs/heads/", &name)?;
        let summary = format!("Renamed {branch} to {name}.");
        let result = if is_case_only_rename(&branch, &name) {
            let before = ref_shas(&repo_path)?;
            match move_branch(&repo_path, &branch, &name, &before) {
                Ok(()) => completed_operation(&repo_path, summary, &before)?,
                Err(message) => OperationResult::Failed(FailedOperation { files: Vec::new(), message }),
            }
        } else {
            run_worktree_operation(&repo_path, &repo_path, summary, &["branch", "--move", &branch, &name], None)?
        };
        if matches!(result, OperationResult::Completed(_))
            && default_branch_override(&repo_path).as_deref() == Some(&format!("refs/heads/{branch}"))
        {
            set_repository_default_branch(repo_path, Some(format!("refs/heads/{name}")))
                .map_err(|error| format!("Renamed {branch} to {name}, but could not update the default branch: {error}"))?;
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn create_tag(repo_path: String, name: String, target: String, message: Option<String>) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_ref_name(&repo_path, "refs/tags/", &name)?;
        resolve_commit(&repo_path, &target)?;
        let annotation = message.filter(|message| !message.trim().is_empty());
        let mut arguments = vec!["tag"];
        if let Some(message) = &annotation {
            arguments.push("--annotate");
            arguments.push("--message");
            arguments.push(message);
        }
        arguments.push(&name);
        arguments.push(&target);
        run_worktree_operation(&repo_path, &repo_path, format!("Tagged {} as {name}.", ref_label(&target)), &arguments, None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn delete_tag(repo_path: String, name: String) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_worktree_operation(&repo_path, &repo_path, format!("Deleted tag {name}."), &["tag", "--delete", &name], None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn cherry_pick_range(repo_path: String, base: String, tip: String, into: String) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let range = format!("{base}..{tip}");
        let summary = format!("Cherry-picked {range} onto {into}.");
        on_branch(&repo_path, &into, |worktree| {
            run_worktree_operation(&repo_path, worktree, summary, &["cherry-pick", &range], Some(&["cherry-pick", "--abort"]))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn revert_range(repo_path: String, base: String, tip: String, into: String) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let range = format!("{base}..{tip}");
        let summary = format!("Reverted {range} on {into}.");
        on_branch(&repo_path, &into, |worktree| {
            run_worktree_operation(&repo_path, worktree, summary, &["revert", "--no-edit", &range], Some(&["revert", "--abort"]))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

// A branch checked out nowhere has no files to keep or discard, so resetting it only moves the branch.
fn run_branch_reset(repo_path: &str, target: &str, mode: &str, branch: &str, move_only: bool) -> Result<OperationResult, String> {
    let sha = resolve_commit(repo_path, target)?;
    let short = &sha[..8.min(sha.len())];
    let flag = match mode {
        "soft" => "--soft",
        "hard" => "--hard",
        _ => "--mixed",
    };
    let worktree = if move_only { None } else { worktree_for_branch(repo_path, branch)? };
    let Some(worktree) = worktree else {
        return run_worktree_operation(
            repo_path,
            repo_path,
            format!("Moved {branch} to {short}."),
            &["branch", "--force", branch, &sha],
            None,
        );
    };
    if let Some(operation) = pending_operation(&worktree) {
        return Err(format!("{worktree} is already {}.", pending_operation_label(&operation)));
    }
    let summary = format!("Reset {branch} to {short}.");
    run_worktree_operation(repo_path, &worktree, summary, &["reset", flag, &sha], None)
}

#[git_nav_macros::http_command]
#[tauri::command]
pub(crate) async fn reset_branch(repo_path: String, target: String, mode: String, branch: String, move_only: bool) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_branch_reset(&repo_path, &target, &mode, &branch, move_only))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use crate::git::{current_branch, git_output_bytes};
    use crate::worktrees::existing_git_paths;
    use crate::test_support::{remove_scratch_repository, scratch_repository};

    #[tokio::test]
    async fn moves_the_default_branch_setting_only_after_a_successful_rename() {
        let (path, run) = scratch_repository("rename-default-branch");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let branch = "staging\u{2003}";
        run(&["branch", branch]);
        let reference = format!("refs/heads/{branch}");
        set_repository_default_branch(path.clone(), Some(reference.clone())).unwrap();
        let rename = |name: &str| rename_branch(path.clone(), branch.to_string(), name.to_string());
        assert!(matches!(rename("main").await.unwrap(), OperationResult::Failed(_)));
        assert_eq!(default_branch_override(&path), Some(reference));
        assert!(matches!(rename("release").await.unwrap(), OperationResult::Completed(_)));
        assert_eq!(crate::git::primary_revision(&path).unwrap(), "refs/heads/release");
        let renamed = rename_branch(path.clone(), "release".to_string(), "Release".to_string()).await.unwrap();
        assert!(matches!(renamed, OperationResult::Completed(_)));
        assert_eq!(crate::git::primary_revision(&path).unwrap(), "refs/heads/Release");
        remove_scratch_repository(&path);
    }

    #[tokio::test]
    async fn undoing_a_rename_restores_tracking_and_reflog() {
        let (path, run) = scratch_repository("undo-rename");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "--track", "alpha", "main"]);
        let before = ref_shas(&path).unwrap();
        let reflog = || git_output_allow_empty(&path, &["reflog", "show", "--format=%gs", "refs/heads/alpha"]).unwrap();
        let original_reflog = reflog();

        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "alpha".to_string(), "beta".to_string()).await.unwrap()
        else {
            panic!("the rename should complete");
        };
        restore_refs(&path, &completed.updates).unwrap();
        let restored = ref_shas(&path).unwrap();
        let restored_reflog = reflog();
        let upstream = git_output(&path, &["rev-parse", "--symbolic-full-name", "alpha@{upstream}"]);
        let renamed_remote = git_output(&path, &["config", "--get", "branch.beta.remote"]);
        remove_scratch_repository(&path);

        assert_eq!(restored, before);
        assert_eq!(upstream.as_deref(), Some("refs/heads/main"));
        assert!(renamed_remote.is_none());
        assert!(!original_reflog.is_empty());
        assert!(restored_reflog.ends_with(&original_reflog), "{restored_reflog}");
    }

    #[tokio::test]
    async fn undoing_a_case_only_rename_restores_tracking_reflog_and_head() {
        let (path, run) = scratch_repository("rename-branch-case");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["switch", "--quiet", "--track", "--create", "Dev", "main"]);
        let branches =
            || git_output_allow_empty(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).unwrap();
        let reflog = || git_output_allow_empty(&path, &["reflog", "show", "--format=%gs", "refs/heads/Dev"]).unwrap();
        let original_reflog = reflog();

        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "Dev".to_string(), "dev".to_string()).await.unwrap()
        else {
            panic!("a case-only rename should complete");
        };
        let renamed = branches();
        let head = current_branch(&path);
        restore_refs(&path, &completed.updates).unwrap();
        let restored = branches();
        let restored_head = current_branch(&path);
        let restored_reflog = reflog();
        let upstream = git_output(&path, &["rev-parse", "--symbolic-full-name", "Dev@{upstream}"]);
        let renamed_remote = git_output(&path, &["config", "--get", "branch.dev.remote"]);
        remove_scratch_repository(&path);

        assert_eq!(renamed, "dev\nmain\n");
        assert_eq!(head.as_deref(), Some("dev"));
        assert_eq!(restored, "Dev\nmain\n");
        assert_eq!(restored_head.as_deref(), Some("Dev"));
        assert_eq!(upstream.as_deref(), Some("refs/heads/main"));
        assert!(renamed_remote.is_none());
        assert!(!original_reflog.is_empty());
        assert!(restored_reflog.ends_with(&original_reflog), "{restored_reflog}");
    }

    #[tokio::test]
    async fn a_case_only_rename_does_not_overwrite_a_distinct_branch() {
        let (path, run) = scratch_repository("rename-branch-case-collision");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "Dev"]);
        run(&["pack-refs", "--all"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "newer"]);
        run(&["branch", "dev"]);
        let before = ref_shas(&path).unwrap();

        let result = rename_branch(path.clone(), "Dev".to_string(), "dev".to_string()).await.unwrap();
        let after = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        assert!(matches!(result, OperationResult::Failed(_)));
        assert_eq!(after, before);
    }

    #[tokio::test]
    async fn renames_a_branch_to_a_different_case_beside_an_invalid_utf8_branch_name() {
        let (path, run) = scratch_repository("rename-branch-case-invalid-ref");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "Dev"]);
        run(&["pack-refs", "--all"]);
        let head = resolve_commit(&path, "HEAD").unwrap();
        let packed_refs = Path::new(&path).join(".git/packed-refs");
        let mut packed = fs::read(&packed_refs).unwrap();
        packed.extend_from_slice(head.as_bytes());
        packed.extend_from_slice(b" refs/heads/z-invalid-\xff\n");
        fs::write(packed_refs, packed).unwrap();

        let result = rename_branch(path.clone(), "Dev".to_string(), "dev".to_string()).await.unwrap();
        let refs = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        assert!(matches!(result, OperationResult::Completed(_)));
        assert!(refs.contains_key(b"refs/heads/dev".as_slice()));
        assert!(!refs.contains_key(b"refs/heads/Dev".as_slice()));
        assert!(refs.contains_key(b"refs/heads/z-invalid-\xff".as_slice()));
    }

    #[tokio::test]
    async fn a_failed_case_only_rename_moves_the_branch_back() {
        let (path, run) = scratch_repository("rename-branch-case-move-back");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "Dev"]);
        let hooks = Path::new(&path).join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        run(&["config", "core.hooksPath", hooks.to_str().unwrap()]);
        let script = hooks.join("reference-transaction");
        let rejection = "#!/bin/sh\n[ \"$1\" = prepared ] && grep -q ' refs/heads/Dev-renaming$' && mkdir .git/rejected 2>/dev/null && echo 'move rejected' >&2 && exit 1\nexit 0\n";
        fs::write(&script, rejection).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(script, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let before = ref_shas(&path).unwrap();

        let result = rename_branch(path.clone(), "Dev".to_string(), "dev".to_string()).await.unwrap();
        let after = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        let OperationResult::Failed(failure) = result else {
            panic!("a rejected second move should fail");
        };
        assert!(failure.message.contains("move rejected"), "{}", failure.message);
        assert_eq!(after, before);
    }

    #[tokio::test]
    async fn a_case_only_rename_does_not_replace_an_existing_temporary_branch() {
        let (path, run) = scratch_repository("rename-branch-case-temporary");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "Dev-renaming"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "newer"]);
        run(&["branch", "Dev"]);
        let before = ref_shas(&path).unwrap();

        let result = rename_branch(path.clone(), "Dev".to_string(), "dev".to_string()).await.unwrap();
        let after = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        assert!(matches!(result, OperationResult::Failed(_)));
        assert_eq!(after, before);
    }

    #[test]
    fn treats_only_a_case_change_in_the_last_branch_component_as_case_only() {
        assert!(is_case_only_rename("Feature/x", "Feature/X"));
        assert!(!is_case_only_rename("Feature/x", "feature/x"));
        assert!(!is_case_only_rename("Feature/x", "feature/X"));
        assert!(!is_case_only_rename("Feature/x", "Feature/x"));
        assert!(!is_case_only_rename("Feature/x", "Feature/y"));
    }

    #[tokio::test]
    async fn renaming_a_folder_to_a_different_case_does_not_keep_the_old_spelling() {
        let (path, run) = scratch_repository("rename-branch-folder-case");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "Feature/x"]);
        run(&["branch", "Feature/y"]);

        let result = rename_branch(path.clone(), "Feature/x".to_string(), "feature/x".to_string()).await.unwrap();
        let branches = git_output_allow_empty(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).unwrap();
        remove_scratch_repository(&path);

        if matches!(result, OperationResult::Completed(_)) {
            assert!(branches.lines().any(|branch| branch == "feature/x"), "{branches}");
        } else {
            assert_eq!(branches, "Feature/x\nFeature/y\nmain\n");
        }
    }

    #[tokio::test]
    async fn undoing_a_rename_keeps_the_branch_if_the_original_name_is_blocked() {
        let (path, run) = scratch_repository("undo-rename-blocked");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "alpha"]);
        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "alpha".to_string(), "beta".to_string()).await.unwrap()
        else {
            panic!("renaming an unchecked-out branch should complete");
        };
        run(&["branch", "alpha/other"]);
        let before = ref_shas(&path).unwrap();

        let restored = restore_refs(&path, &completed.updates);
        let after = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        assert!(restored.is_err());
        assert_eq!(after, before);
    }

    #[tokio::test]
    async fn undoing_a_folder_case_rename_of_a_packed_branch_restores_it() {
        let (path, run) = scratch_repository("undo-rename-folder-case");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "--track", "Feature/x", "main"]);
        run(&["pack-refs", "--all"]);
        let before = ref_shas(&path).unwrap();
        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "Feature/x".to_string(), "feature/x".to_string()).await.unwrap()
        else {
            panic!("the rename should complete");
        };

        restore_refs(&path, &completed.updates).unwrap();
        let restored = ref_shas(&path).unwrap();
        let branches = git_output_allow_empty(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).unwrap();
        let upstream = git_output(&path, &["rev-parse", "--symbolic-full-name", "Feature/x@{upstream}"]);
        remove_scratch_repository(&path);

        assert_eq!(restored, before);
        assert_eq!(branches, "Feature/x\nmain\n");
        assert_eq!(upstream.as_deref(), Some("refs/heads/main"));
    }

    #[tokio::test]
    async fn undoing_a_rename_refuses_if_the_branch_has_moved() {
        let (path, run) = scratch_repository("undo-rename-moved");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "alpha"]);
        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "alpha".to_string(), "beta".to_string()).await.unwrap()
        else {
            panic!("the rename should complete");
        };
        run(&["commit", "--quiet", "--allow-empty", "--message", "newer"]);
        run(&["branch", "--force", "beta", "HEAD"]);
        let before = ref_shas(&path).unwrap();

        let error = restore_refs(&path, &completed.updates).unwrap_err();
        let after = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        assert!(error.contains("beta no longer points to"), "{error}");
        assert_eq!(after, before);
    }

    #[tokio::test]
    async fn undoing_a_rename_moves_the_ref_back_if_git_cannot_move_its_config() {
        let (path, run) = scratch_repository("undo-rename-config-locked");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "--track", "alpha", "main"]);
        let OperationResult::Completed(completed) =
            rename_branch(path.clone(), "alpha".to_string(), "beta".to_string()).await.unwrap()
        else {
            panic!("the rename should complete");
        };
        fs::write(Path::new(&path).join(".git/config.lock"), "").unwrap();
        let before = ref_shas(&path).unwrap();

        let error = restore_refs(&path, &completed.updates).unwrap_err();
        let after = ref_shas(&path).unwrap();
        let upstream = git_output(&path, &["rev-parse", "--symbolic-full-name", "beta@{upstream}"]);
        remove_scratch_repository(&path);

        assert!(error.contains("could not lock config file"), "{error}");
        assert_eq!(after, before);
        assert_eq!(upstream.as_deref(), Some("refs/heads/main"));
    }

    #[tokio::test]
    async fn undoing_a_rename_moves_the_default_branch_back_unless_it_was_changed_since() {
        let (path, run) = scratch_repository("undo-rename-default-branch");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "staging"]);
        set_repository_default_branch(path.clone(), Some("refs/heads/staging".to_string())).unwrap();
        let rename = || async {
            let OperationResult::Completed(completed) =
                rename_branch(path.clone(), "staging".to_string(), "release".to_string()).await.unwrap()
            else {
                panic!("renaming an unchecked-out branch should complete");
            };
            completed.updates
        };

        let updates = rename().await;
        restore_refs(&path, &updates).unwrap();
        let followed_back = default_branch_override(&path);

        let updates = rename().await;
        set_repository_default_branch(path.clone(), Some("refs/heads/main".to_string())).unwrap();
        restore_refs(&path, &updates).unwrap();
        let newer_choice = default_branch_override(&path);
        remove_scratch_repository(&path);

        assert_eq!(followed_back.as_deref(), Some("refs/heads/staging"));
        assert_eq!(newer_choice.as_deref(), Some("refs/heads/main"));
    }

    #[test]
    fn deletes_an_orphaned_remote_tracking_ref_with_a_matching_local_branch() {
        let (path, run) = scratch_repository("delete-orphaned-remote-ref");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "pr/110"]);
        let reference = "refs/remotes/pr/110";
        run(&["update-ref", reference, "HEAD"]);
        let before = resolve_commit(&path, reference).unwrap();

        let result = delete_branch(path.clone(), "pr/110".to_string(), true);
        let refs = ref_shas(&path).unwrap();
        remove_scratch_repository(&path);

        let OperationResult::Completed(completed) = result.unwrap() else {
            panic!("deleting an orphaned remote-tracking ref should complete");
        };
        assert!(!refs.contains_key(reference.as_bytes()));
        assert_eq!(refs.get(b"refs/heads/pr/110".as_slice()), Some(&before));
        assert_eq!(completed.updates.len(), 1);
        assert_eq!(completed.updates[0].reference, reference);
        assert_eq!(completed.updates[0].before, before);
        assert!(completed.updates[0].after.is_empty());
    }

    #[test]
    fn unrelated_failures_do_not_report_existing_conflicts() {
        let (path, run) = scratch_repository("failure-existing-conflicts");
        let write = |contents: &str| fs::write(Path::new(&path).join("shared.txt"), contents).unwrap();
        write("base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        write("topic\n");
        run(&["commit", "--quiet", "--all", "--message", "topic"]);
        run(&["checkout", "--quiet", "main"]);
        write("main\n");
        run(&["commit", "--quiet", "--all", "--message", "main"]);
        let merge = git_result(&path, &["merge", "topic"]).unwrap();
        assert!(!merge.status.success());
        assert_eq!(conflicted_files(&path), vec!["shared.txt"]);

        let remote = Path::new(&path).join("unavailable.git").to_string_lossy().into_owned();
        run(&["remote", "add", "origin", &remote]);
        let push = push_reference(
            &path,
            "main",
            &PushOptions { remote: "origin".to_string(), force: false, set_upstream: false, delete: false },
        ).unwrap();
        let branch = create_branch_at(&path, "topic", "main", &BranchOptions { checkout: false, track: false }).unwrap();
        assert_eq!(conflicted_files(&path), vec!["shared.txt"]);
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Failed(push) = push else {
            panic!("pushing to an unavailable remote should fail");
        };
        assert!(push.files.is_empty());
        assert!(push.message.contains(&remote), "{}", push.message);
        let OperationResult::Failed(branch) = branch else {
            panic!("creating an existing branch should fail");
        };
        assert!(branch.files.is_empty());
        assert!(branch.message.contains("topic"), "{}", branch.message);
    }

    #[test]
    fn reports_conflicts_created_by_applying_a_stash() {
        let (path, run) = scratch_repository("stash-apply-conflicts");
        let write = |contents: &str| fs::write(Path::new(&path).join("shared.txt"), contents).unwrap();
        write("base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        write("stashed\n");
        run(&["stash", "push"]);
        write("main\n");
        run(&["commit", "--quiet", "--all", "--message", "main"]);

        let result = run_worktree_operation(&path, &path, "Applied stash.".to_string(), &["stash", "apply"], None).unwrap();
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Failed(failure) = result else {
            panic!("applying the stash should conflict");
        };
        assert_eq!(failure.files, vec!["shared.txt"]);
    }

    #[test]
    fn carries_uncommitted_work_across_a_stashed_checkout() {
        let (path, run) = scratch_repository("checkout-stash");
        fs::write(Path::new(&path).join("tracked.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["branch", "topic"]);
        fs::write(Path::new(&path).join("tracked.txt"), "work in progress\n").unwrap();

        let result = checkout_reference(
            &path,
            "topic",
            &CheckoutOptions { create: None, track: false, detach: false, stash: true },
        )
        .unwrap();
        let branch = current_branch(&path).unwrap();
        let restored = fs::read_to_string(Path::new(&path).join("tracked.txt")).unwrap();
        let stashes = git_output_allow_empty(&path, &["stash", "list"]).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Completed(_)));
        assert_eq!(branch, "topic");
        assert_eq!(restored, "work in progress\n");
        assert!(stashes.trim().is_empty());
    }

    fn worktree_count(path: &str) -> usize {
        git_output_allow_empty(path, &["worktree", "list", "--porcelain"])
            .unwrap()
            .lines()
            .filter(|line| line.starts_with("worktree "))
            .count()
    }

    fn failing_hook(repo_path: &str, name: &str) {
        let hooks = Path::new(repo_path).join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        git_output_allow_empty(repo_path, &["config", "core.hooksPath", hooks.to_str().unwrap()]).unwrap();
        let script = hooks.join(name);
        fs::write(&script, format!("#!/bin/sh\necho '{name} rejected' >&2\nexit 1\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(script, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn temporary_worktree_checkout_hook_does_not_block_merge_or_rebase() {
        let (path, run) = scratch_repository("temporary-worktree-checkout-hook");
        run(&["commit", "--allow-empty", "-m", "base"]);
        run(&["branch", "release"]);
        run(&["checkout", "-b", "topic"]);
        run(&["commit", "--allow-empty", "-m", "topic"]);
        run(&["checkout", "main"]);
        run(&["commit", "--allow-empty", "-m", "main"]);
        failing_hook(&path, "post-checkout");
        run(&["config", "hook.reject-checkout.event", "post-checkout"]);
        run(&["config", "hook.reject-checkout.command", "false"]);

        let options = MergeOptions { mode: "fastForwardOnly".into(), message: None };
        let merged = merge_into_branch(&path, "main", "release", &options).unwrap();
        assert!(matches!(merged, OperationResult::Completed(_)));
        assert_eq!(resolve_commit(&path, "release").unwrap(), resolve_commit(&path, "main").unwrap());
        assert_eq!(worktree_count(&path), 1);

        run(&["config", "--remove-section", "hook.reject-checkout"]);
        let rebased = rebase_branch_onto(&path, "main", "main~1", "topic").unwrap();
        assert!(matches!(rebased, OperationResult::Completed(_)));
        assert_eq!(resolve_commit(&path, "topic~1").unwrap(), resolve_commit(&path, "main").unwrap());
        assert_eq!(worktree_count(&path), 1);
        remove_scratch_repository(&path);
    }

    #[test]
    fn temporary_worktree_merge_honors_commit_hook() {
        let (path, run) = scratch_repository("temporary-worktree-commit-hook");
        run(&["commit", "--allow-empty", "-m", "base"]);
        run(&["branch", "release"]);
        run(&["commit", "--allow-empty", "-m", "main"]);
        let before = resolve_commit(&path, "release").unwrap();
        failing_hook(&path, "commit-msg");

        let options = MergeOptions { mode: "noFastForward".into(), message: None };
        let result = merge_into_branch(&path, "main", "release", &options).unwrap();
        let OperationResult::Failed(failure) = result else { panic!("commit-msg should reject the merge") };
        assert!(failure.message.contains("commit-msg rejected"), "{}", failure.message);
        assert_eq!(resolve_commit(&path, "release").unwrap(), before);
        assert_eq!(worktree_count(&path), 1);
        remove_scratch_repository(&path);
    }

    #[test]
    fn temporary_worktree_failed_checkout_cleans_up() {
        let (path, run) = scratch_repository("temporary-worktree-failed-checkout");
        fs::write(Path::new(&path).join(".gitattributes"), "file filter=reject\n").unwrap();
        fs::write(Path::new(&path).join("file"), "tracked\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-m", "base"]);
        run(&["branch", "release"]);
        run(&["config", "filter.reject.smudge", r#"git rev-parse --show-toplevel > "$(git rev-parse --git-common-dir)/failed-checkout"; exit 1"#]);
        run(&["config", "filter.reject.required", "true"]);

        let Err(error) = on_branch(&path, "release", |_| panic!("checkout should fail")) else {
            panic!("checkout should fail");
        };
        assert!(error.contains("smudge filter reject failed"), "{error}");
        let checkout = fs::read_to_string(Path::new(&path).join(".git/failed-checkout")).unwrap();
        let checkout = Path::new(checkout.trim());
        assert!(checkout.is_absolute());
        assert!(!checkout.exists());
        assert_eq!(worktree_count(&path), 1);
        remove_scratch_repository(&path);
    }

    #[test]
    fn lands_work_on_a_branch_checked_out_nowhere_without_touching_the_checkout() {
        let (path, run) = scratch_repository("branch-checked-out-nowhere");
        let write = |name: &str, contents: &str| fs::write(Path::new(&path).join(name), contents).unwrap();
        write("base.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["branch", "release"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        write("topic.txt", "topic\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "topic"]);
        run(&["checkout", "--quiet", "main"]);
        let main_before = resolve_commit(&path, "main").unwrap();
        let topic = resolve_commit(&path, "topic").unwrap();
        let base = resolve_commit(&path, "topic~1").unwrap();

        let range = format!("{base}..{topic}");
        let picked = on_branch(&path, "release", |worktree| {
            run_worktree_operation(&path, worktree, "picked".to_string(), &["cherry-pick", &range], Some(&["cherry-pick", "--abort"]))
        })
        .unwrap();
        let release_subject = git_output(&path, &["log", "-1", "--format=%s", "release"]).unwrap();
        let worktrees = worktree_count(&path);
        let main_after = resolve_commit(&path, "main").unwrap();
        let branch = current_branch(&path);
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(picked, OperationResult::Completed(_)));
        assert_eq!(release_subject, "topic");
        assert_eq!(worktrees, 1);
        assert_eq!(main_after, main_before);
        assert_eq!(branch.as_deref(), Some("main"));
    }

    #[test]
    fn leaves_a_branch_checked_out_nowhere_alone_when_a_merge_into_it_conflicts() {
        let (path, run) = scratch_repository("merge-into-checked-out-nowhere");
        let write = |contents: &str| fs::write(Path::new(&path).join("shared.txt"), contents).unwrap();
        write("base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "release"]);
        write("release\n");
        run(&["commit", "--quiet", "--all", "--message", "release"]);
        run(&["checkout", "--quiet", "-b", "topic", "main"]);
        write("topic\n");
        run(&["commit", "--quiet", "--all", "--message", "topic"]);
        run(&["checkout", "--quiet", "main"]);
        let release_before = resolve_commit(&path, "release").unwrap();

        let options = MergeOptions { mode: "default".to_string(), message: None };
        let result = merge_into_branch(&path, "refs/heads/topic", "release", &options).unwrap();
        let release_after = resolve_commit(&path, "release").unwrap();
        let worktrees = worktree_count(&path);
        let dirty = worktree_is_dirty(&path).unwrap();
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Failed(failure) = result else {
            panic!("a conflicting merge should not complete");
        };
        assert_eq!(failure.files, vec!["shared.txt".to_string()]);
        assert_eq!(release_after, release_before);
        assert_eq!(worktrees, 1);
        assert!(!dirty);
    }

    #[test]
    fn resets_a_branch_checked_out_nowhere_by_moving_it() {
        let (path, run) = scratch_repository("reset-checked-out-nowhere");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let base = resolve_commit(&path, "HEAD").unwrap();
        run(&["commit", "--quiet", "--allow-empty", "--message", "next"]);
        run(&["branch", "release"]);
        let main_before = resolve_commit(&path, "main").unwrap();

        let result = run_branch_reset(&path, &base, "hard", "release", true).unwrap();
        let release = resolve_commit(&path, "release").unwrap();
        let main_after = resolve_commit(&path, "main").unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Completed(_)));
        assert_eq!(release, base);
        assert_eq!(main_after, main_before);
    }

    #[test]
    fn move_only_reset_refuses_a_checked_out_branch() {
        let (path, run) = scratch_repository("move-only-reset-checked-out");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let base = resolve_commit(&path, "HEAD").unwrap();
        run(&["commit", "--quiet", "--allow-empty", "--message", "next"]);
        let before = resolve_commit(&path, "main").unwrap();

        let result = run_branch_reset(&path, &base, "mixed", "main", true).unwrap();
        let after = resolve_commit(&path, "main").unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Failed(_)));
        assert_eq!(after, before);
    }

    #[test]
    fn aborts_a_conflicted_merge_and_leaves_the_worktree_alone() {
        let (path, run) = scratch_repository("merge-conflict");
        let write = |contents: &str| fs::write(Path::new(&path).join("shared.txt"), contents).unwrap();
        write("base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        write("topic\n");
        run(&["commit", "--quiet", "--all", "--message", "topic"]);
        run(&["checkout", "--quiet", "main"]);
        write("main\n");
        run(&["commit", "--quiet", "--all", "--message", "main"]);

        let options = MergeOptions { mode: "default".to_string(), message: None };
        let result = merge_into_branch(&path, "topic", "main", &options).unwrap();
        let pending = pending_operation(&path);
        let dirty = worktree_is_dirty(&path).unwrap();
        let head = git_output(&path, &["log", "-1", "--format=%s"]).unwrap();
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Failed(failure) = result else {
            panic!("a conflicting merge should not complete");
        };
        assert_eq!(failure.files, vec!["shared.txt".to_string()]);
        assert!(pending.is_none());
        assert!(!dirty);
        assert_eq!(head, "main");
    }

    #[test]
    fn lands_a_squash_merge_as_one_commit_and_leaves_nothing_staged() {
        let (path, run) = scratch_repository("merge-squash");
        fs::write(Path::new(&path).join("file.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        fs::write(Path::new(&path).join("one.txt"), "one\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "one"]);
        fs::write(Path::new(&path).join("two.txt"), "two\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "two"]);
        run(&["checkout", "--quiet", "main"]);

        let options = MergeOptions { mode: "squash".to_string(), message: Some("everything topic did".to_string()) };
        let result = merge_into_branch(&path, "topic", "main", &options).unwrap();
        let dirty = worktree_is_dirty(&path).unwrap();
        let subject = git_output(&path, &["log", "-1", "--format=%s"]).unwrap();
        let parents = git_output(&path, &["log", "-1", "--format=%P"]).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Completed(_)));
        assert!(!dirty);
        assert_eq!(subject, "everything topic did");
        assert_eq!(parents.split_whitespace().count(), 1);
    }

    #[test]
    fn refuses_a_squash_merge_without_a_commit_message() {
        let (path, run) = scratch_repository("merge-squash-unnamed");
        fs::write(Path::new(&path).join("file.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "ahead"]);
        run(&["checkout", "--quiet", "main"]);

        let options = MergeOptions { mode: "squash".to_string(), message: Some("   ".to_string()) };
        let result = merge_into_branch(&path, "topic", "main", &options);
        let dirty = worktree_is_dirty(&path).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(result.is_err());
        assert!(!dirty);
    }

    #[test]
    fn undoes_a_conflicted_squash_merge_that_has_no_merge_to_abort() {
        let (path, run) = scratch_repository("merge-squash-conflict");
        let write = |contents: &str| fs::write(Path::new(&path).join("shared.txt"), contents).unwrap();
        write("base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        write("topic\n");
        run(&["commit", "--quiet", "--all", "--message", "topic"]);
        run(&["checkout", "--quiet", "main"]);
        write("main\n");
        run(&["commit", "--quiet", "--all", "--message", "main"]);

        let options = MergeOptions { mode: "squash".to_string(), message: Some("squashed".to_string()) };
        let result = merge_into_branch(&path, "topic", "main", &options).unwrap();
        let dirty = worktree_is_dirty(&path).unwrap();
        let head = git_output(&path, &["log", "-1", "--format=%s"]).unwrap();
        let leftovers = existing_git_paths(&path, &["SQUASH_MSG"]).pop().flatten();
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Failed(failure) = result else {
            panic!("a conflicting squash should not complete");
        };
        assert_eq!(failure.files, vec!["shared.txt".to_string()]);
        assert!(!dirty);
        assert_eq!(head, "main");
        assert!(leftovers.is_none());
    }

    #[test]
    fn completes_a_squash_merge_that_has_nothing_left_to_apply() {
        let (path, run) = scratch_repository("merge-squash-applied");
        fs::write(Path::new(&path).join("file.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        run(&["checkout", "--quiet", "-b", "topic"]);
        fs::write(Path::new(&path).join("one.txt"), "one\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "one"]);
        run(&["checkout", "--quiet", "main"]);

        let options = MergeOptions { mode: "squash".to_string(), message: Some("squashed".to_string()) };
        merge_into_branch(&path, "topic", "main", &options).unwrap();
        let again = merge_into_branch(&path, "topic", "main", &options).unwrap();
        let dirty = worktree_is_dirty(&path).unwrap();
        let count = git_output(&path, &["rev-list", "--count", "HEAD"]).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(again, OperationResult::Completed(_)));
        assert!(!dirty);
        assert_eq!(count, "2");
    }

    #[test]
    fn fast_forwards_branches_using_their_configured_upstreams() {
        for (remote, branch, checkout, upstream_short) in [
            ("origin", "origin/feature", true, "remotes/origin/feature"),
            ("team/fork", "topic", false, "team/fork/feature"),
        ] {
            let (remote_path, run_remote) = scratch_repository("pull-remote");
            run_remote(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
            run_remote(&["switch", "--quiet", "-c", "feature"]);
            let (path, run) = scratch_repository("pull-local");
            let upstream = format!("refs/remotes/{remote}/feature");
            let local_ref = format!("refs/heads/{branch}");
            run(&["remote", "add", remote, &remote_path]);
            run(&["fetch", remote, "refs/heads/feature"]);
            run(&["branch", "--track", branch, &upstream]);
            run(&["branch", "main", &upstream]);
            if checkout {
                run(&["switch", "--quiet", branch]);
            }

            run_remote(&["commit", "--quiet", "--allow-empty", "--message", "ahead"]);
            let tip = resolve_commit(&remote_path, "refs/heads/feature").unwrap();
            let result = fast_forward_branch(&path, branch);
            let local_tip = resolve_commit(&path, &local_ref).unwrap();
            let tracking_tip = resolve_commit(&path, &upstream).unwrap();
            remove_scratch_repository(&path);
            remove_scratch_repository(&remote_path);

            match result.unwrap() {
                OperationResult::Completed(completed) => {
                    assert_eq!(completed.summary, format!("Fast-forwarded {branch} to {upstream_short}."));
                }
                OperationResult::Failed(failure) => panic!("{branch}: {}", failure.message),
            }
            assert_eq!(local_tip, tip);
            assert_eq!(tracking_tip, tip);
        }
    }

    #[test]
    fn pushes_only_the_branch_and_sets_upstream_when_a_tag_shares_its_name() {
        let (path, run) = scratch_repository("push-qualified-branch");
        let (remote, _) = scratch_repository("push-qualified-branch-remote");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["update-ref", "refs/tags/v1", "HEAD"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "branch tip"]);
        run(&["branch", "v1"]);
        run(&["remote", "add", "origin", &remote]);
        let source = "refs/heads/v1";

        let options = PushOptions { remote: "origin".to_string(), force: false, set_upstream: true, delete: false };
        let result = push_reference(&path, source, &options).unwrap();
        let remote_refs = ref_shas(&remote).unwrap();
        let tip = resolve_commit(&path, source).unwrap();
        let upstream = git_output(&path, &["for-each-ref", "--format=%(upstream)", source]);
        remove_scratch_repository(&path);
        remove_scratch_repository(&remote);

        assert!(matches!(result, OperationResult::Completed(result) if result.summary == "Pushed v1 to origin."));
        assert_eq!(remote_refs.get(source.as_bytes()), Some(&tip));
        assert!(!remote_refs.contains_key(b"refs/tags/v1".as_slice()));
        assert_eq!(upstream.as_deref(), Some("refs/remotes/origin/v1"));
    }

    #[test]
    fn deletes_only_the_remote_branch_when_a_tag_shares_its_name() {
        let (path, run) = scratch_repository("delete-qualified-branch");
        let (remote, _) = scratch_repository("delete-qualified-branch-remote");
        let branch = "refs/heads/v1";
        let tag = "refs/tags/v1";
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "v1"]);
        run(&["update-ref", tag, "HEAD"]);
        run(&["remote", "add", "origin", &remote]);
        run(&["push", "origin", branch, tag]);
        let tag_tip = resolve_commit(&remote, tag).unwrap();

        let options = PushOptions { remote: "origin".to_string(), force: false, set_upstream: false, delete: true };
        let result = push_reference(&path, branch, &options).unwrap();
        let remote_refs = ref_shas(&remote).unwrap();
        remove_scratch_repository(&path);
        remove_scratch_repository(&remote);

        assert!(matches!(result, OperationResult::Completed(result) if result.summary == "Deleted v1 from origin."));
        assert!(!remote_refs.contains_key(branch.as_bytes()));
        assert_eq!(remote_refs.get(tag.as_bytes()), Some(&tag_tip));
    }

    #[test]
    fn honors_the_destination_branch_merge_log_options() {
        let (path, run) = scratch_repository("merge-branch-log");
        run(&["config", "merge.log", "false"]);
        run(&["config", "branch.integration.mergeOptions", "--log=8"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["switch", "--quiet", "-c", "topic"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "first change"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "second change"]);

        let options = MergeOptions { mode: "noFastForward".to_string(), message: None };
        for source_name in ["topic", "refs/heads/topic"] {
            run(&["switch", "--quiet", "-C", "integration", "refs/heads/main"]);
            let result = merge_into_branch(&path, "refs/heads/topic", "integration", &options).unwrap();
            let subject = git_output(&path, &["log", "-1", "--format=%s"]);
            let body = git_output(&path, &["log", "-1", "--format=%b"]);

            assert!(matches!(result, OperationResult::Completed(_)));
            assert_eq!(subject.as_deref(), Some("Merge branch 'topic' into integration"));
            assert_eq!(body.unwrap(), format!("* {source_name}:\n  second change\n  first change"));
            run(&["update-ref", "refs/tags/topic", "refs/heads/main"]);
        }
        remove_scratch_repository(&path);
    }

    #[test]
    fn merges_a_colliding_tag_with_a_long_non_utf8_annotation() {
        let (path, run) = scratch_repository("merge-tag-annotation");
        run(&["config", "i18n.commitEncoding", "ISO-8859-1"]);
        run(&["config", "merge.log", "false"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "integration"]);
        run(&["branch", "release"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "release"]);
        let annotation = Path::new(&path).join(".git/annotation");
        let mut message = b"caf\xe9\n".repeat(64_000);
        message.extend_from_slice(b"End of release notes\n");
        fs::write(&annotation, &message).unwrap();
        run(&["tag", "--no-sign", "--annotate", "--file", annotation.to_str().unwrap(), "release"]);
        let source = "refs/tags/release";
        let tip = resolve_commit(&path, source).unwrap();
        run(&["switch", "--quiet", "integration"]);

        let options = MergeOptions { mode: "noFastForward".to_string(), message: None };
        let merged = merge_into_branch(&path, source, "integration", &options).unwrap();
        let commit = git_output_bytes(&path, &["cat-file", "commit", "HEAD"]).unwrap();
        let merged_tip = resolve_commit(&path, "HEAD^2").unwrap();

        run(&["switch", "--quiet", "release"]);
        let options = MergeOptions { mode: "fastForwardOnly".to_string(), message: None };
        let forwarded = merge_into_branch(&path, source, "release", &options).unwrap();
        let forwarded_tip = resolve_commit(&path, "HEAD").unwrap();
        remove_scratch_repository(&path);

        assert!(matches!(merged, OperationResult::Completed(_)));
        assert_eq!(merged_tip, tip);
        assert!(commit.ends_with(&message));
        assert!(matches!(forwarded, OperationResult::Completed(_)));
        assert_eq!(forwarded_tip, tip);
    }

    #[test]
    fn names_the_remote_branch_in_the_merge_subject_when_a_local_name_collides() {
        let (path, run) = scratch_repository("merge-remote-ref");
        run(&["config", "merge.log", "true"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "origin/main"]);
        run(&["branch", "feature"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "remote"]);
        let source = "refs/remotes/origin/main";
        run(&["update-ref", source, "HEAD"]);
        let remote_sha = resolve_commit(&path, source).unwrap();
        run(&["checkout", "--quiet", "feature"]);

        let options = MergeOptions { mode: "noFastForward".to_string(), message: None };
        let result = merge_into_branch(&path, source, "feature", &options).unwrap();
        let subject = git_output(&path, &["log", "-1", "--format=%s"]);
        let body = git_output(&path, &["log", "-1", "--format=%b"]);
        let merged_sha = resolve_commit(&path, "HEAD^2");
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Completed(_)));
        assert_eq!(subject.as_deref(), Some("Merge remote-tracking branch 'origin/main' into feature"));
        assert_eq!(body.as_deref(), Some("* origin/main:\n  remote"));
        assert_eq!(merged_sha.unwrap(), remote_sha);
    }

    #[test]
    fn displays_short_tag_names_when_switching_to_a_tag() {
        let (path, run) = scratch_repository("checkout-qualified-tag");
        run(&["config", "tag.gpgSign", "false"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["tag", "release"]);
        let options = CheckoutOptions { create: None, detach: true, track: false, stash: false };

        let completed = checkout_reference(&path, "refs/tags/release", &options).unwrap();
        let failed = checkout_reference(&path, "refs/tags/missing", &options).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(completed, OperationResult::Completed(result) if result.summary == "Checked out release."));
        assert!(matches!(failed, OperationResult::Failed(result) if result.message.contains("missing") && !result.message.contains("refs/tags/")));
    }

    #[test]
    fn names_branches_and_tags_in_merge_subjects_when_names_collide() {
        let (path, run) = scratch_repository("merge-qualified-ref");
        run(&["config", "merge.log", "false"]);
        run(&["config", "tag.gpgSign", "false"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "integration"]);
        run(&["branch", "annotated"]);
        run(&["branch", "lightweight"]);
        run(&["tag", "release"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "release"]);
        run(&["branch", "release"]);
        run(&["tag", "--annotate", "annotated", "--message", "Release annotation"]);
        run(&["tag", "lightweight"]);
        let tip = resolve_commit(&path, "HEAD").unwrap();
        let options = MergeOptions { mode: "noFastForward".to_string(), message: None };

        for (source, subject, body) in [
            ("refs/heads/release", "Merge branch 'release' into integration", None),
            ("refs/tags/annotated", "Merge tag 'annotated' into integration", Some("Release annotation")),
            ("refs/tags/lightweight", "Merge tag 'lightweight' into integration", None),
        ] {
            run(&["switch", "--quiet", "-C", "integration", "refs/heads/annotated"]);
            let result = merge_into_branch(&path, source, "integration", &options).unwrap();

            assert!(matches!(result, OperationResult::Completed(_)));
            assert_eq!(git_output(&path, &["log", "-1", "--format=%s"]).as_deref(), Some(subject));
            assert_eq!(git_output(&path, &["log", "-1", "--format=%b"]).as_deref(), body);
            assert_eq!(resolve_commit(&path, "HEAD^2").unwrap(), tip);
        }
        fs::remove_dir_all(&path).unwrap();
    }

    #[test]
    fn merges_a_remote_ref_into_an_unborn_branch() {
        let (path, run) = scratch_repository("merge-remote-unborn");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let source = "refs/remotes/origin/main";
        run(&["update-ref", source, "HEAD"]);
        let remote_sha = resolve_commit(&path, source).unwrap();
        run(&["symbolic-ref", "HEAD", "refs/heads/feature"]);

        let options = MergeOptions { mode: "default".to_string(), message: None };
        let result = merge_into_branch(&path, source, "feature", &options).unwrap();
        let merged_sha = resolve_commit(&path, "HEAD");
        fs::remove_dir_all(&path).unwrap();

        assert!(matches!(result, OperationResult::Completed(_)));
        assert_eq!(merged_sha.unwrap(), remote_sha);
    }

    #[test]
    fn reports_the_moved_branch_of_a_fast_forward_merge() {
        let (path, run) = scratch_repository("merge-forward");
        fs::write(Path::new(&path).join("file.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);
        let base = resolve_commit(&path, "refs/heads/main").unwrap();
        run(&["checkout", "--quiet", "-b", "topic"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "ahead"]);
        let topic = resolve_commit(&path, "refs/heads/topic").unwrap();
        run(&["checkout", "--quiet", "main"]);

        let options = MergeOptions { mode: "default".to_string(), message: None };
        let result = merge_into_branch(&path, "topic", "main", &options).unwrap();
        fs::remove_dir_all(&path).unwrap();

        let OperationResult::Completed(completed) = result else {
            panic!("a fast-forward merge should complete");
        };
        assert_eq!(completed.updates.len(), 1);
        assert_eq!(completed.updates[0].reference, "refs/heads/main");
        assert_eq!((completed.updates[0].before.as_str(), completed.updates[0].after.as_str()), (base.as_str(), topic.as_str()));
    }

    #[test]
    fn undoes_a_created_branch_by_deleting_it() {
        let (path, run) = scratch_repository("undo-create");
        fs::write(Path::new(&path).join("file.txt"), "base\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);

        let result = create_branch_at(&path, "topic", "main", &BranchOptions { checkout: false, track: false }).unwrap();
        let OperationResult::Completed(completed) = result else {
            panic!("creating a branch should complete");
        };
        restore_refs(&path, &completed.updates).unwrap();
        let branches = git_output_allow_empty(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(completed.updates.len(), 1);
        assert_eq!(completed.updates[0].reference, "refs/heads/topic");
        assert_eq!(completed.updates[0].before, "");
        assert_eq!(branches.lines().collect::<Vec<_>>(), vec!["main"]);
    }
}
