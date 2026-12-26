//! Projects on disk: a project or folder is a directory with a `.delve.json`
//! marker (display name + child order), a request is one JSON file.

use crate::favicon;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    fs,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

const MARKER: &str = ".delve.json";
const FAVICON: &str = ".icon";
const MAX_DEPTH: usize = 24;

type Res<T> = Result<T, String>;

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Node {
    Folder {
        id: String,
        name: String,
        children: Vec<Node>,
        #[serde(flatten)]
        look: Look,
        /// Projects only: where its icon was looked up, and the icon as a data: URL.
        site: Option<String>,
        favicon: Option<String>,
    },
    Request {
        id: String,
        name: String,
        request: Value,
    },
}

/// A project's icon and color, by name; the UI knows what they mean.
#[derive(Serialize, Deserialize, Debug, Default, Clone, PartialEq)]
pub struct Look {
    pub icon: Option<String>,
    pub color: Option<String>,
}

impl Node {
    pub fn id(&self) -> &str {
        match self {
            Node::Folder { id, .. } | Node::Request { id, .. } => id,
        }
    }
    pub fn name(&self) -> &str {
        match self {
            Node::Folder { name, .. } | Node::Request { name, .. } => name,
        }
    }
}

/// What importers hand over: a tree without ids.
#[derive(Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum NewNode {
    Folder {
        name: String,
        children: Vec<NewNode>,
        #[serde(flatten)]
        look: Look,
    },
    Request {
        name: String,
        request: Value,
    },
}

fn err(what: &str, path: &Path, e: impl std::fmt::Display) -> String {
    format!("{what} {}: {e}", path.display())
}

/// The app and any number of `Delve mcp` processes change the same folder; one at a time.
pub fn locked<T>(data_dir: &Path, f: impl FnOnce() -> Res<T>) -> Res<T> {
    fs::create_dir_all(data_dir).map_err(|e| err("Couldn't open", data_dir, e))?;
    let path = data_dir.join("projects.lock");
    let file = fs::File::create(&path).map_err(|e| err("Couldn't open", &path, e))?;
    file.lock().map_err(|e| err("Couldn't lock", &path, e))?;
    f()
}

/// Requests can hold tokens, so files are readable by the owner only, and
/// written to a temp file first so a crash can't leave half a request.
pub fn write_private(path: &Path, bytes: &[u8]) -> Res<()> {
    let dir = path.parent().ok_or("Path has no parent folder")?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let tmp = dir.join(format!(".{name}.tmp"));
    let write = || -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new().create(true).write(true).truncate(true).mode(0o600).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        err("Couldn't save", path, e)
    })
}

fn write_json(path: &Path, v: &Value) -> Res<()> {
    let mut s = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    s.push('\n');
    write_private(path, s.as_bytes())
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Resolve an id ("Project/Folder/Request.json") without ever leaving the root.
fn resolve(root: &Path, id: &str) -> Res<PathBuf> {
    let mut p = root.to_path_buf();
    if id.is_empty() {
        return Ok(p);
    }
    for part in id.split('/') {
        if part.is_empty() || part.starts_with('.') || part.contains('\0') {
            return Err(format!("Invalid path: {id}"));
        }
        p.push(part);
        if p.is_symlink() {
            return Err(format!("Delve doesn't follow symbolic links: {id}"));
        }
    }
    Ok(p)
}

fn split_id(id: &str) -> (&str, &str) {
    id.rsplit_once('/').unwrap_or(("", id))
}

fn join_id(parent: &str, file: &str) -> String {
    if parent.is_empty() {
        file.into()
    } else {
        format!("{parent}/{file}")
    }
}

fn file_stem_for(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c }).take(60).collect();
    let s = s.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if s.is_empty() {
        "Untitled".into()
    } else {
        s
    }
}

/// First free file name for `name`; `keep` is a file allowed to be "in the way".
fn free_file(dir: &Path, name: &str, ext: &str, keep: Option<&str>) -> String {
    let stem = file_stem_for(name);
    let mut n = 1;
    loop {
        let f = if n == 1 { format!("{stem}{ext}") } else { format!("{stem} {n}{ext}") };
        // macOS volumes are case-insensitive, so a case-only rename meets itself.
        if keep.is_some_and(|k| k.to_lowercase() == f.to_lowercase()) || !dir.join(&f).exists() {
            return f;
        }
        n += 1;
    }
}

fn read_order(dir: &Path) -> Vec<String> {
    read_json(&dir.join(MARKER))
        .and_then(|v| v.get("order")?.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| v.as_str().map(String::from))
        .collect()
}

