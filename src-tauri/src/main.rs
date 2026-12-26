// 发布版不弹控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine as _;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::{ipc::Response, webview::PageLoadEvent, Manager};

/// 页面加载完成后做一点桌面端收尾：去掉浏览器右键菜单、F5 / Ctrl+R 刷新，
/// 让窗口用起来更像原生应用。网页版部署不受影响，这段只在桌面壳里执行。
const DESKTOP_POLISH: &str = r#"
document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
document.addEventListener('keydown', function (e) {
  var k = e.key.toLowerCase();
  if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && k === 'r')) e.preventDefault();
});
"#;

/// 在主显示器居中。Tauri 自带的 center 在多屏时按整个虚拟桌面居中，
/// 副屏在主屏右侧/上方时窗口会落在主屏边缘甚至屏幕外。
fn center_on_primary(window: &tauri::WebviewWindow) {
    let (Ok(Some(monitor)), Ok(size)) = (window.primary_monitor(), window.outer_size()) else {
        return;
    };
    let mpos = monitor.position();
    let msize = monitor.size();
    let x = mpos.x + (msize.width as i32 - size.width as i32) / 2;
    let y = mpos.y + (msize.height as i32 - size.height as i32) / 8;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

/* ==================== 卡带存储（exe 端真实文件目录） ====================
 * 应用数据目录位于 exe 同级的 app-data/（由 tauri.conf.json 的 appDirectoriesOverride 指定，
 * 若 exe 目录不可写则回退到系统默认的 %APPDATA%\com.gifts4ting.app）：
 *   cartridges/<workId>/...        每部作品解包后的卡带文件（与宿主默认模板）
 *   saves/<workId>/save.json       每部作品独立的存档
 *   shell/installed.json           已安装作品索引
 *   shell/settings.json            宿主设置（Gitee 仓库、迁移标记等）
 *   EBWebView/ 等                   WebView2 的页面缓存与配置
 * 所有路径在 Rust 侧再次做安全校验（只允许普通路径段，拒绝 .. 与绝对路径）。
 */

/// exe 同级的便携数据目录名（与 tauri.conf.json 的 appDirectoriesOverride 保持一致）
const PORTABLE_DATA_DIR: &str = "app-data";
/// 旧版本存放在 C 盘的应用标识目录（%APPDATA% / %LOCALAPPDATA% 下）
const LEGACY_APP_DIR: &str = "com.gifts4ting.app";

fn app_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录：{e}"))
}

/// 尝试在 exe 同级创建并验证可写的 app-data 目录；不可写时返回 None（回退到系统默认目录）
fn prepare_portable_root() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let root = exe.parent()?.join(PORTABLE_DATA_DIR);
    fs::create_dir_all(&root).ok()?;
    let probe = root.join(".write-test");
    fs::write(&probe, b"ok").ok()?;
    let _ = fs::remove_file(&probe);
    Some(root)
}

fn copy_dir_all(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_all(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

/// 旧版本把卡带/存档放在 C 盘（%APPDATA%\com.gifts4ting.app，WebView2 缓存在 %LOCALAPPDATA%）；
/// 现在统一放到 exe 同级的 app-data/。首次启动时把旧数据搬过来，成功后删除 C 盘旧目录。
fn migrate_legacy_data(portable_root: &Path) {
    let shell_marker = portable_root.join("shell").join("installed.json");
    if let Some(legacy) = std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join(LEGACY_APP_DIR)) {
        if legacy.exists() && legacy != portable_root {
            let mut reusable = shell_marker.exists();
            if !reusable {
                let has_legacy_data = ["cartridges", "saves", "shell"]
                    .iter()
                    .any(|d| legacy.join(d).exists());
                if has_legacy_data {
                    // 旧数据搬到便携目录；中途失败时保留旧目录，下次启动重试
                    reusable = true;
                    for dir in ["cartridges", "saves", "shell"] {
                        let from = legacy.join(dir);
                        if from.exists() && copy_dir_all(&from, &portable_root.join(dir)).is_err() {
                            reusable = false;
                            break;
                        }
                    }
                }
            }
            if reusable {
                let _ = fs::remove_dir_all(&legacy);
            }
        }
    }
    // 旧版 WebView2 缓存目录：纯缓存，无需迁移，直接删除
    if let Some(legacy_cache) =
        std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join(LEGACY_APP_DIR))
    {
        if legacy_cache.exists() && !portable_root.starts_with(&legacy_cache) {
            let _ = fs::remove_dir_all(&legacy_cache);
        }
    }
}

fn safe_work_id(work_id: &str) -> Result<&str, String> {
    let ok = !work_id.is_empty()
        && work_id.len() <= 48
        && work_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(work_id)
    } else {
        Err(format!("非法的作品 id：{work_id}"))
    }
}

fn safe_rel(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            _ => return Err(format!("非法的文件路径：{path}")),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("文件路径为空".into());
    }
    Ok(out)
}

