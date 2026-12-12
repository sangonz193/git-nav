use serde::Serialize;
use std::collections::{HashMap, HashSet};
use crate::git::{
    WORKTREE_REF, git_display_text, git_output_bytes_allow_empty, git_result_with_stdin, ref_label, resolve_commit, worktree_path,
};
use crate::graph::{graph_revisions, parse_commit, CommitTuple};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
enum RefKind {
    Branch,
    Remote,
    Tag,
}

const REFERENCE_FORMAT: &str = "%(refname)%00%(objectname)%00%(*objectname)%00%(contents:subject)%00%(*contents:subject)%00%(creatordate:iso-strict)";

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reference {
    kind: RefKind,
    name: String,
    revision: String,
    sha: String,
    subject: String,
    date: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolvedRevision {
    sha: String,
    subject: String,
}

fn picker_commits(repo_path: &str) -> Result<Vec<CommitTuple>, String> {
    let revisions = graph_revisions(repo_path);
    let arguments: Vec<&str> = ["log"]
        .into_iter()
        .chain(revisions.iter().map(String::as_str))
        .chain([
            "--date-order",
            "--decorate=full",
            "--max-count=250",
            "--encoding=UTF-8",
            "--format=%H%x00%P%x00%an%x00%cI%x00%D%x00%s",
        ])
        .collect();
    let output = git_output_bytes_allow_empty(repo_path, &arguments)?;
    let mut lanes = Vec::new();
    Ok(output
        .split_inclusive(|&byte| byte == b'\n')
        .filter_map(|record| {
            let line = record.strip_suffix(b"\n").map_or(record, |line| {
                line.strip_suffix(b"\r").unwrap_or(line)
            });
            parse_commit(line, &mut lanes, &mut None)
        })
        .collect())
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn reference_picker_commits(repo_path: String) -> Result<Vec<CommitTuple>, String> {
    picker_commits(&repo_path)
}

fn parse_references(output: &[u8]) -> Vec<Reference> {
    output
        .split(|&byte| byte == b'\n')
        .filter_map(|line| {
            let [full_name, object, dereferenced, subject, tagged_subject, date] = line.split(|&byte| byte == 0).collect::<Vec<_>>()[..] else {
                return None;
            };
            let full_name = std::str::from_utf8(full_name).ok()?;
            let kind = if full_name.starts_with("refs/heads/") {
                RefKind::Branch
            } else if full_name.starts_with("refs/remotes/") {
                RefKind::Remote
            } else {
                RefKind::Tag
            };
            // A remote's HEAD only points at one of its branches, which is already listed on its own.
            if kind == RefKind::Remote && full_name.ends_with("/HEAD") {
                return None;
            }
            // An annotated tag names the tag object, and the commit it carries is behind the dereference.
            let (sha, subject) = if dereferenced.is_empty() {
                (object, subject)
            } else {
                (dereferenced, tagged_subject)
            };
            Some(Reference {
                kind,
                name: ref_label(full_name).to_string(),
                revision: full_name.to_string(),
                sha: std::str::from_utf8(sha).ok()?.to_string(),
                subject: String::from_utf8_lossy(subject).into_owned(),
                date: std::str::from_utf8(date.strip_suffix(b"\r").unwrap_or(date)).ok()?.to_string(),
            })
        })
        .collect()
}

fn recode_subjects(repo_path: &str, references: &mut [Reference]) {
    // Legacy extended ASCII can also produce byte sequences that look like valid UTF-8.
    let shas: HashSet<_> = references.iter()
        .filter(|reference| !reference.subject.is_ascii())
        .map(|reference| reference.sha.as_str())
        .collect();
    if shas.is_empty() {
        return;
    }
    let input = shas.into_iter().collect::<Vec<_>>().join("\n");
    let arguments = ["log", "--no-walk", "--no-notes", "--no-show-signature", "--encoding=UTF-8", "--format=%H%x00%s", "-z", "--stdin"];
    let Ok(output) = git_result_with_stdin(repo_path, &arguments, input.as_bytes()) else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let mut fields = output.stdout.split(|&byte| byte == 0);
    let mut subjects = HashMap::new();
    while let (Some(sha), Some(subject)) = (fields.next(), fields.next()) {
        subjects.insert(sha, String::from_utf8_lossy(subject));
    }
    for reference in references {
        if let Some(subject) = subjects.get(reference.sha.as_bytes()) {
            reference.subject = subject.to_string();
        }
    }
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn repository_references(repo_path: String) -> Result<Vec<Reference>, String> {
    let output = git_output_bytes_allow_empty(
        &repo_path,
        &[
            "for-each-ref",
            "--sort=-creatordate",
            &format!("--format={REFERENCE_FORMAT}"),
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    let mut references = parse_references(&output);
    recode_subjects(&repo_path, &mut references);
    Ok(references)
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn resolve_revision(repo_path: String, revision: String) -> Result<ResolvedRevision, String> {
    if revision == WORKTREE_REF {
        worktree_path(&repo_path)?;
        return Ok(ResolvedRevision { sha: String::new(), subject: String::new() });
    }
    let sha = resolve_commit(&repo_path, &revision)?;
    let subject = git_display_text(&repo_path, &["log", "-1", "--encoding=UTF-8", "--format=%s", &sha])?;
    Ok(ResolvedRevision { sha, subject: subject.trim().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{git_output_allow_empty, git_result_with_stdin};
    use crate::test_support::{remove_scratch_repository, scratch_repository};
    use std::fs;

    #[test]
    fn reads_picker_and_references_with_invalid_utf8() {
        let (path, run) = scratch_repository("picker-invalid-utf8");
        run(&["config", "i18n.commitEncoding", "UTF-8"]);
        run(&["config", "i18n.logOutputEncoding", "ISO-8859-1"]);
        run(&["commit", "--quiet", "--allow-empty", "-m", "older café"]);
        let parent = resolve_commit(&path, "HEAD").unwrap();
        let tree = git_output_allow_empty(&path, &["rev-parse", "HEAD^{tree}"]).unwrap();
        let mut raw_commit = format!("tree {}\nparent {parent}\n", tree.trim()).into_bytes();
        raw_commit.extend_from_slice(
            b"author Invalid \xff <tests@example.com> 1700000000 +0000\n\
              committer Tests <tests@example.com> 1700000000 +0000\n\n\
              subject \xfe\n",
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
        run(&["branch", "malformed", hash]);
        run(&["commit", "--quiet", "--allow-empty", "-m", "newer"]);

        let commits = reference_picker_commits(path.clone());
        let resolved = resolve_revision(path.clone(), "refs/heads/malformed".to_string());
        for (name, message) in [("legacy", &b"caf\xe9\n"[..]), ("looks-utf8", &b"caf\xc3\xa9\n"[..])] {
            let output = git_result_with_stdin(
                &path,
                &["-c", "i18n.commitEncoding=ISO-8859-1", "commit-tree", tree.trim(), "-F", "-"],
                message,
            ).unwrap();
            assert!(output.status.success());
            let sha = std::str::from_utf8(&output.stdout).unwrap().trim();
            run(&["branch", name, sha]);
        }
        run(&["tag", "-a", "legacy-tag", "legacy", "-m", "tag annotation"]);
        let references = repository_references(path.clone());
        remove_scratch_repository(&path);
        let commits = commits.unwrap();

        assert_eq!(commits.len(), 3);
        assert_eq!(serde_json::to_value(&commits[0]).unwrap()[5], "newer");
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[0], hash);
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[2], "Invalid \u{fffd}");
        assert_eq!(serde_json::to_value(&commits[1]).unwrap()[5], "subject \u{fffd}");
        assert_eq!(serde_json::to_value(&commits[2]).unwrap()[5], "older café");

        let references = references.unwrap();
        assert_eq!(references.len(), 5);
        let malformed = references.iter().find(|reference| reference.name == "malformed").unwrap();
        assert_eq!(malformed.revision, "refs/heads/malformed");
        assert_eq!(malformed.sha, hash);
        assert_eq!(malformed.subject, "subject \u{fffd}");
        let reference = |name| references.iter().find(|reference| reference.name == name).unwrap();
        assert_eq!(reference("legacy").subject, "café");
        assert_eq!(reference("legacy-tag").subject, "café");
        assert_eq!(reference("legacy-tag").sha, reference("legacy").sha);
        assert_eq!(reference("looks-utf8").subject, "cafÃ©");
        assert_eq!(reference("main").subject, "newer");
        let resolved = resolved.unwrap();
        assert_eq!(resolved.sha, hash);
        assert_eq!(resolved.subject, "subject \u{fffd}");
    }

    #[test]
    fn reads_annotated_tags_through_their_dereference_and_drops_remote_heads() {
        let references = parse_references(
            b"refs/heads/v1\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00\n\
              refs/remotes/origin/HEAD\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00\n\
              refs/heads/bad\xff\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00\n\
              refs/remotes/origin/main\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00\r\n\
              refs/tags/v1\0tag-sha\0commit-sha\0Tag message\0Tagged commit\02026-08-28T12:00:00+00:00"
        );

        let described: Vec<_> = references
            .iter()
            .map(|reference| (reference.kind, reference.name.as_str(), reference.revision.as_str(), reference.sha.as_str(), reference.subject.as_str()))
            .collect();
        assert_eq!(serde_json::to_value(&references[1]).unwrap()["kind"], "remote");
        assert_eq!(
            described,
            vec![
                (RefKind::Branch, "v1", "refs/heads/v1", "branch-sha", "Ship it"),
                (RefKind::Remote, "origin/main", "refs/remotes/origin/main", "branch-sha", "Ship it"),
                (RefKind::Tag, "v1", "refs/tags/v1", "commit-sha", "Tagged commit"),
            ]
        );
    }

    #[test]
    fn resolves_the_worktree_without_a_commit_only_for_a_repository() {
        let (path, _run) = scratch_repository("resolve-worktree");
        let non_repository = format!("{path}-not-repository");
        let _ = fs::remove_dir_all(&non_repository);
        fs::create_dir_all(&non_repository).unwrap();

        let resolved = resolve_revision(path.clone(), WORKTREE_REF.to_string()).unwrap();

        assert!(resolved.sha.is_empty());
        assert!(resolved.subject.is_empty());
        assert!(resolve_revision(non_repository.clone(), WORKTREE_REF.to_string()).is_err());
        remove_scratch_repository(&non_repository);
        remove_scratch_repository(&path);
    }
}
