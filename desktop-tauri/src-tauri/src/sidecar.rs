use std::io::Write;
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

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
    default_app_data_dir: PathBuf,
    lan_enabled: Mutex<bool>,
    prevent_sleep: Mutex<bool>,
    child: Mutex<Option<Child>>,
    #[cfg(windows)]
    job: Mutex<Option<WinJobHandle>>,
}

impl SidecarManager {
    pub fn backend_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn is_lan_enabled(&self) -> bool {
        *self.lan_enabled.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_prevent_sleep(&self) -> bool {
        *self.prevent_sleep.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn spawn(default_app_data_dir: PathBuf) -> Result<Self, String> {
        let port = pick_free_port(false);
        let token = uuid::Uuid::new_v4().to_string();

        let (program, args, work_dir, cwd) = resolve_sidecar_command(&default_app_data_dir)?;
        std::fs::create_dir_all(&work_dir)
            .map_err(|e| format!("Gagal membuat folder work {:?}: {e}", work_dir))?;

        let (child, job) = spawn_sidecar_process(&program, &args, &work_dir, cwd.as_deref(), port, &token, false)?;

        Ok(Self {
            port,
            token,
            work_dir,
            default_app_data_dir,
            lan_enabled: Mutex::new(false),
            prevent_sleep: Mutex::new(false),
            child: Mutex::new(Some(child)),
            #[cfg(windows)]
            job: Mutex::new(job),
        })
    }

    pub fn set_lan_mode(&self, enabled: bool) -> Result<bool, String> {
        let current = self.is_lan_enabled();
        if current == enabled {
            return Ok(enabled);
        }

        // Matikan sidecar lama dengan bersih lalu nyalakan ulang dengan host baru (0.0.0.0 vs 127.0.0.1)
        self.stop_child_process();

        let (program, args, work_dir, cwd) = resolve_sidecar_command(&self.default_app_data_dir)?;
        let (child, job) = spawn_sidecar_process(
            &program,
            &args,
            &work_dir,
            cwd.as_deref(),
            self.port,
            &self.token,
            enabled,
        )?;

        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }
        #[cfg(windows)]
        if let Ok(mut jguard) = self.job.lock() {
            *jguard = job;
        }
        if let Ok(mut lguard) = self.lan_enabled.lock() {
            *lguard = enabled;
        }
        Ok(enabled)
    }

    pub fn set_prevent_sleep(&self, active: bool) -> bool {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Power::{
                SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
            };
            let flags = if active {
                ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            } else {
                ES_CONTINUOUS
            };
            SetThreadExecutionState(flags);
        }
        if let Ok(mut guard) = self.prevent_sleep.lock() {
            *guard = active;
        }
        active
    }

    fn stop_child_process(&self) {
        if let Ok(mut stream) = TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", self.port).parse().unwrap(),
            Duration::from_millis(300),
        ) {
            let req = format!(
                "POST /shutdown HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Sidecar-Token: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                self.port, self.token
            );
            let _ = stream.write_all(req.as_bytes());
            let _ = stream.flush();
            std::thread::sleep(Duration::from_millis(250));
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

    pub fn shutdown(&self) {
        self.set_prevent_sleep(false);
        self.stop_child_process();
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(windows)]
type SpawnResult = (Child, Option<WinJobHandle>);
#[cfg(not(windows))]
type SpawnResult = (Child, ());

fn spawn_sidecar_process(
    program: &Path,
    args: &[String],
    work_dir: &Path,
    cwd: Option<&Path>,
    port: u16,
    token: &str,
    lan_enabled: bool,
) -> Result<SpawnResult, String> {
    let parent_pid = std::process::id();
    let bind_host = if lan_enabled { "0.0.0.0" } else { "127.0.0.1" };

    let mut cmd = Command::new(program);
    cmd.args(args)
        .arg("--host")
        .arg(bind_host)
        .arg("--port")
        .arg(port.to_string())
        .arg("--work-dir")
        .arg(work_dir)
        .arg("--parent-pid")
        .arg(parent_pid.to_string())
        .env("VOCAL_REMOVER_SESSION_TOKEN", token)
        .env("VOCAL_REMOVER_WORK_DIR", work_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
        #[cfg(windows)]
        {
            let current_path = std::env::var("PATH").unwrap_or_default();
            let combined_path = format!("{};{}", dir.display(), current_path);
            cmd.env("PATH", combined_path);
        }
    }

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|e| format!("Gagal menjalankan Python Sidecar ({:?}): {e}", program))?;

    #[cfg(windows)]
    let job = attach_kill_on_close_job(&child);
    #[cfg(not(windows))]
    let job = ();

    Ok((child, job))
}

pub fn detect_local_ips() -> Vec<String> {
    let mut ips: Vec<String> = Vec::new();

    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("10.255.255.255:1").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip().to_string();
                if !ip.starts_with("127.") && !ip.starts_with("169.254.") && !ip.contains(':') {
                    ips.push(ip);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        if let Ok(out) = Command::new("ipconfig")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("IPv4") {
                    if let Some((_, rhs)) = line.split_once(':') {
                        let candidate = rhs
                            .trim()
                            .trim_end_matches("(Preferred)")
                            .trim()
                            .to_string();
                        if !candidate.is_empty()
                            && !candidate.starts_with("127.")
                            && !candidate.starts_with("169.254.")
                            && !ips.contains(&candidate)
                        {
                            ips.push(candidate);
                        }
                    }
                }
            }
        }
    }

    if ips.is_empty() {
        ips.push("127.0.0.1".to_string());
    }
    ips
}

fn pick_free_port(lan: bool) -> u16 {
    let host = if lan { "0.0.0.0" } else { "127.0.0.1" };
    if let Ok(listener) = TcpListener::bind(format!("{host}:8000")) {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    if let Ok(listener) = TcpListener::bind(format!("{host}:0")) {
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
                    let bin_dir = bin.parent().map(|p| p.to_path_buf());
                    return Ok((bin, vec![], work_dir, bin_dir));
                }
            }
        }
    }

    let sidecar_dir = find_sidecar_root()
        .ok_or_else(|| "Folder python-sidecar dan sidecar_entry.py tidak ditemukan.".to_string())?;
    let entry_script = sidecar_dir.join("sidecar_entry.py");
    let work_dir = sidecar_dir.join("work");

    let mut python_candidates = vec![
        sidecar_dir.join(".venv").join("Scripts").join("python.exe"),
        sidecar_dir.join(".venv").join("bin").join("python"),
    ];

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
