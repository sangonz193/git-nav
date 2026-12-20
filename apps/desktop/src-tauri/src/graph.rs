use std::{
    collections::hash_map::DefaultHasher, hash::Hash, hash::Hasher, io::BufRead, io::BufReader,
    process::Stdio,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use crate::process::external_command;
use crate::git::{
    ChildGuard, default_branch_override, git_display_text, git_output_allow_empty, git_output_bytes, is_ancestor, primary_local_branch, primary_revision, resolve_commit,
};

const COMMIT_BATCH_SIZE: usize = 500;
pub(crate) const COMMIT_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%cI%x00%D%x00%s%x00%ae";
const AVATAR_SIZE: u32 = 48;

fn lane_for(lanes: &mut Vec<Option<String>>, hash: &str, reserve_first: bool) -> usize {
    if let Some(index) = lanes
        .iter()
        .position(|waiting_for| waiting_for.as_deref() == Some(hash))
    {
        return index;
    }

    let first = usize::from(reserve_first);
    if let Some(index) = lanes.iter().skip(first).position(Option::is_none) {
        return first + index;
    }

    lanes.push(None);
    lanes.len() - 1
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) struct CommitTuple(
    String,
    Vec<String>,
    String,
    String,
    Vec<String>,
    String,
    usize,
    Vec<usize>,
    usize,
    Vec<usize>,
    Vec<bool>,
    Option<String>,
);

fn avatar_url(email: &[u8]) -> Option<String> {
    let email = std::str::from_utf8(email).ok()?.trim().to_ascii_lowercase();
    if email.is_empty() {
        return None;
    }
    let github_id = email
        .strip_suffix("@users.noreply.github.com")
        .and_then(|local| local.split_once('+'))
        .map(|(id, _)| id)
        .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()));
    if let Some(id) = github_id {
        return Some(format!("https://avatars.githubusercontent.com/u/{id}?s={AVATAR_SIZE}"));
    }
    let hash: String = Sha256::digest(email.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
    Some(format!("https://gravatar.com/avatar/{hash}?s={AVATAR_SIZE}&d=404"))
}

pub(crate) fn parse_commit(
    line: &[u8],
    lanes: &mut Vec<Option<String>>,
    reserved_tip: &mut Option<String>,
) -> Option<CommitTuple> {
    let fields: Vec<_> = line.split(|&byte| byte == 0).collect();
    if fields.len() != 7 || fields[0].is_empty() {
        return None;
    }

    let hash = std::str::from_utf8(fields[0]).ok()?;
    let parents: Vec<_> = std::str::from_utf8(fields[1]).ok()?
        .split_whitespace()
        .filter(|parent| !parent.is_empty())
        .collect();
    let date = std::str::from_utf8(fields[3]).ok()?;
    // Lane 0 stays empty until the default branch tip arrives so it reports inactive on the rows above it.
    if reserved_tip.is_some() && lanes.is_empty() {
        lanes.push(None);
    }
    let lane = if reserved_tip.as_deref() == Some(hash) {
        *reserved_tip = None;
        0
    } else {
        lane_for(lanes, hash, reserved_tip.is_some())
    };
    let incoming_lanes: Vec<_> = lanes
        .iter()
        .enumerate()
        .filter_map(|(index, waiting_for)| (waiting_for.as_deref() == Some(hash)).then_some(index))
        .collect();
    for (index, waiting_for) in lanes.iter_mut().enumerate() {
        if index != lane && waiting_for.as_deref() == Some(hash) {
            *waiting_for = None;
        }
    }
    let mut parent_lanes = Vec::with_capacity(parents.len());

    if let Some(first_parent) = parents.first() {
        lanes[lane] = Some((*first_parent).to_string());
        parent_lanes.push(lane);

        for parent in parents.iter().skip(1) {
            let parent_lane = lane_for(lanes, parent, reserved_tip.is_some());
            lanes[parent_lane] = Some((*parent).to_string());
            parent_lanes.push(parent_lane);
        }
    } else {
        lanes[lane] = None;
    }

    while lanes.last().is_some_and(Option::is_none) {
        lanes.pop();
    }
    let active_lanes: Vec<_> = lanes.iter().map(Option::is_some).collect();

    Some(CommitTuple(
        hash.to_string(),
        parents.into_iter().map(str::to_string).collect(),
        String::from_utf8_lossy(fields[2]).into_owned(),
        date.to_string(),
        commit_decorations(fields[4]).into_iter().map(str::to_string).collect(),
        String::from_utf8_lossy(fields[5]).into_owned(),
        lane,
        parent_lanes,
        lanes.len(),
        incoming_lanes,
        active_lanes,
        avatar_url(fields[6]),
    ))
}

fn commit_decorations(mut bytes: &[u8]) -> Vec<&str> {
    let mut decorations = Vec::new();
    while !bytes.is_empty() {
        let end = bytes
            .windows(2)
            .position(|pair| pair == b", ")
            .unwrap_or(bytes.len());
        // Replacing bytes in a ref name could make an action target a different ref.
        if let Ok(decoration) = std::str::from_utf8(&bytes[..end]) {
            decorations.push(decoration);
        }
        bytes = bytes.get(end + 2..).unwrap_or_default();
    }
    decorations
}

