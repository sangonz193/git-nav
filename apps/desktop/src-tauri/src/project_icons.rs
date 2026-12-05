use std::{collections::HashMap, sync::Mutex};

use crate::git::{git_output, git_output_bytes};
use crate::images::{mint, ImageSource};

// Best first: names meant as a square mark for small sizes come before logos, which are often wordmarks.
const NAMES: [(&str, &str); 9] = [
    ("icon.svg", "image/svg+xml"),
    ("icon.png", "image/png"),
    ("favicon.svg", "image/svg+xml"),
    ("apple-touch-icon.png", "image/png"),
    ("favicon.png", "image/png"),
    ("favicon.ico", "image/x-icon"),
    ("ic_launcher.png", "image/png"),
    ("logo.svg", "image/svg+xml"),
    ("logo.png", "image/png"),
];

// Images under these belong to something other than the project itself.
const IGNORED_FOLDERS: [&str; 11] = [
    "node_modules",
    "vendor",
    "third_party",
    "test",
    "tests",
    "__tests__",
    "fixtures",
    "test-fixtures",
    "example",
    "examples",
    "templates",
];

// Icons that project generators ship, which say nothing about the project they end up in.
const TEMPLATE_ICONS: [&str; 13] = [
    "718d6fea4835ec2d246af9800eddb7ffb276240c", // create-next-app 13 to 15, favicon.ico
    "af98450595e8b8efd9e505cddc5ed705b665a4d8", // create-next-app 16, favicon.ico
    "a11777cc471a4344702741ab1c8a588998b1311a", // cra-template, favicon.ico
    "9dfc1c058cebbef8b891c5062be6f31033d7d186", // cra-template, logo.svg
    "6893eb13237060adc0c968a690149a49faa2d7d3", // create-vite and sv, favicon.svg
    "0906f9ca5ea46fa7481d645fa1fd380cba0428ad", // create-vite vanilla, favicon.svg
    "cc5dc66a3a524f4167cc097452cbe3c3883a684c", // sv, favicon.svg
    "825b9e65af7c104cfb07089bb28659393b4f2097", // create-svelte, favicon.png
    "a0b1526fc7b78680fd8d733dbc6113e1af695487", // Expo templates 49 to 54, icon.png
    "e75f697b1801871ad8cd9309b05e8ffe8c6b6d01", // Expo templates 49 to 54, favicon.png
    "7165a53c7475d846df195bc570482459d61bad67", // Expo templates 54 to 57, icon.png
    "67c777a454236bef606387cbcfade762c0d3190a", // expo-template-default 55 to 58, icon.png
    "408bd746615785760b09e6f23fa8378d3e614331", // Expo templates 54 to 58, favicon.png
];

#[derive(Clone)]
struct Icon {
    path: String,
    mime: &'static str,
}

struct Detected {
    head: String,
    icon: Option<Icon>,
}

// Listing every file is slow in a large repository, and the answer only moves with HEAD.
static DETECTED: Mutex<Option<HashMap<String, Detected>>> = Mutex::new(None);

fn with_detected<T>(apply: impl FnOnce(&mut HashMap<String, Detected>) -> T) -> T {
    let mut guard = DETECTED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    apply(guard.get_or_insert_with(HashMap::new))
}

fn ranked_candidates(tree: &[u8]) -> Vec<(usize, usize, &str, &str)> {
    let mut candidates = tree.split(|byte| *byte == 0)
        .filter_map(|entry| {
            let entry = std::str::from_utf8(entry).ok()?;
            let (meta, path) = entry.split_once('\t')?;
            let mut fields = meta.split_whitespace();
            let (mode, kind, object) = (fields.next()?, fields.next()?, fields.next()?);
            (matches!(mode, "100644" | "100755")
                && kind == "blob"
                && !TEMPLATE_ICONS.contains(&object))
                .then_some((path, object))
        })
        .filter_map(|(path, object)| {
            let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
            let rank = NAMES.iter().position(|(candidate, _)| name.eq_ignore_ascii_case(candidate))?;
            let ignored = folders
                .split('/')
                .any(|folder| IGNORED_FOLDERS.iter().any(|ignored| folder.eq_ignore_ascii_case(ignored)));
            (!ignored).then(|| (rank, path.matches('/').count(), path, object))
        })
        .collect::<Vec<_>>();
    candidates.sort_unstable();
    candidates
}

fn detect(repo_path: &str, head: &str) -> Result<Option<Icon>, String> {
    if let Some(icon) = with_detected(|detected| {
        detected.get(repo_path).filter(|entry| entry.head == head).map(|entry| entry.icon.clone())
    }) {
        return Ok(icon);
    }
    let tree = git_output_bytes(repo_path, &["ls-tree", "-r", "-z", "--full-tree", head])
        .ok_or_else(|| "Could not list the repository's files.".to_string())?;
    let icon = ranked_candidates(&tree).into_iter().find_map(|(rank, _, path, object)| {
        let size = git_output(repo_path, &["cat-file", "-s", object])?.parse::<usize>().ok()?;
        // Git LFS pointers must be smaller than 1 KiB.
        if size < 1024
            && git_output_bytes(repo_path, &["cat-file", "blob", object])?
                .starts_with(b"version https://git-lfs.github.com/spec/v1")
        {
            return None;
        }
        (size <= crate::images::IMAGE_PREVIEW_LIMIT)
            .then(|| Icon { path: path.to_string(), mime: NAMES[rank].1 })
    });
    with_detected(|detected| {
        detected.insert(repo_path.to_string(), Detected { head: head.to_string(), icon: icon.clone() })
    });
    Ok(icon)
}