fn update_marker(dir: &Path, f: impl FnOnce(&mut Map<String, Value>)) -> Res<()> {
    let path = dir.join(MARKER);
    let mut m = match read_json(&path) {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    f(&mut m);
    write_json(&path, &Value::Object(m))
}

fn set_order(dir: &Path, order: Vec<String>) -> Res<()> {
    update_marker(dir, |m| {
        m.insert("order".into(), json!(order));
    })
}

/// Current child file names in display order.
fn child_files(dir: &Path, id: &str) -> Vec<String> {
    list(dir, id, MAX_DEPTH).iter().map(|n| split_id(n.id()).1.to_string()).collect()
}

fn list(dir: &Path, id: &str, depth: usize) -> Vec<Node> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut out = vec![];
    for e in rd.flatten() {
        let file = e.file_name().to_string_lossy().into_owned();
        let Ok(ty) = e.file_type() else { continue };
        if file.starts_with('.') || ty.is_symlink() {
            continue;
        }
        let (path, cid) = (e.path(), join_id(id, &file));
        if ty.is_dir() {
            // Only folders Delve made: the root may be any directory.
            let Some(marker) = read_json(&path.join(MARKER)) else { continue };
            let name = marker.get("name").and_then(Value::as_str).unwrap_or(&file).to_string();
            let children = if depth < MAX_DEPTH { list(&path, &cid, depth + 1) } else { vec![] };
            let field = |k: &str| marker.get(k).and_then(Value::as_str).map(String::from);
            let look = Look { icon: field("icon"), color: field("color") };
            let favicon = if id.is_empty() { read_favicon(&path) } else { None };
            out.push(Node::Folder { id: cid, name, children, look, site: field("site"), favicon });
        } else if let Some(stem) = file.strip_suffix(".json") {
            let Some(mut request) = read_json(&path) else { continue };
            if !(request["method"].is_string() && request["url"].is_string()) {
                continue;
            }
            let name = request["name"].as_str().unwrap_or(stem).to_string();
            request.as_object_mut().unwrap().shift_remove("name");
            out.push(Node::Request { id: cid, name, request });
        }
    }
    let order = read_order(dir);
    let rank = |n: &Node| {
        let f = split_id(n.id()).1;
        (order.iter().position(|o| o == f).unwrap_or(usize::MAX), f.to_lowercase())
    };
    out.sort_by_key(rank);
    out
}

pub fn load_tree(root: &Path) -> Res<Vec<Node>> {
    fs::create_dir_all(root).map_err(|e| err("Couldn't open", root, e))?;
    fs::read_dir(root).map_err(|e| err("Couldn't open", root, e))?;
    Ok(list(root, "", 0))
}

fn named(name: &str, request: &Value) -> Res<Value> {
    let mut m = Map::new();
    m.insert("name".into(), json!(name));
    for (k, v) in request.as_object().ok_or("Request must be an object")? {
        if k != "name" {
            m.insert(k.clone(), v.clone());
        }
    }
    Ok(Value::Object(m))
}

pub fn create_request(root: &Path, parent: &str, name: &str, request: &Value) -> Res<String> {
    let dir = resolve(root, parent)?;
    if parent.is_empty() {
        return Err("Requests live inside a project".into());
    }
    let mut order = child_files(&dir, parent);
    let file = free_file(&dir, name, ".json", None);
    write_json(&dir.join(&file), &named(name, request)?)?;
    order.push(file.clone());
    set_order(&dir, order)?;
    Ok(join_id(parent, &file))
}

pub fn save_request(root: &Path, id: &str, request: &Value) -> Res<()> {
    let path = resolve(root, id)?;
    let old = read_json(&path).ok_or("This request's file was moved or deleted")?;
    let name = old["name"].as_str().unwrap_or(split_id(id).1.trim_end_matches(".json"));
    write_json(&path, &named(name, request)?)
}

pub fn create_folder(root: &Path, parent: &str, name: &str) -> Res<String> {
    let dir = resolve(root, parent)?;
    fs::create_dir_all(&dir).map_err(|e| err("Couldn't open", &dir, e))?;
    let mut order = child_files(&dir, parent);
    let file = free_file(&dir, name, "", None);
    let path = dir.join(&file);
    fs::create_dir(&path).map_err(|e| err("Couldn't create", &path, e))?;
    write_json(&path.join(MARKER), &json!({ "name": name, "order": [] }))?;
    order.push(file.clone());
    set_order(&dir, order)?;
    Ok(join_id(parent, &file))
}

pub fn set_look(root: &Path, id: &str, look: &Look) -> Res<()> {
    let dir = resolve(root, id)?;
    if id.is_empty() || !dir.is_dir() {
        return Err("This project's folder was moved or deleted".into());
    }
    update_marker(&dir, |m| {
        for (k, v) in [("icon", &look.icon), ("color", &look.color)] {
            if let Some(v) = v {
                m.insert(k.into(), json!(v));
            }
        }
    })
}

