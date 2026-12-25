// 发布版不弹控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::PageLoadEvent, Manager};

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

fn main() {
    tauri::Builder::default()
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
        .run(tauri::generate_context!())
        .expect("启动应用失败");
}