#[git_nav_macros::http_command]
#[tauri::command(async)]
pub(crate) fn project_icon(repo_path: String) -> Result<Option<String>, String> {
    let Some(head) = git_output(&repo_path, &["rev-parse", "--verify", "--quiet", "HEAD"]) else {
        return Ok(None);
    };
    Ok(detect(&repo_path, &head)?.map(|icon| {
        mint(ImageSource { repo_path, revision: head, path: icon.path, mime: icon.mime })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{remove_scratch_repository, scratch_repository};
    use std::{fs, path::Path};

    const OBJECT: &str = "1111111111111111111111111111111111111111";

    fn tree(paths: &[&str]) -> Vec<u8> {
        paths.iter().map(|path| format!("100644 blob {OBJECT}\t{path}\0")).collect::<String>().into_bytes()
    }

    fn picked(tree: &[u8]) -> Option<String> {
        ranked_candidates(tree).first().map(|(_, _, path, _)| path.to_string())
    }

    #[test]
    fn prefers_a_square_mark_over_a_favicon_or_logo_wherever_it_lives() {
        let files = tree(&["logo.svg", "public/favicon.ico", "apps/web/app/icon.svg", "README.md"]);
        assert_eq!(picked(&files).as_deref(), Some("apps/web/app/icon.svg"));
    }

    #[test]
    fn breaks_ties_by_the_shallowest_path() {
        let files = tree(&["apps/web/public/favicon.svg", "public/favicon.svg"]);
        assert_eq!(picked(&files).as_deref(), Some("public/favicon.svg"));
    }

    #[test]
    fn matches_names_regardless_of_case_and_reports_the_mime() {
        let files = tree(&["static/Favicon.ICO"]);
        let (rank, _, path, _) = ranked_candidates(&files)[0];
        assert_eq!((path, NAMES[rank].1), ("static/Favicon.ICO", "image/x-icon"));
    }

    #[test]
    fn skips_dependencies_fixtures_and_examples() {
        let files = tree(&["node_modules/pkg/icon.svg", "src/test-fixtures/icon.png", "Examples/demo/logo.svg"]);
        assert_eq!(picked(&files), None);
    }

    #[test]
    fn skips_generator_defaults_and_submodules() {
        let files = format!(
            "100644 blob {template}\tapp/favicon.ico\0\
             160000 commit {OBJECT}\tvendored-icon.svg\0",
            template = TEMPLATE_ICONS[0],
        );
        assert_eq!(picked(files.as_bytes()), None);
    }

    #[test]
    fn skips_symlinks() {
        let tree = format!("120000 blob {OBJECT}\ticon.svg\0");
        assert_eq!(picked(tree.as_bytes()), None);
    }

    #[test]
    fn falls_back_when_the_highest_ranked_blob_is_oversized() {
        let (path, run) = scratch_repository("project-icon-oversized");
        let root = Path::new(&path);
        fs::File::create(root.join("icon.svg"))
            .unwrap()
            .set_len(crate::images::IMAGE_PREVIEW_LIMIT as u64 + 1)
            .unwrap();
        fs::write(root.join("logo.svg"), b"<svg/>").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "icons"]);

        let head = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        let icon = detect(&path, &head).unwrap().unwrap();
        remove_scratch_repository(&path);

        assert_eq!(icon.path, "logo.svg");
    }

    #[test]
    fn falls_back_when_the_highest_ranked_blob_is_an_lfs_pointer() {
        let (path, run) = scratch_repository("project-icon-lfs");
        let root = Path::new(&path);
        fs::write(
            root.join("icon.png"),
            b"version https://git-lfs.github.com/spec/v1\n\
              oid sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n\
              size 12345\n",
        )
        .unwrap();
        fs::write(
            root.join("logo.svg"),
            b"<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'><rect width='16' height='16'/></svg>",
        )
        .unwrap();
        run(&["add", "--", "icon.png", "logo.svg"]);
        run(&["commit", "--quiet", "--message", "icons"]);

        let head = git_output(&path, &["rev-parse", "HEAD"]).unwrap();
        let icon = detect(&path, &head).unwrap().unwrap();
        remove_scratch_repository(&path);

        assert_eq!(icon.path, "logo.svg");
    }

    #[test]
    fn skips_non_utf8_paths() {
        let mut bytes = format!("100644 blob {OBJECT}\ticon.svg").into_bytes();
        bytes.extend_from_slice(&[0xff, 0]);
        bytes.extend_from_slice(&tree(&["logo.svg"]));
        assert_eq!(picked(&bytes), Some("logo.svg".to_string()));
    }

    #[test]
    fn serves_the_committed_icon_and_reports_none_without_commits() {
        let (path, run) = scratch_repository("project-icon");
        assert_eq!(project_icon(path.clone()).unwrap(), None);

        fs::create_dir_all(Path::new(&path).join("public")).unwrap();
        fs::write(Path::new(&path).join("public/favicon.svg"), b"<svg/>").unwrap();
        run(&["add", "."]);
        run(&["commit", "--quiet", "--message", "icon"]);
        fs::write(Path::new(&path).join("public/favicon.svg"), b"<svg>edited</svg>").unwrap();

        let token = project_icon(path.clone()).unwrap().unwrap();
        let response = crate::images::response(&token);
        remove_scratch_repository(&path);

        assert_eq!(response.headers()[tauri::http::header::CONTENT_TYPE], "image/svg+xml");
        assert_eq!(response.body(), b"<svg/>");
    }
}
