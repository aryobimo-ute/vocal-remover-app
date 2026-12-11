mod sidecar;

use serde::Serialize;
use sidecar::{detect_local_ips, SidecarManager, CREATE_NO_WINDOW};
use std::path::PathBuf;
use std::process::Command;
use tauri::{Manager, RunEvent, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Serialize)]
struct BackendConfigPayload {
    url: String,
    token: String,
    work_dir: String,
}

#[derive(Serialize)]
struct LanInfoPayload {
    lan_enabled: bool,
    port: u16,
    local_ips: Vec<String>,
    primary_url: String,
    prevent_sleep: bool,
}

#[tauri::command]
fn get_backend_config(sidecar: State<'_, SidecarManager>) -> BackendConfigPayload {
    BackendConfigPayload {
        url: sidecar.backend_url(),
        token: sidecar.token.clone(),
        work_dir: sidecar.work_dir.to_string_lossy().into_owned(),
    }
}

#[tauri::command]
fn get_lan_info(sidecar: State<'_, SidecarManager>) -> LanInfoPayload {
    let ips = detect_local_ips();
    let primary_ip = ips.first().cloned().unwrap_or_else(|| "127.0.0.1".to_string());
    LanInfoPayload {
        lan_enabled: sidecar.is_lan_enabled(),
        port: sidecar.port,
        local_ips: ips,
        primary_url: format!("http://{}:{}", primary_ip, sidecar.port),
        prevent_sleep: sidecar.is_prevent_sleep(),
    }
}

#[tauri::command]
fn set_lan_mode(
    sidecar: State<'_, SidecarManager>,
    enabled: bool,
) -> Result<LanInfoPayload, String> {
    sidecar.set_lan_mode(enabled)?;
    Ok(get_lan_info(sidecar))
}

#[tauri::command]
fn set_prevent_sleep(sidecar: State<'_, SidecarManager>, active: bool) -> bool {
    sidecar.set_prevent_sleep(active)
}

#[tauri::command]
fn allow_firewall_port(sidecar: State<'_, SidecarManager>) -> Result<String, String> {
    let port = sidecar.port;
    #[cfg(windows)]
    {
        let ps_cmd = format!(
            "Start-Process -FilePath 'netsh' -ArgumentList 'advfirewall firewall delete rule name=\"Vocal Remover Desktop LAN\"; advfirewall firewall add rule name=\"Vocal Remover Desktop LAN\" dir=in action=allow protocol=TCP localport={}' -Verb RunAs",
            port
        );
        // Jalankan netsh langsung lewat cmd elevated agar 1x UAC prompt cukup
        let arg_list = format!(
            "/c netsh advfirewall firewall delete rule name=\"Vocal Remover Desktop LAN\" >nul 2>&1 & netsh advfirewall firewall add rule name=\"Vocal Remover Desktop LAN\" dir=in action=allow protocol=TCP localport={}",
            port
        );
        let status = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                &format!(
                    "Start-Process -FilePath 'cmd.exe' -ArgumentList '{}' -Verb RunAs -Wait",
                    arg_list.replace('\'', "''")
                ),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Gagal meminta izin Firewall: {e}"))?;
        let _ = ps_cmd;
        if status.success() {
            return Ok(format!("Port TCP {} diizinkan di Windows Firewall.", port));
        }
        return Err("Izin Firewall dibatalkan atau gagal.".to_string());
    }
    #[cfg(not(windows))]
    {
        Ok(format!("Pastikan port {} terbuka di firewall OS.", port))
    }
}

#[tauri::command]
fn open_output_folder(
    sidecar: State<'_, SidecarManager>,
    job_id: Option<String>,
) -> Result<(), String> {
    let target: PathBuf = match job_id {
        Some(id) if !id.trim().is_empty() => {
            let safe = std::path::Path::new(id.trim())
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let sub = sidecar.work_dir.join(safe);
            if sub.exists() {
                sub
            } else {
                sidecar.work_dir.clone()
            }
        }
        _ => sidecar.work_dir.clone(),
    };

    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;

    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(&target)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Gagal membuka Windows Explorer: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Gagal membuka Finder: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Gagal membuka file manager: {e}"))?;
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("vocal-remover-desktop"));
            let manager = SidecarManager::spawn(data_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(manager);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_config,
            get_lan_info,
            set_lan_mode,
            set_prevent_sleep,
            allow_firewall_port,
            open_output_folder
        ])
        .build(tauri::generate_context!())
        .expect("Gagal membangun aplikasi Tauri");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            if let Some(sidecar) = app_handle.try_state::<SidecarManager>() {
                sidecar.shutdown();
            }
        }
    });
}
