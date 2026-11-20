use serde::Serialize;
use crate::git::{
    WORKTREE_REF, git_output_allow_empty, git_output_bytes_allow_empty, ref_label, resolve_commit, worktree_path,
};
use crate::graph::{graph_revisions, parse_commit};

const REFERENCE_FORMAT: &str = "%(refname)%00%(objectname)%00%(*objectname)%00%(contents:subject)%00%(*contents:subject)%00%(creatordate:iso-strict)";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reference {
    kind: String,
    name: String,
    revision: String,
    sha: String,
    subject: String,
    date: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolvedRevision {
    sha: String,
    subject: String,
}

fn picker_commits(repo_path: &str) -> Result<Vec<Vec<serde_json::Value>>, String> {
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
pub(crate) fn reference_picker_commits(repo_path: String) -> Result<Vec<Vec<serde_json::Value>>, String> {
    picker_commits(&repo_path)
}

fn parse_references(output: &str) -> Vec<Reference> {
    output
        .lines()
        .filter_map(|line| {
            let [full_name, object, dereferenced, subject, tagged_subject, date] = line.split('\0').collect::<Vec<_>>()[..] else {
                return None;
            };
            let kind = if full_name.starts_with("refs/heads/") {
                "branch"
            } else if full_name.starts_with("refs/remotes/") {
                "remote"
            } else {
                "tag"
            };
            // A remote's HEAD only points at one of its branches, which is already listed on its own.
            if kind == "remote" && full_name.ends_with("/HEAD") {
                return None;
            }
            // An annotated tag names the tag object, and the commit it carries is behind the dereference.
            let (sha, subject) = if dereferenced.is_empty() {
                (object, subject)
            } else {
                (dereferenced, tagged_subject)
            };
            Some(Reference {
                kind: kind.to_string(),
                name: ref_label(full_name).to_string(),
                revision: full_name.to_string(),
                sha: sha.to_string(),
                subject: subject.to_string(),
                date: date.to_string(),
            })
        })
        .collect()
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn repository_references(repo_path: String) -> Result<Vec<Reference>, String> {
    let output = git_output_allow_empty(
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
    Ok(parse_references(&output))
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn resolve_revision(repo_path: String, revision: String) -> Result<ResolvedRevision, String> {
    if revision == WORKTREE_REF {
        worktree_path(&repo_path)?;
        return Ok(ResolvedRevision { sha: String::new(), subject: String::new() });
    }
    let sha = resolve_commit(&repo_path, &revision)?;
    let subject = git_output_allow_empty(&repo_path, &["log", "-1", "--format=%s", &sha])?;
    Ok(ResolvedRevision { sha, subject: subject.trim().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::git_result_with_stdin;
    use crate::test_support::{remove_scratch_repository, scratch_repository};
    use std::fs;

    #[test]
    fn picker_keeps_commits_around_invalid_utf8() {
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
        run(&["commit", "--quiet", "--allow-empty", "-m", "newer"]);

        let commits = reference_picker_commits(path.clone());
        remove_scratch_repository(&path);
        let commits = commits.unwrap();

        assert_eq!(commits.len(), 3);
        assert_eq!(commits[0][5], "newer");
        assert_eq!(commits[1][0], hash);
        assert_eq!(commits[1][2], "Invalid \u{fffd}");
        assert_eq!(commits[1][5], "subject \u{fffd}");
        assert_eq!(commits[2][5], "older café");
    }

    #[test]
    fn reads_annotated_tags_through_their_dereference_and_drops_remote_heads() {
        let references = parse_references(&[
            "refs/heads/v1\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00",
            "refs/remotes/origin/HEAD\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00",
            "refs/remotes/origin/main\0branch-sha\0\0Ship it\0\02026-08-29T12:00:00+00:00",
            "refs/tags/v1\0tag-sha\0commit-sha\0Tag message\0Tagged commit\02026-08-28T12:00:00+00:00",
        ]
        .join("\n"));

        let described: Vec<_> = references
            .iter()
            .map(|reference| (reference.kind.as_str(), reference.name.as_str(), reference.revision.as_str(), reference.sha.as_str(), reference.subject.as_str()))
            .collect();
        assert_eq!(
            described,
            vec![
                ("branch", "v1", "refs/heads/v1", "branch-sha", "Ship it"),
                ("remote", "origin/main", "refs/remotes/origin/main", "branch-sha", "Ship it"),
                ("tag", "v1", "refs/tags/v1", "commit-sha", "Tagged commit"),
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