/// The revisions a graph is walked from. `--all` also reaches refs/stash, refs/notes and refs/prefetch, whose
/// commits are not history and arrive as unlabelled rows, so the set is named rather than inferred.
pub(crate) fn graph_revisions(repo_path: &str) -> Vec<String> {
    let mut revisions = vec![
        "--branches".to_string(),
        "--tags".to_string(),
        "--remotes".to_string(),
    ];
    // A repository with no commits has no HEAD to resolve, and naming it as a revision fails the whole walk.
    if resolve_commit(repo_path, "HEAD").is_ok() {
        revisions.push("HEAD".to_string());
    }
    revisions.extend(graph_extra_revisions(repo_path));
    revisions
}

fn graph_extra_revisions(repo_path: &str) -> Vec<String> {
    // `HEAD` names this worktree only, while `--all` reached every one of them, so a worktree sitting on a
    // detached HEAD would otherwise take its commits out of the graph with it.
    // A stash is drawn on the commit it was made from, which nothing else reaches once the branch it was
    // taken from has moved on.
    let mut revisions = Vec::new();
    for sha in worktree_heads(repo_path).into_iter().chain(stash_bases(repo_path)) {
        if !revisions.contains(&sha) {
            revisions.push(sha);
        }
    }
    revisions
}

fn worktree_heads(repo_path: &str) -> Vec<String> {
    let Ok(output) = git_output_allow_empty(repo_path, &["worktree", "list", "--porcelain", "-z"]) else {
        return Vec::new();
    };
    output
        .split('\0')
        .filter_map(|field| field.trim().strip_prefix("HEAD ").map(str::to_string))
        .collect()
}

fn stash_bases(repo_path: &str) -> Vec<String> {
    let Ok(output) = git_output_allow_empty(repo_path, &["stash", "list", "-z", "--format=%P"]) else {
        return Vec::new();
    };
    output
        .split('\0')
        .filter_map(|record| record.split_whitespace().next())
        .map(str::to_string)
        .collect()
}

/// Feeds `on_batch` as `git log` produces rows; returning `Err` from it stops the walk early.
fn walk_commit_graph(
    repo_path: &str,
    on_batch: impl FnMut(Vec<CommitTuple>) -> Result<(), String>,
) -> Result<(), String> {
    walk_commit_graph_page(repo_path, 0, usize::MAX, on_batch).map(|_| ())
}

/// Feeds one contiguous graph window to `on_batch`, returning whether older commits remain.
pub(crate) fn walk_commit_graph_page(
    repo_path: &str,
    offset: usize,
    limit: usize,
    mut on_batch: impl FnMut(Vec<CommitTuple>) -> Result<(), String>,
) -> Result<bool, String> {
    let mut reserved_tip = reserved_lane_tip(repo_path);
    let revisions = graph_revisions(repo_path);
    let mut child = ChildGuard(
        external_command("git")
            .args(["--no-optional-locks", "-C", repo_path, "log"])
            .args(&revisions)
            .args([
                "--date-order",
                "--decorate=full",
                "--encoding=UTF-8",
                COMMIT_FORMAT,
            ])
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?,
    );
    let stdout = child
        .0
        .stdout
        .take()
        .ok_or_else(|| "Could not read git output.".to_string())?;
    let mut lanes = Vec::new();
    let mut batch = Vec::with_capacity(COMMIT_BATCH_SIZE);
    let mut skipped = 0;
    let mut sent = 0;

    // A send failure means the receiver is gone, so stop git rather than walking the whole history.
    let mut deliver = |batch| match on_batch(batch) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = child.0.kill();
            Err(error)
        }
    };

    let mut stdout = BufReader::new(stdout);
    let mut record = Vec::new();
    loop {
        record.clear();
        if stdout
            .read_until(b'\n', &mut record)
            .map_err(|error| error.to_string())? == 0
        {
            break;
        }
        if sent == limit {
            return Ok(true);
        }
        let line = record.strip_suffix(b"\n").map_or(record.as_slice(), |line| {
            line.strip_suffix(b"\r").unwrap_or(line)
        });
        if let Some(commit) = parse_commit(line, &mut lanes, &mut reserved_tip) {
            if skipped < offset {
                skipped += 1;
                continue;
            }
            batch.push(commit);
            sent += 1;
        }

        if batch.len() == COMMIT_BATCH_SIZE || sent == limit {
            deliver(batch)?;
            batch = Vec::with_capacity(COMMIT_BATCH_SIZE);
        }
    }

    if !batch.is_empty() {
        deliver(batch)?;
    }

    let status = child.0.wait().map_err(|error| error.to_string())?;
    if status.success() {
        Ok(false)
    } else {
        Err("git log failed.".to_string())
    }
}

// Only ever compared against the previous fingerprint from the same run, so a process-local hash is enough.
fn fingerprint(values: &[&[u8]]) -> String {
    let mut hasher = DefaultHasher::new();
    for value in values {
        value.hash(&mut hasher);
    }
    hasher.finish().to_string()
}