fn read_favicon(dir: &Path) -> Option<String> {
    let path = dir.join(FAVICON);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > favicon::MAX_ICON as u64 {
        return None;
    }
    favicon::data_url(&fs::read(&path).ok()?)
}

/// Remember the lookup, so it happens once. The icon is used unless another was chosen.
pub fn set_favicon(root: &Path, id: &str, site: &str, icon: Option<&[u8]>) -> Res<()> {
    let dir = resolve(root, id)?;
    if id.is_empty() || !dir.is_dir() {
        return Err("This project's folder was moved or deleted".into());
    }
    if let Some(bytes) = icon {
        write_private(&dir.join(FAVICON), bytes)?;
    }
    update_marker(&dir, |m| {
        m.insert("site".into(), json!(site));
        if icon.is_some() && matches!(m.get("icon").and_then(Value::as_str), None | Some("box")) {
            m.insert("icon".into(), json!("site"));
        }
    })
}

pub fn import_nodes(root: &Path, parent: &str, nodes: &[NewNode]) -> Res<Vec<String>> {
    let mut ids = vec![];
    for n in nodes {
        ids.push(match n {
            NewNode::Folder { name, children, look } => {
                let id = create_folder(root, parent, name)?;
                set_look(root, &id, look)?;
                import_nodes(root, &id, children)?;
                id
            }
            NewNode::Request { name, request } => create_request(root, parent, name, request)?,
        });
    }
    Ok(ids)
}

pub fn rename(root: &Path, id: &str, name: &str) -> Res<String> {
    let path = resolve(root, id)?;
    let (parent, old) = split_id(id);
    let dir = resolve(root, parent)?;
    let is_dir = path.is_dir();
    let order = child_files(&dir, parent);
    let file = free_file(&dir, name, if is_dir { "" } else { ".json" }, Some(old));
    let to = dir.join(&file);
    fs::rename(&path, &to).map_err(|e| err("Couldn't rename", &path, e))?;
    if is_dir {
        update_marker(&to, |m| {
            m.insert("name".into(), json!(name));
        })?;
    } else {
        let v = read_json(&to).ok_or("Couldn't read the request")?;
        write_json(&to, &named(name, &v)?)?;
    }
    set_order(&dir, order.into_iter().map(|f| if f == old { file.clone() } else { f }).collect())?;
    Ok(join_id(parent, &file))
}

/// Move `id` into `parent` so that it lands before `before` (or last).
pub fn move_node(root: &Path, id: &str, parent: &str, before: Option<&str>) -> Res<String> {
    let path = resolve(root, id)?;
    let (from_parent, old) = split_id(id);
    let is_dir = path.is_dir();
    if parent == id || parent.starts_with(&format!("{id}/")) {
        return Err("A folder can't be moved into itself".into());
    }
    if parent.is_empty() && !is_dir {
        return Err("Requests live inside a project".into());
    }
    let to_dir = resolve(root, parent)?;
    let mut order = child_files(&to_dir, parent);
    let mut file = old.to_string();
    if parent != from_parent {
        let stem = if is_dir { old } else { old.trim_end_matches(".json") };
        file = free_file(&to_dir, stem, if is_dir { "" } else { ".json" }, None);
        fs::rename(&path, to_dir.join(&file)).map_err(|e| err("Couldn't move", &path, e))?;
    }
    order.retain(|f| *f != file);
    let at = before.and_then(|b| order.iter().position(|f| f == split_id(b).1)).unwrap_or(order.len());
    order.insert(at, file.clone());
    set_order(&to_dir, order)?;
    Ok(join_id(parent, &file))
}

/// Deleting goes to the Trash, so it can be undone from Finder.
pub fn delete(root: &Path, id: &str) -> Res<()> {
    if id.is_empty() {
        return Err("Nothing to delete".into());
    }
    let path = resolve(root, id)?;
    let mut ctx = trash::TrashContext::default();
    // The default asks Finder, which needs an Automation permission prompt.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx.delete(&path).map_err(|e| err("Couldn't move to Trash", &path, e))
}