fn work_file(app: &tauri::AppHandle, work_id: &str, path: &str) -> Result<PathBuf, String> {
    let id = safe_work_id(work_id)?;
    let rel = safe_rel(path)?;
    Ok(app_root(app)?.join("cartridges").join(id).join(rel))
}

fn text_file(app: &tauri::AppHandle, key: &str) -> Result<PathBuf, String> {
    let root = app_root(app)?;
    if let Some(work_id) = key.strip_prefix("save:") {
        let id = safe_work_id(work_id)?;
        return Ok(root.join("saves").join(id).join("save.json"));
    }
    if key == "installed" || key == "settings" {
        return Ok(root.join("shell").join(format!("{key}.json")));
    }
    Err(format!("未知的存储键：{key}"))
}

/// 读取作品文件原始字节（直接返回 ArrayBuffer，避免 base64 膨胀）
#[tauri::command]
fn cartridge_read_file(
    app: tauri::AppHandle,
    work_id: String,
    path: String,
) -> Result<Response, String> {
    let file = work_file(&app, &work_id, &path)?;
    let bytes = fs::read(&file).map_err(|e| format!("读取作品文件失败：{e}"))?;
    Ok(Response::new(bytes))
}

/// 写入作品文件：data_b64 为分块后的 base64；append=true 时追加到文件末尾（大文件分块写）
#[tauri::command]
fn cartridge_write_file(
    app: tauri::AppHandle,
    work_id: String,
    path: String,
    data_b64: String,
    append: bool,
) -> Result<(), String> {
    let file = work_file(&app, &work_id, &path)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64.as_bytes())
        .map_err(|e| format!("数据解码失败：{e}"))?;
    let mut f = if append {
        fs::OpenOptions::new().create(true).append(true).open(&file)
    } else {
        fs::File::create(&file)
    }
    .map_err(|e| format!("打开文件失败：{e}"))?;
    f.write_all(&bytes).map_err(|e| format!("写入文件失败：{e}"))?;
    Ok(())
}

#[tauri::command]
fn cartridge_delete_file(
    app: tauri::AppHandle,
    work_id: String,
    path: String,
) -> Result<(), String> {
    let file = work_file(&app, &work_id, &path)?;
    match fs::remove_file(&file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除文件失败：{e}")),
    }
}

fn collect_files(dir: &Path, base: &Path, out: &mut Vec<String>) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|e| format!("读取目录失败：{e}"))?;
    for ent in entries {
        let ent = ent.map_err(|e| format!("读取目录项失败：{e}"))?;
        let p = ent.path();
        if p.is_dir() {
            collect_files(&p, base, out)?;
        } else if let Ok(rel) = p.strip_prefix(base) {
            let parts: Vec<String> = rel
                .components()
                .filter_map(|c| match c {
                    Component::Normal(x) => Some(x.to_string_lossy().to_string()),
                    _ => None,
                })
                .collect();
            if !parts.is_empty() {
                out.push(parts.join("/"));
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn cartridge_list_files(app: tauri::AppHandle, work_id: String) -> Result<Vec<String>, String> {
    let id = safe_work_id(&work_id)?;
    let dir = app_root(&app)?.join("cartridges").join(id);
    let mut out = Vec::new();
    collect_files(&dir, &dir, &mut out)?;
    out.sort();
    Ok(out)
}

#[tauri::command]
fn cartridge_delete_work(app: tauri::AppHandle, work_id: String) -> Result<(), String> {
    let id = safe_work_id(&work_id)?;
    let dir = app_root(&app)?.join("cartridges").join(id);
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除作品目录失败：{e}")),
    }
}

#[tauri::command]
fn cartridge_read_text(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    let file = text_file(&app, &key)?;
    match fs::read_to_string(&file) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取失败：{e}")),
    }
}

#[tauri::command]
fn cartridge_write_text(app: tauri::AppHandle, key: String, data: String) -> Result<(), String> {
    let file = text_file(&app, &key)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data.as_bytes()).map_err(|e| format!("写入失败：{e}"))?;
    fs::rename(&tmp, &file).map_err(|e| format!("保存失败：{e}"))?;
    Ok(())
}

#[tauri::command]
fn cartridge_delete_text(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let file = text_file(&app, &key)?;
    match fs::remove_file(&file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除失败：{e}")),
    }
}

fn main() {
    // 便携化：卡带与存档放在 exe 同级的 app-data/ 里；如果 exe 所在目录不可写（如装到 Program Files），
    // 则取消覆盖、回退到系统默认的 AppData 目录，保证应用仍可运行。
    let mut context = tauri::generate_context!();
    match prepare_portable_root() {
        Some(root) => migrate_legacy_data(&root),
        None => context.config_mut().app.app_directories_override = None,
    }

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            cartridge_read_file,
            cartridge_write_file,
            cartridge_delete_file,
            cartridge_list_files,
            cartridge_delete_work,
            cartridge_read_text,
            cartridge_write_text,
            cartridge_delete_text
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                center_on_primary(&window);
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = webview.eval(DESKTOP_POLISH);
            }
        })
        .run(context)
        .expect("启动应用失败");
}