// show-ref exits non-zero on a repository with no refs, and symbolic-ref does the same on a detached HEAD.
#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn repository_fingerprint(repo_path: String) -> String {
    let refs = git_output_bytes(&repo_path, &["--no-optional-locks", "show-ref", "--head"])
        .unwrap_or_default();
    let head = git_output_bytes(&repo_path, &["symbolic-ref", "--quiet", "HEAD"])
        .unwrap_or_default();
    let upstreams = git_output_bytes(&repo_path, &["for-each-ref", "--format=%(refname)%00%(upstream)", "refs/heads"])
        .unwrap_or_default();
    let default_branch = default_branch_override(&repo_path).unwrap_or_default();
    let mut extra_revisions = graph_extra_revisions(&repo_path);
    extra_revisions.sort_unstable();
    fingerprint(&[
        &refs,
        &head,
        &upstreams,
        default_branch.as_bytes(),
        extra_revisions.join("\n").as_bytes(),
    ])
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitDetails {
    author_name: String,
    author_email: String,
    author_date: String,
    committer_name: String,
    committer_email: String,
    committer_date: String,
    body: String,
}

fn parse_commit_details(output: &str) -> Option<CommitDetails> {
    let mut fields = output.splitn(7, '\0');
    Some(CommitDetails {
        author_name: fields.next()?.to_string(),
        author_email: fields.next()?.to_string(),
        author_date: fields.next()?.to_string(),
        committer_name: fields.next()?.to_string(),
        committer_email: fields.next()?.to_string(),
        committer_date: fields.next()?.to_string(),
        body: fields.next()?.trim_end().to_string(),
    })
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn commit_details(repo_path: String, hash: String) -> Result<CommitDetails, String> {
    let sha = resolve_commit(&repo_path, &hash)?;
    let output = git_display_text(
        &repo_path,
        &["show", "--no-patch", "--no-show-signature", "--encoding=UTF-8", "--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%b", &sha],
    )?;
    parse_commit_details(&output).ok_or_else(|| format!("Could not read {hash}."))
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommitSummary {
    hash: String,
    subject: String,
    author: String,
    date: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct RefDivergence {
    ahead: Vec<CommitSummary>,
    behind: Vec<CommitSummary>,
    ahead_total: u32,
    behind_total: u32,
}

fn parse_commit_summaries(output: &str) -> Vec<CommitSummary> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.splitn(4, '\0');
            Some(CommitSummary {
                hash: fields.next()?.to_string(),
                subject: fields.next()?.to_string(),
                author: fields.next()?.to_string(),
                date: fields.next()?.trim_end().to_string(),
            })
        })
        .collect()
}

fn parse_divergence_counts(output: &str) -> Option<(u32, u32)> {
    let mut counts = output.split_whitespace();
    Some((counts.next()?.parse().ok()?, counts.next()?.parse().ok()?))
}