pub fn path_of(root: &Path, id: &str) -> Res<PathBuf> {
    resolve(root, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(url: &str) -> Value {
        json!({ "method": "GET", "url": url })
    }
    fn ids(nodes: &[Node]) -> Vec<String> {
        nodes.iter().map(|n| n.id().to_string()).collect()
    }
    fn kids(root: &Path, i: usize) -> Vec<String> {
        match &load_tree(root).unwrap()[i] {
            Node::Folder { children, .. } => ids(children),
            _ => panic!(),
        }
    }

    #[test]
    fn round_trip_keeps_names_and_order() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let p = create_folder(r, "", "GitHub").unwrap();
        let z = create_request(r, &p, "GET /users/:id", &req("https://z")).unwrap();
        let a = create_request(r, &p, "Alpha", &req("https://a")).unwrap();
        assert_eq!(z, "GitHub/GET -users-:id.json".replace(':', "-"));
        assert_eq!(kids(r, 0), vec![z.clone(), a.clone()]);
        save_request(r, &z, &req("https://new")).unwrap();
        let Node::Folder { children, .. } = &load_tree(r).unwrap()[0] else { panic!() };
        let Node::Request { name, request, .. } = &children[0] else { panic!() };
        assert_eq!(name, "GET /users/:id");
        assert_eq!(request["url"], "https://new");
    }

    #[test]
    fn same_name_gets_a_suffix_and_case_rename_works() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let p = create_folder(r, "", "P").unwrap();
        create_request(r, &p, "A", &req("1")).unwrap();
        let b = create_request(r, &p, "A", &req("2")).unwrap();
        assert_eq!(b, "P/A 2.json");
        assert_eq!(rename(r, "P/A.json", "a").unwrap(), "P/a.json");
        assert_eq!(kids(r, 0), vec!["P/a.json", "P/A 2.json"]);
        assert_eq!(rename(r, "P", "Q").unwrap(), "Q");
        assert_eq!(kids(r, 0).len(), 2);
    }

    #[test]
    fn moving() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let p = create_folder(r, "", "P").unwrap();
        let f = create_folder(r, &p, "F").unwrap();
        let a = create_request(r, &p, "A", &req("1")).unwrap();
        let b = create_request(r, &p, "B", &req("2")).unwrap();
        move_node(r, &b, &p, Some(&f)).unwrap();
        assert_eq!(kids(r, 0), vec![b.clone(), f.clone(), a.clone()]);
        assert_eq!(move_node(r, &a, &f, None).unwrap(), "P/F/A.json");
        assert_eq!(kids(r, 0), vec![b.clone(), f.clone()]);
        assert!(move_node(r, &p, &f, None).is_err());
        assert!(move_node(r, &b, "", None).is_err());
    }

    #[test]
    fn stays_inside_the_root() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        for id in ["../x", "a/../../x", "/etc", "a//b", ".delve.json"] {
            assert!(resolve(r, id).is_err(), "{id}");
        }
        assert_eq!(create_folder(r, "", "../../evil").unwrap(), "-..-evil");
        fs::create_dir(r.join("unrelated")).unwrap();
        assert_eq!(load_tree(r).unwrap().len(), 1);
    }

    #[test]
    fn look_survives_rename_and_reorder() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let nodes: Vec<NewNode> =
            serde_json::from_value(json!([{ "kind": "folder", "name": "P", "icon": "star", "color": "red", "children": [] }])).unwrap();
        import_nodes(r, "", &nodes).unwrap();
        rename(r, "P", "Q").unwrap();
        create_request(r, "Q", "A", &req("u")).unwrap();
        let v = serde_json::to_value(load_tree(r).unwrap()).unwrap();
        assert_eq!((&v[0]["name"], &v[0]["icon"], &v[0]["color"]), (&json!("Q"), &json!("star"), &json!("red")));
    }

    #[test]
    fn imports_nested() {
        let t = tempfile::tempdir().unwrap();
        let nodes: Vec<NewNode> = serde_json::from_value(json!([{ "kind": "folder", "name": "P", "children": [
            { "kind": "folder", "name": "F", "children": [{ "kind": "request", "name": "R", "request": req("u") }] }
        ]}]))
        .unwrap();
        assert_eq!(import_nodes(t.path(), "", &nodes).unwrap(), vec!["P"]);
        assert!(t.path().join("P/F/R.json").exists());
    }

    #[test]
    fn favicon_never_replaces_a_choice() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'/>";
        for (name, chosen, after) in [("A", Some("box"), "site"), ("B", None, "site"), ("C", Some("lock"), "lock")] {
            let id = create_folder(r, "", name).unwrap();
            set_look(r, &id, &Look { icon: chosen.map(Into::into), color: None }).unwrap();
            set_favicon(r, &id, "a.com", Some(svg)).unwrap();
            let tree = load_tree(r).unwrap();
            let Node::Folder { look, site, favicon, .. } = tree.iter().find(|n| n.id() == id).unwrap() else { panic!() };
            assert_eq!((look.icon.as_deref(), site.as_deref()), (Some(after), Some("a.com")));
            assert!(favicon.as_ref().unwrap().starts_with("data:image/svg+xml;base64,"));
        }
        set_favicon(r, "A", "a.com", None).unwrap();
        assert!(set_favicon(r, "Gone", "a.com", Some(svg)).is_err());
        assert!(!r.join("Gone").exists());
    }
}
