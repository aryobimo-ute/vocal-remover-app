use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
struct WinJobHandle {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for WinJobHandle {}
#[cfg(windows)]
unsafe impl Sync for WinJobHandle {}

#[cfg(windows)]
impl Drop for WinJobHandle {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<WinJobHandle> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(job);
            return None;
        }

        let proc_handle = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        if AssignProcessToJobObject(job, proc_handle) == 0 {
            CloseHandle(job);
            return None;
        }

        Some(WinJobHandle { handle: job })
    }
}

pub struct SidecarManager {
    pub port: u16,
    pub token: String,
    pub work_dir: PathBuf,
    child: Mutex<Option<Child>>,
    #[cfg(windows)]
    _job: Mutex<Option<WinJobHandle>>,
}

impl SidecarManager {
    pub fn backend_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn spawn(default_app_data_dir: PathBuf) -> Result<Self, String> {
        let port = pick_free_port();
        let token = uuid::Uuid::new_v4().to_string();
        let parent_pid = std::process::id();

        let (program, args, work_dir, cwd) = resolve_sidecar_command(&default_app_data_dir)?;
        std::fs::create_dir_all(&work_dir)
            .map_err(|e| format!("Gagal membuat folder work {:?}: {e}", work_dir))?;

        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("--work-dir")
            .arg(&work_dir)
            .arg("--parent-pid")
            .arg(parent_pid.to_string())
            .env("VOCAL_REMOVER_SESSION_TOKEN", &token)
            .env("VOCAL_REMOVER_WORK_DIR", &work_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());

        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Gagal menjalankan Python Sidecar ({:?}): {e}", program))?;

        #[cfg(windows)]
        let job = attach_kill_on_close_job(&child);

        Ok(Self {
            port,
            token,
            work_dir,
            child: Mutex::new(Some(child)),
            #[cfg(windows)]
            _job: Mutex::new(job),
        })
    }

    pub fn shutdown(&self) {
        // Coba shutdown halus lewat HTTP terlebih dahulu agar job aktif dibersihkan
        if let Ok(mut stream) =
            TcpStream::connect_timeout(&format!("127.0.0.1:{}", self.port).parse().unwrap(), Duration::from_millis(300))
        {
            let req = format!(
                "POST /shutdown HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Sidecar-Token: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                self.port, self.token
            );
            let _ = stream.write_all(req.as_bytes());
            let _ = stream.flush();
            std::thread::sleep(Duration::from_millis(200));
        }

        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                if let Ok(None) = child.try_wait() {
                    #[cfg(windows)]
                    {
                        let _ = Command::new("taskkill")
                            .args(["/F", "/T", "/PID", &child.id().to_string()])
                            .creation_flags(CREATE_NO_WINDOW)
                            .output();
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn pick_free_port() -> u16 {
    if let Ok(listener) = TcpListener::bind("127.0.0.1:8000") {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    if let Ok(listener) = TcpListener::bind("127.0.0.1:0") {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    8000
}

fn find_sidecar_root() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        candidates.push(cwd.join("python-sidecar"));
        if let Some(p) = cwd.parent() {
            candidates.push(p.join("python-sidecar"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(6) {
            candidates.push(anc.join("python-sidecar"));
            candidates.push(anc.join("desktop-tauri").join("python-sidecar"));
        }
    }
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(desktop_dir) = manifest_dir.parent() {
        candidates.push(desktop_dir.join("python-sidecar"));
    }

    candidates
        .into_iter()
        .find(|dir| dir.join("sidecar_entry.py").exists())
}

fn resolve_sidecar_command(
    default_app_data_dir: &Path,
) -> Result<(PathBuf, Vec<String>, PathBuf, Option<PathBuf>), String> {
    // 1. Cek bundled PyInstaller executable di sebelah binary aplikasi
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let bundled_candidates = [
                exe_dir
                    .join("binaries")
                    .join("vocal-remover-sidecar-x86_64-pc-windows-msvc")
                    .join("vocal-remover-sidecar-x86_64-pc-windows-msvc.exe"),
                exe_dir.join("vocal-remover-sidecar.exe"),
            ];
            for bin in bundled_candidates {
                if bin.exists() {
                    let work_dir = default_app_data_dir.join("work");
                    return Ok((bin, vec![], work_dir, Some(exe_dir.to_path_buf())));
                }
            }
        }
    }

    // 2. Mode dev / lokal: gunakan python-sidecar/sidecar_entry.py + .venv Python
    let sidecar_dir = find_sidecar_root()
        .ok_or_else(|| "Folder python-sidecar dan sidecar_entry.py tidak ditemukan.".to_string())?;
    let entry_script = sidecar_dir.join("sidecar_entry.py");
    let work_dir = sidecar_dir.join("work");

    let mut python_candidates = vec![
        sidecar_dir.join(".venv").join("Scripts").join("python.exe"),
        sidecar_dir.join(".venv").join("bin").join("python"),
    ];

    // Fallback ke .venv proyek lama di root (../backend/.venv) jika ada
    if let Some(desktop_dir) = sidecar_dir.parent() {
        if let Some(repo_root) = desktop_dir.parent() {
            python_candidates.push(
                repo_root
                    .join("backend")
                    .join(".venv")
                    .join("Scripts")
                    .join("python.exe"),
            );
            python_candidates.push(
                repo_root
                    .join("backend")
                    .join(".venv")
                    .join("bin")
                    .join("python"),
            );
        }
    }

    let python_exe = python_candidates
        .into_iter()
        .find(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("python"));

    Ok((
        python_exe,
        vec![entry_script.to_string_lossy().into_owned()],
        work_dir,
        Some(sidecar_dir),
    ))
}