fn divergence_commits(repo_path: &str, range: &str) -> Result<Vec<CommitSummary>, String> {
    let output = git_display_text(
        repo_path,
        &[
            "log",
            "--encoding=UTF-8",
            "--format=%H%x00%s%x00%an%x00%cI",
            "--max-count=100",
            range,
        ],
    )?;
    Ok(parse_commit_summaries(&output))
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn ref_divergence(repo_path: String, reference: String, against: String) -> Result<RefDivergence, String> {
    let reference_sha = resolve_commit(&repo_path, &reference)?;
    let against_sha = resolve_commit(&repo_path, &against)?;
    let symmetric_range = format!("{against_sha}...{reference_sha}");
    let counts = git_output_allow_empty(&repo_path, &["rev-list", "--left-right", "--count", &symmetric_range])?;
    let (behind_total, ahead_total) = parse_divergence_counts(&counts)
        .ok_or_else(|| "Could not count ref divergence.".to_string())?;
    let ahead_range = format!("{against_sha}..{reference_sha}");
    let behind_range = format!("{reference_sha}..{against_sha}");

    Ok(RefDivergence {
        ahead: divergence_commits(&repo_path, &ahead_range)?,
        behind: divergence_commits(&repo_path, &behind_range)?,
        ahead_total,
        behind_total,
    })
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct TagDetails {
    tagger: String,
    tagger_email: String,
    date: String,
    subject: String,
    body: String,
}

fn parse_tag_details(output: &str) -> Option<TagDetails> {
    let mut fields = output.splitn(6, '\0');
    if fields.next()? != "tag" {
        return None;
    }
    let tagger = fields.next()?.to_string();
    let tagger_email = fields.next()?.to_string();
    // Plain taggeremail is used for the Git 2.24 version floor and includes angle brackets.
    let tagger_email = tagger_email.strip_prefix('<').and_then(|email| email.strip_suffix('>')).unwrap_or(&tagger_email).to_string();
    Some(TagDetails {
        tagger,
        tagger_email,
        date: fields.next()?.to_string(),
        subject: fields.next()?.to_string(),
        body: fields.next()?.to_string(),
    })
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn tag_details(repo_path: String, tag: String) -> Result<Option<TagDetails>, String> {
    let reference = format!("refs/tags/{tag}");
    let output = git_display_text(
        &repo_path,
        &[
            "for-each-ref",
            "--format=%(objecttype)%00%(taggername)%00%(taggeremail)%00%(taggerdate:iso-strict)%00%(contents:subject)%00%(contents:body)",
            &reference,
        ],
    )?;
    Ok(parse_tag_details(&output))
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) enum CommitGraphEvent {
    Batch(Vec<CommitTuple>),
    Done(GraphWindowComplete),
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct GraphWindowComplete {
    pub(crate) has_more: bool,
}

#[git_nav_macros::ipc_command(crate::server::GraphPageArgs)]
#[tauri::command]
pub(crate) async fn stream_commit_graph(
    repo_path: String,
    on_batch: Channel<CommitGraphEvent>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        walk_commit_graph(&repo_path, |batch| {
            on_batch
                .send(CommitGraphEvent::Batch(batch))
                .map_err(|error| error.to_string())
        })?;
        on_batch
            .send(CommitGraphEvent::Done(GraphWindowComplete { has_more: false }))
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

// Lane 0 belongs to the default branch, and a local branch that is only ahead of its remote is the same
// line of history, so the reservation starts at whichever of the two can reach the other.
fn reserved_lane_tip(repo_path: &str) -> Option<String> {
    let primary = primary_revision(repo_path).ok()?;
    let primary_sha = resolve_commit(repo_path, &primary).ok()?;
    if !primary.starts_with("refs/remotes/") {
        return Some(primary_sha);
    }
    let local = primary_local_branch(repo_path, &primary);
    let Ok(local_sha) = resolve_commit(repo_path, &format!("refs/heads/{local}")) else {
        return Some(primary_sha);
    };
    Some(if is_ancestor(repo_path, &primary_sha, &local_sha) {
        local_sha
    } else {
        primary_sha
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs, path::Path};
    use crate::git::{git_result, git_result_with_stdin};
    use crate::stash::stash_list;
    use crate::test_support::{remove_scratch_repository, scratch_repository};

    #[test]
    fn reads_history_details_and_divergence_with_invalid_utf8() {
        let (path, run) = scratch_repository("graph-invalid-utf8");
        run(&["config", "i18n.logOutputEncoding", "ISO-8859-1"]);
        run(&["commit", "--quiet", "--allow-empty", "-m", "older café"]);
        let parent = resolve_commit(&path, "HEAD").unwrap();
        let tree = git_output_allow_empty(&path, &["rev-parse", "HEAD^{tree}"]).unwrap();
        let mut raw_commit = format!("tree {}\nparent {parent}\n", tree.trim()).into_bytes();
        raw_commit.extend_from_slice(
            b"author Invalid \xff <tests@example.com> 1700000000 +0000\n\
              committer Tests <tests@example.com> 1700000000 +0000\n\n\
              subject \xfe\n\n\
              body \xff\n",
        );
        let output = git_result_with_stdin(
            &path,
            &["hash-object", "-w", "-t", "commit", "--stdin"],
            &raw_commit,
        )
        .unwrap();
        assert!(output.status.success());
        let hash = std::str::from_utf8(&output.stdout).unwrap().trim();
        run(&["update-ref", "HEAD", hash]);
        let worktree = crate::working_tree::working_tree(path.clone()).unwrap();
        fs::write(Path::new(&path).join("stash.txt"), "stash me\n").unwrap();
        run(&["stash", "push", "--quiet", "--include-untracked"]);
        let stashes = stash_list(path.clone()).unwrap();
        run(&["commit", "--quiet", "--allow-empty", "-m", "newer"]);

        let mut commits = Vec::new();
        let has_more = walk_commit_graph_page(&path, 0, 3, |batch| {
            commits.extend(batch);
            Ok(())
        }).unwrap();
        let details = commit_details(path.clone(), hash.to_string());
        let divergence = ref_divergence(path.clone(), hash.to_string(), parent.clone());
        remove_scratch_repository(&path);

        assert!(!has_more);
        assert_eq!(commits.len(), 3);
        assert_eq!(serde_json::to_value(&commits[0]).unwrap()[5], "newer");
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[0], hash);
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[1], serde_json::json!([parent]));
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[2], "Invalid \u{fffd}");
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[5], "subject \u{fffd}");
        assert_eq!(serde_json::to_value(&commits[2]).unwrap()[5], "older café");

        let details = details.unwrap();
        assert_eq!(details.author_name, "Invalid \u{fffd}");
        assert_eq!(details.body, "body \u{fffd}");
        let divergence = divergence.unwrap();
        assert_eq!((divergence.ahead_total, divergence.behind_total), (1, 0));
        assert_eq!(divergence.ahead[0].hash, hash);
        assert_eq!(divergence.ahead[0].author, "Invalid \u{fffd}");
        assert_eq!(divergence.ahead[0].subject, "subject \u{fffd}");
        assert_eq!(serde_json::to_value(worktree).unwrap()["headMessage"], "subject \u{fffd}\n\nbody \u{fffd}");
        assert_eq!(stashes.len(), 1);
        assert!(stashes[0].message.ends_with("subject \u{fffd}"));
    }

    #[test]
    fn keeps_valid_decorations_beside_invalid_ref_names() {
        assert_eq!(
            commit_decorations(b"HEAD -> refs/heads/main, tag: refs/tags/bad\xff, refs/heads/has,comma"),
            ["HEAD -> refs/heads/main", "refs/heads/has,comma"]
        );
    }

    #[test]
    fn reads_the_people_and_body_of_a_commit() {
        let details = parse_commit_details(concat!(
            "Ada\u{1f}\0ada@example.com\02026-01-01T00:00:00+00:00\0",
            "Bob\u{1f}\0bob@example.com\02026-01-02T00:00:00+00:00\0",
            "body with \u{1f} inside\n",
        ))
        .unwrap();

        assert_eq!(details.author_name, "Ada\u{1f}");
        assert_eq!(details.committer_email, "bob@example.com");
        assert_eq!(details.body, "body with \u{1f} inside");
    }

    #[test]
    fn reads_commit_summaries_and_divergence_counts() {
        let commits = parse_commit_summaries(concat!(
            "abc\0first \u{1f} subject\0Ada\0" ,
            "2026-01-01T00:00:00+00:00\n",
        ));
        let counts = parse_divergence_counts("3\t2\n");

        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].hash, "abc");
        assert_eq!(commits[0].subject, "first \u{1f} subject");
        assert_eq!(commits[0].author, "Ada");
        assert_eq!(commits[0].date, "2026-01-01T00:00:00+00:00");
        assert_eq!(counts, Some((3, 2)));
    }

    #[test]
    fn reads_bracketed_tagger_email() {
        let details = parse_tag_details(
            "tag\0Ada\0<ada@example.com>\02026-01-01T00:00:00+00:00\0subject\0body",
        )
        .unwrap();

        assert_eq!(details.tagger_email, "ada@example.com");
    }

    #[test]
    fn reads_divergence_between_refs() {
        let (path, run) = scratch_repository("ref-divergence");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["branch", "feature"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "main ahead"]);
        run(&["checkout", "--quiet", "feature"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "feature ahead one"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "feature ahead two"]);
        run(&["branch", "--set-upstream-to", "main", "feature"]);

        let divergence = ref_divergence(path.clone(), "feature".to_string(), "feature@{upstream}".to_string()).unwrap();
        remove_scratch_repository(&path);

        assert_eq!((divergence.ahead_total, divergence.behind_total), (2, 1));
        assert_eq!(divergence.ahead.iter().map(|commit| commit.subject.as_str()).collect::<Vec<_>>(), ["feature ahead two", "feature ahead one"]);
        assert_eq!(divergence.behind[0].subject, "main ahead");
    }

    #[test]
    fn reads_annotated_tag_details() {
        let (path, run) = scratch_repository("tag-details");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["tag", "--annotate", "release", "--message", "release subject", "--message", "release body"]);
        run(&["tag", "lightweight"]);
        let head = resolve_commit(&path, "HEAD").unwrap();
        let mut raw_tag = format!("object {head}\ntype commit\ntag legacy\n").into_bytes();
        raw_tag.extend_from_slice(b"tagger Tests <tests@example.com> 1700000000 +0000\n\nlegacy \xff\n\nbody \xfe\n");
        let output = git_result_with_stdin(&path, &["hash-object", "-w", "-t", "tag", "--stdin"], &raw_tag).unwrap();
        assert!(output.status.success());
        run(&["update-ref", "refs/tags/legacy", std::str::from_utf8(&output.stdout).unwrap().trim()]);

        let details = tag_details(path.clone(), "release".to_string()).unwrap().unwrap();
        let lightweight = tag_details(path.clone(), "lightweight".to_string()).unwrap();
        let legacy = tag_details(path.clone(), "legacy".to_string()).unwrap().unwrap();
        remove_scratch_repository(&path);

        assert_eq!(details.tagger, "Tests");
        assert_eq!(details.tagger_email, "tests@example.com");
        assert_eq!(details.subject, "release subject");
        assert_eq!(details.body, "release body\n\n");
        assert!(lightweight.is_none());
        assert_eq!(legacy.subject, "legacy \u{fffd}");
        assert_eq!(legacy.body, "body \u{fffd}\n\n");
    }

    #[test]
    fn derives_avatar_urls_from_author_emails() {
        assert_eq!(
            avatar_url(b"1234+ada@users.noreply.github.com").as_deref(),
            Some("https://avatars.githubusercontent.com/u/1234?s=48"),
        );
        assert_eq!(
            avatar_url(b" MyEmailAddress@example.com ").as_deref(),
            Some("https://gravatar.com/avatar/84059b07d4be67b806386c0aad8070a23f18836bbaae342275dc0a83414c32ee?s=48&d=404"),
        );
        assert_eq!(
            avatar_url(b"ada@users.noreply.github.com").as_deref(),
            Some("https://gravatar.com/avatar/c835ed8c366bd5ef7c13e641f13145a79fa49eb98f90736b6f0a2c8c2da2548f?s=48&d=404"),
        );
        assert_eq!(avatar_url(b""), None);
    }

    #[test]
    fn assigns_a_lane_and_reuses_it_for_the_first_parent() {
        let mut lanes = Vec::new();
        let commit =
            parse_commit(b"a\0b\0Ada\02026-01-01T00:00:00+00:00\0\0first\0ada@example.com", &mut lanes, &mut None).unwrap();

        assert_eq!(serde_json::to_value(&commit).unwrap()[6], 0);
        assert_eq!(serde_json::to_value(&commit).unwrap()[7], serde_json::json!([0]));
        assert_eq!(lanes, vec![Some("b".to_string())]);
    }

    #[test]
    fn assigns_additional_parents_to_separate_lanes() {
        let mut lanes = Vec::new();
        let commit = parse_commit(
            b"a\0b c\0Ada\02026-01-01T00:00:00+00:00\0\0merge\0ada@example.com",
            &mut lanes,
            &mut None,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&commit).unwrap()[6], 0);
        assert_eq!(serde_json::to_value(&commit).unwrap()[7], serde_json::json!([0, 1]));
        assert_eq!(serde_json::to_value(&commit).unwrap()[9], serde_json::json!([]));
        assert_eq!(serde_json::to_value(&commit).unwrap()[10], serde_json::json!([true, true]));
        assert_eq!(lanes, vec![Some("b".to_string()), Some("c".to_string())]);
    }

    #[test]
    fn frees_root_lanes() {
        let mut lanes = vec![Some("a".to_string())];
        let commit =
            parse_commit(b"a\0\0Ada\02026-01-01T00:00:00+00:00\0\0root\0ada@example.com", &mut lanes, &mut None).unwrap();

        assert_eq!(serde_json::to_value(&commit).unwrap()[8], 0);
        assert_eq!(serde_json::to_value(&commit).unwrap()[9], serde_json::json!([0]));
        assert_eq!(serde_json::to_value(&commit).unwrap()[10], serde_json::json!([]));
        assert!(lanes.is_empty());
    }

    #[test]
    fn frees_duplicate_lanes_after_a_commit_is_seen() {
        let mut lanes = vec![Some("a".to_string()), Some("a".to_string())];
        parse_commit(b"a\0b\0Ada\02026-01-01T00:00:00+00:00\0\0commit\0ada@example.com", &mut lanes, &mut None).unwrap();

        assert_eq!(lanes, vec![Some("b".to_string())]);
    }

    #[test]
    fn reserves_the_first_lane_for_the_default_branch_tip() {
        let mut lanes = Vec::new();
        let mut reserved_tip = Some("main".to_string());

        let feature = parse_commit(
            b"feature\0feature-parent\0Ada\02026-01-01T00:00:00+00:00\0\0feature\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&feature).unwrap()[6], 1);
        assert_eq!(serde_json::to_value(&feature).unwrap()[7], serde_json::json!([1]));
        assert_eq!(serde_json::to_value(&feature).unwrap()[8], 2);
        assert_eq!(serde_json::to_value(&feature).unwrap()[10], serde_json::json!([false, true]));

        let tip = parse_commit(
            b"main\0main-parent\0Ada\02026-01-01T00:00:00+00:00\0\0tip\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&tip).unwrap()[6], 0);
        assert_eq!(serde_json::to_value(&tip).unwrap()[7], serde_json::json!([0]));
        assert_eq!(serde_json::to_value(&tip).unwrap()[9], serde_json::json!([]));
        assert_eq!(reserved_tip, None);
        assert_eq!(
            lanes,
            vec![Some("main-parent".to_string()), Some("feature-parent".to_string())]
        );
    }

    #[test]
    fn moves_the_default_branch_tip_out_of_the_lane_waiting_for_it() {
        let mut lanes = Vec::new();
        let mut reserved_tip = Some("main".to_string());
        parse_commit(
            b"feature\0main\0Ada\02026-01-01T00:00:00+00:00\0\0feature\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        let tip = parse_commit(
            b"main\0main-parent\0Ada\02026-01-01T00:00:00+00:00\0\0tip\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&tip).unwrap()[6], 0);
        assert_eq!(serde_json::to_value(&tip).unwrap()[9], serde_json::json!([1]));
        assert_eq!(lanes, vec![Some("main-parent".to_string())]);
    }

    #[test]
    fn keeps_the_first_lane_empty_while_the_default_branch_tip_is_missing() {
        let mut lanes = Vec::new();
        let mut reserved_tip = Some("main".to_string());

        let root = parse_commit(
            b"feature\0\0Ada\02026-01-01T00:00:00+00:00\0\0root\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&root).unwrap()[6], 1);
        assert_eq!(serde_json::to_value(&root).unwrap()[10], serde_json::json!([]));
        assert_eq!(reserved_tip.as_deref(), Some("main"));
        assert!(lanes.is_empty());
    }

    #[test]
    fn uses_the_first_lane_without_a_default_branch_tip() {
        let mut lanes = Vec::new();
        let mut reserved_tip = None;

        let commit = parse_commit(
            b"feature\0feature-parent\0Ada\02026-01-01T00:00:00+00:00\0\0feature\0ada@example.com",
            &mut lanes,
            &mut reserved_tip,
        )
        .unwrap();

        assert_eq!(serde_json::to_value(&commit).unwrap()[6], 0);
        assert_eq!(serde_json::to_value(&commit).unwrap()[8], 1);
        assert_eq!(lanes, vec![Some("feature-parent".to_string())]);
    }

    #[test]
    fn changes_the_fingerprint_for_refs_and_upstream_changes() {
        let path = env::temp_dir()
            .join(format!("git-nav-fingerprint-{}", std::process::id()))
            .to_string_lossy()
            .into_owned();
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
        write("tracked.txt", "base\n");
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "base"]);

        let initial = repository_fingerprint(path.clone());
        let repeated = repository_fingerprint(path.clone());
        write("tracked.txt", "changed\n");
        let edited = repository_fingerprint(path.clone());
        run(&["commit", "--quiet", "--all", "--message", "change"]);
        let committed = repository_fingerprint(path.clone());
        run(&["branch", "feature"]);
        let branched = repository_fingerprint(path.clone());
        run(&["checkout", "--quiet", "feature"]);
        let checked_out = repository_fingerprint(path.clone());
        run(&["branch", "--set-upstream-to=main", "feature"]);
        let tracking_main = repository_fingerprint(path.clone());
        run(&["remote", "add", "origin", "."]);
        run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        let before_upstream_change = repository_fingerprint(path.clone());
        run(&["branch", "--set-upstream-to=origin/main", "feature"]);
        let after_upstream_change = repository_fingerprint(path.clone());
        run(&["checkout", "--quiet", "main"]);
        let before_deletion = repository_fingerprint(path.clone());
        run(&["branch", "--delete", "feature"]);
        let after_deletion = repository_fingerprint(path.clone());
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(initial, repeated);
        assert_eq!(initial, edited);
        assert_ne!(initial, committed);
        assert_ne!(committed, branched);
        // The branch points at the commit HEAD already sat on, so only the symbolic ref moved.
        assert_ne!(branched, checked_out);
        assert_ne!(checked_out, tracking_main);
        assert_ne!(before_upstream_change, after_upstream_change);
        assert_ne!(before_deletion, after_deletion);
    }

    #[test]
    fn streams_a_bounded_commit_graph_window() {
        let (path, run) = scratch_repository("graph-window");
        run(&["commit", "--quiet", "--allow-empty", "--message", "first"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "second"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "third"]);

        let mut batches = Vec::new();
        let has_more = walk_commit_graph_page(&path, 1, 1, |batch| {
            batches.push(batch);
            Ok(())
        })
        .unwrap();
        let subjects = batches
            .into_iter()
            .flatten()
            .map(|commit| serde_json::to_value(&commit).unwrap()[5].as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        remove_scratch_repository(&path);

        assert_eq!(subjects, ["second"]);
        assert!(has_more);
    }

    #[test]
    fn detects_ref_changes_with_an_invalid_utf8_branch_name() {
        let (path, run) = scratch_repository("graph-invalid-ref");
        run(&["commit", "--quiet", "--allow-empty", "-m", "older"]);
        let parent = resolve_commit(&path, "HEAD").unwrap();
        run(&["commit", "--quiet", "--allow-empty", "-m", "newer"]);
        let head = resolve_commit(&path, "HEAD").unwrap();
        run(&["branch", "moving", &parent]);
        run(&["pack-refs", "--all"]);
        let packed_refs = Path::new(&path).join(".git/packed-refs");
        let mut packed = fs::read(&packed_refs).unwrap();
        packed.extend_from_slice(head.as_bytes());
        packed.extend_from_slice(b" refs/heads/z-invalid-\xff\n");
        fs::write(packed_refs, packed).unwrap();

        let mut cleanup_options = crate::cleanup::CleanupOptions {
            delete_merged_pull_request_branches: false,
            delete_merged_branches: false,
            delete_squash_merged_branches: false,
            include_remote_branches: false,
        };
        let (_, _, fast_forward) = crate::fast_forward::fast_forward_candidates(&path, &cleanup_options, None).unwrap();
        assert_eq!(fast_forward.iter().map(|candidate| candidate.branch.as_str()).collect::<Vec<_>>(), ["moving"]);
        cleanup_options.delete_merged_branches = true;
        let cleanup = crate::cleanup::cleanup_candidates(&path, &cleanup_options, None).unwrap();
        assert_eq!(cleanup.iter().map(|candidate| candidate.branch.as_str()).collect::<Vec<_>>(), ["moving"]);

        let before = repository_fingerprint(path.clone());
        run(&["branch", "--force", "moving", &head]);
        let after = repository_fingerprint(path.clone());
        let refs = crate::git::ref_shas(&path).unwrap();
        let sync = serde_json::to_value(crate::worktrees::branch_sync(path.clone()).unwrap()).unwrap();
        remove_scratch_repository(&path);

        assert_ne!(before, after);
        assert_eq!(refs.len(), 3);
        assert_eq!(refs[b"refs/heads/moving".as_slice()], head);
        assert_eq!(refs[b"refs/heads/z-invalid-\xff".as_slice()], head);
        assert_eq!(sync.as_array().unwrap().len(), 2);
    }

    #[test]
    fn walks_history_without_stash_or_notes_commits() {
        let (path, run) = scratch_repository("graph-revisions");
        run(&["commit", "--quiet", "--allow-empty", "--message", "first"]);
        fs::write(format!("{path}/work.txt"), "one").unwrap();
        run(&["add", "work.txt"]);
        run(&["stash", "push", "--quiet", "--message", "set aside"]);
        run(&["notes", "add", "--message", "a note"]);

        let mut batches = Vec::new();
        walk_commit_graph(&path, |batch| {
            batches.push(batch);
            Ok(())
        })
        .unwrap();
        let subjects = batches
            .into_iter()
            .flatten()
            .map(|commit| serde_json::to_value(&commit).unwrap()[5].as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(subjects, ["first"]);
    }

    #[test]
    fn refreshes_the_graph_when_a_detached_worktree_moves() {
        let (path, run) = scratch_repository("detached-worktree");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        let detached = format!("{path}-detached");
        run(&["worktree", "add", "--quiet", "--detach", &detached, "HEAD"]);
        run(&["-C", &detached, "commit", "--quiet", "--allow-empty", "--message", "work in a detached worktree"]);

        let before = repository_fingerprint(path.clone());
        let mut subjects = Vec::new();
        walk_commit_graph(&path, |batch| {
            subjects.extend(batch.into_iter().map(|commit| commit.5));
            Ok(())
        })
        .unwrap();
        run(&["-C", &detached, "checkout", "--quiet", "--detach", "main"]);
        let after = repository_fingerprint(path.clone());
        let mut updated_subjects = Vec::new();
        walk_commit_graph(&path, |batch| {
            updated_subjects.extend(batch.into_iter().map(|commit| commit.5));
            Ok(())
        })
        .unwrap();
        let _ = fs::remove_dir_all(&detached);
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(subjects, ["work in a detached worktree", "base"]);
        assert_eq!(updated_subjects, ["base"]);
        assert_ne!(before, after);
    }

    #[test]
    fn refreshes_the_graph_when_an_older_stash_with_an_unreachable_base_is_dropped() {
        let (path, run) = scratch_repository("stash-base");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "stashed from here"]);
        fs::write(format!("{path}/work.txt"), "one").unwrap();
        run(&["add", "work.txt"]);
        run(&["stash", "push", "--quiet", "--message", "set aside"]);
        // The branch moves off the commit the stash was taken from, so only the stash still reaches it.
        run(&["reset", "--quiet", "--hard", "HEAD~1"]);
        fs::write(format!("{path}/work.txt"), "two").unwrap();
        run(&["add", "work.txt"]);
        run(&["stash", "push", "--quiet", "--message", "newer stash"]);

        let before = repository_fingerprint(path.clone());
        let entries = stash_list(path.clone()).unwrap();
        let mut subjects = Vec::new();
        walk_commit_graph(&path, |batch| {
            subjects.extend(batch.into_iter().map(|commit| commit.5));
            Ok(())
        })
        .unwrap();
        run(&["stash", "drop", "--quiet", "stash@{1}"]);
        let after = repository_fingerprint(path.clone());
        let mut updated_subjects = Vec::new();
        walk_commit_graph(&path, |batch| {
            updated_subjects.extend(batch.into_iter().map(|commit| commit.5));
            Ok(())
        })
        .unwrap();
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(entries.len(), 2);
        assert!(entries[1].base.is_some());
        assert_eq!(subjects, ["stashed from here", "base"]);
        assert_eq!(updated_subjects, ["base"]);
        assert_ne!(before, after);
    }

    #[test]
    fn reserves_lane_zero_for_the_local_branch_that_is_ahead_of_its_remote() {
        let (path, run) = scratch_repository("lane-tip");
        run(&["commit", "--quiet", "--allow-empty", "--message", "base"]);
        run(&["update-ref", "refs/remotes/origin/main", "refs/heads/main"]);
        run(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        let base = resolve_commit(&path, "refs/heads/main").unwrap();
        let synced = reserved_lane_tip(&path);

        run(&["commit", "--quiet", "--allow-empty", "--message", "ahead"]);
        let local = resolve_commit(&path, "refs/heads/main").unwrap();
        let ahead = reserved_lane_tip(&path);

        run(&["checkout", "--quiet", "-b", "other", &base]);
        run(&["commit", "--quiet", "--allow-empty", "--message", "remote side"]);
        run(&["update-ref", "refs/remotes/origin/main", "refs/heads/other"]);
        run(&["checkout", "--quiet", "main"]);
        run(&["branch", "origin/main", "refs/heads/main"]);
        let remote = resolve_commit(&path, "refs/heads/other").unwrap();
        let diverged = reserved_lane_tip(&path);
        let before_override = repository_fingerprint(path.clone());
        crate::git::set_repository_default_branch(path.clone(), Some("refs/heads/main".to_string())).unwrap();
        assert_eq!(reserved_lane_tip(&path).as_deref(), Some(local.as_str()));
        assert_ne!(repository_fingerprint(path.clone()), before_override);
        fs::remove_dir_all(&path).unwrap();

        assert_eq!(synced.as_deref(), Some(base.as_str()));
        assert_eq!(ahead.as_deref(), Some(local.as_str()));
        // Divergence is not one line of history, so the remote keeps the lane and the local branch takes its own.
        assert_eq!(diverged.as_deref(), Some(remote.as_str()));
    }
}
