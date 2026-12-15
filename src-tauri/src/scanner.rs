use crate::DependencyStatus;
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, RwLock},
    time::{Duration, Instant},
};

static ENGINE: Mutex<()> = Mutex::new(());
static UPDATE_LOCK: RwLock<()> = RwLock::new(());

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const CLAMD_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

struct ClamdHandle {
    child: Child,
    conf_path: PathBuf,
    last_used: Instant,
    active_scans: usize,
}

static CLAMD: Mutex<Option<ClamdHandle>> = Mutex::new(None);

struct ClamdTarget {
    clamd_exe: PathBuf,
    clamdscan_exe: PathBuf,
    db_dir: PathBuf,
    data_dir: PathBuf,
    working_dir: Option<PathBuf>,
    ld_library_path: Option<PathBuf>,
    certs_dir: Option<PathBuf>,
}

/// Cleanly stops any Shift-managed ClamAV daemon process so it never lingers
/// in RAM after app exit or before a signature database update.
pub fn shutdown() {
    if let Ok(mut guard) = CLAMD.lock() {
        if let Some(mut handle) = guard.take() {
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
    }
}

/// Per-user directory where Shift stores its managed ClamAV installation and/or
/// user-writable signature database.
pub fn install_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            return Some(PathBuf::from(local_app_data).join("Shift").join("clamav"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            return Some(
                PathBuf::from(profile)
                    .join("AppData")
                    .join("Local")
                    .join("Shift")
                    .join("clamav"),
            );
        }
        Some(crate::primary_bin_dir().join("clamav"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share/shift/clamav"))
    }
}

#[cfg(target_os = "windows")]
pub fn ensure_windows_config(data_dir: &Path, bin_dir: &Path) -> Result<(PathBuf, PathBuf), String> {
    let db_dir = data_dir.join("db");
    std::fs::create_dir_all(&db_dir)
        .map_err(|e| format!("Could not create ClamAV database folder: {e}"))?;

    let conf_path = data_dir.join("freshclam.conf");
    let db_line = db_dir.to_string_lossy().replace('\\', "/");
    let mut conf = format!(
        "DatabaseDirectory \"{db_line}\"\nDatabaseMirror database.clamav.net\n"
    );
    let certs_dir = bin_dir.join("certs");
    if certs_dir.is_dir() {
        let certs_line = certs_dir.to_string_lossy().replace('\\', "/");
        conf.push_str(&format!("CVDCertsDirectory \"{certs_line}\"\n"));
    }

    let needs_write = std::fs::read_to_string(&conf_path)
        .map(|existing| existing != conf)
        .unwrap_or(true);
    if needs_write {
        std::fs::write(&conf_path, conf)
            .map_err(|e| format!("Could not write freshclam.conf: {e}"))?;
    }

    Ok((db_dir, conf_path))
}

#[cfg(target_os = "windows")]
fn find_windows_clamav() -> Option<(PathBuf, PathBuf)> {
    let user_dir = install_dir();

    // 1. Shift's managed per-user installation
    if let Some(ref dir) = user_dir {
        if dir.join("clamscan.exe").is_file() {
            return Some((dir.clone(), dir.clone()));
        }
    }

    // 2. Standard system-wide Windows installs (MSI / winget / Chocolatey)
    let mut system_candidates = Vec::new();
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        system_candidates.push(PathBuf::from(pf).join("ClamAV"));
    }
    if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
        system_candidates.push(PathBuf::from(pf86).join("ClamAV"));
    }
    if let Some(pd) = std::env::var_os("ProgramData") {
        system_candidates.push(
            PathBuf::from(pd)
                .join("chocolatey")
                .join("lib")
                .join("clamav")
                .join("tools"),
        );
    }
    for sys_dir in system_candidates {
        if sys_dir.join("clamscan.exe").is_file() {
            let data_dir = user_dir.clone().unwrap_or_else(|| sys_dir.clone());
            return Some((sys_dir, data_dir));
        }
    }

    // 3. PATH lookup
    if let Ok(exe) = which::which("clamscan") {
        if let Some(parent) = exe.parent() {
            let bin_dir = parent.to_path_buf();
            let data_dir = user_dir.unwrap_or_else(|| bin_dir.clone());
            return Some((bin_dir, data_dir));
        }
    }

    None
}

// Prefer the per-user installation; never look for binaries beside the input file.
#[cfg(not(target_os = "windows"))]
fn local() -> Option<PathBuf> {
    let dir = install_dir()?;
    dir.join("usr/bin/clamscan").is_file().then_some(dir)
}

fn has_definitions(db_dir: &Path) -> bool {
    std::fs::read_dir(db_dir)
        .ok()
        .map(|entries| {
            entries.flatten().any(|entry| {
                entry
                    .path()
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|ext| {
                        ext.eq_ignore_ascii_case("cvd") || ext.eq_ignore_ascii_case("cld")
                    })
            })
        })
        .unwrap_or(false)
}

fn definitions_are_stale(db_dir: &Path) -> bool {
    let newest = std::fs::read_dir(db_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("cvd") || ext.eq_ignore_ascii_case("cld")
                })
        })
        .filter_map(|entry| entry.metadata().ok()?.modified().ok())
        .max();

    match newest {
        Some(modified) => modified
            .elapsed()
            .map(|age| age > Duration::from_secs(7 * 24 * 60 * 60))
            .unwrap_or(false),
        None => true,
    }
}

fn find_clamd_target() -> Option<ClamdTarget> {
    #[cfg(target_os = "windows")]
    {
        let (bin_dir, data_dir) = find_windows_clamav()?;
        let clamd_exe = bin_dir.join("clamd.exe");
        let clamdscan_exe = bin_dir.join("clamdscan.exe");
        if !clamd_exe.is_file() || !clamdscan_exe.is_file() {
            return None;
        }
        let (db_dir, _) = ensure_windows_config(&data_dir, &bin_dir).ok()?;
        let certs_dir = bin_dir.join("certs");
        Some(ClamdTarget {
            clamd_exe,
            clamdscan_exe,
            db_dir,
            data_dir,
            working_dir: Some(bin_dir),
            ld_library_path: None,
            certs_dir: certs_dir.is_dir().then_some(certs_dir),
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        // 1. Shift's per-user Linux installation (~/.local/share/shift/clamav)
        if let Some(dir) = local() {
            let clamd_exe = [dir.join("usr/sbin/clamd"), dir.join("usr/bin/clamd")]
                .into_iter()
                .find(|p| p.is_file());
            let clamdscan_exe = dir.join("usr/bin/clamdscan");
            if let Some(clamd_exe) = clamd_exe {
                if clamdscan_exe.is_file() {
                    let lib_dir = dir.join("usr/lib");
                    let certs_dir = dir.join("etc/clamav/certs");
                    return Some(ClamdTarget {
                        clamd_exe,
                        clamdscan_exe,
                        db_dir: dir.join("db"),
                        data_dir: dir,
                        working_dir: None,
                        ld_library_path: lib_dir.is_dir().then_some(lib_dir),
                        certs_dir: certs_dir.is_dir().then_some(certs_dir),
                    });
                }
            }
        }

        // 2. System-wide Linux ClamAV (clamd is often in /usr/sbin, outside default PATH)
        let clamd_exe = which::which("clamd").ok().or_else(|| {
            [
                PathBuf::from("/usr/sbin/clamd"),
                PathBuf::from("/sbin/clamd"),
                PathBuf::from("/usr/bin/clamd"),
            ]
            .into_iter()
            .find(|p| p.is_file())
        })?;
        let clamdscan_exe = which::which("clamdscan").ok().or_else(|| {
            [PathBuf::from("/usr/bin/clamdscan")]
                .into_iter()
                .find(|p| p.is_file())
        })?;
        let db_dir = [
            PathBuf::from("/var/lib/clamav"),
            PathBuf::from("/usr/local/share/clamav"),
        ]
        .into_iter()
        .find(|p| has_definitions(p))?;
        let data_dir = install_dir().unwrap_or_else(|| std::env::temp_dir().join("shift-clamav"));
        Some(ClamdTarget {
            clamd_exe,
            clamdscan_exe,
            db_dir,
            data_dir,
            working_dir: None,
            ld_library_path: None,
            certs_dir: None,
        })
    }
}

#[cfg(target_os = "windows")]
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(stripped);
    }
    path
}

struct ClamdScanGuard;

impl Drop for ClamdScanGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = CLAMD.lock() {
            if let Some(handle) = guard.as_mut() {
                handle.active_scans = handle.active_scans.saturating_sub(1);
                handle.last_used = Instant::now();
            }
        }
    }
}

fn ping_clamd(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        if stream.write_all(b"PING\n").is_ok() {
            let mut buf = [0u8; 16];
            if let Ok(n) = stream.read(&mut buf) {
                return std::str::from_utf8(&buf[..n])
                    .map(|s| s.trim() == "PONG")
                    .unwrap_or(false);
            }
        }
    }
    false
}

fn ensure_clamd_running(target: &ClamdTarget) -> Result<(PathBuf, ClamdScanGuard), String> {
    let mut guard = CLAMD.lock().map_err(|_| "ClamAV daemon lock poisoned.")?;
    if let Some(handle) = guard.as_mut() {
        if matches!(handle.child.try_wait(), Ok(None)) {
            handle.active_scans += 1;
            handle.last_used = Instant::now();
            return Ok((handle.conf_path.clone(), ClamdScanGuard));
        }
        // Previous child exited unexpectedly; clean up and restart.
        *guard = None;
    }

    std::fs::create_dir_all(&target.data_dir)
        .map_err(|e| format!("Could not create ClamAV config directory: {e}"))?;

    // Reserve an ephemeral localhost port so we never clash with another clamd instance.
    let port = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not bind local port for clamd: {e}"))?
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    // Cap worker threads so scans are fast without saturating the user's PC.
    let max_threads = (std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        / 2)
    .clamp(2, 4);

    let conf_path = target.data_dir.join("clamd.conf");
    let db_line = target.db_dir.to_string_lossy().replace('\\', "/");
    let conf = format!(
        "DatabaseDirectory \"{db_line}\"\n\
         TCPSocket {port}\n\
         TCPAddr 127.0.0.1\n\
         MaxThreads {max_threads}\n\
         ScanArchive yes\n\
         AlertEncrypted yes\n\
         AlertExceedsMax yes\n\
         MaxFileSize 512M\n\
         MaxScanSize 1024M\n\
         MaxRecursion 16\n\
         MaxScanTime 120000\n\
         Foreground yes\n"
    );
    std::fs::write(&conf_path, conf)
        .map_err(|e| format!("Could not write clamd.conf: {e}"))?;

    let mut cmd = Command::new(&target.clamd_exe);
    cmd.arg(format!("--config-file={}", conf_path.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(ref wd) = target.working_dir {
        cmd.current_dir(wd);
    }
    if let Some(ref ld) = target.ld_library_path {
        cmd.env("LD_LIBRARY_PATH", ld);
    }
    if let Some(ref certs) = target.certs_dir {
        cmd.env("CVD_CERTS_DIR", certs);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start clamd: {e}"))?;

    // Wait for clamd to finish loading signatures and answer PING with PONG.
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut ready = false;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("clamd exited during startup ({status})"));
        }
        if ping_clamd(port) {
            ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Timed out waiting for clamd to load definitions".into());
    }

    *guard = Some(ClamdHandle {
        child,
        conf_path: conf_path.clone(),
        last_used: Instant::now(),
        active_scans: 1,
    });

    // Lightweight idle watchdog: frees RAM automatically after 5 minutes without scans.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(30));
        let Ok(mut guard) = CLAMD.lock() else { break };
        match guard.as_mut() {
            None => break,
            Some(handle) => {
                if handle.active_scans == 0 && handle.last_used.elapsed() >= CLAMD_IDLE_TIMEOUT {
                    let _ = handle.child.kill();
                    let _ = handle.child.wait();
                    *guard = None;
                    break;
                }
            }
        }
    });

    Ok((conf_path, ClamdScanGuard))
}

fn command(update: bool) -> Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let name = if update { "freshclam.exe" } else { "clamscan.exe" };
        let mut cmd = if let Some((bin_dir, data_dir)) = find_windows_clamav() {
            let mut c = Command::new(bin_dir.join(name));
            c.current_dir(&bin_dir);
            let certs_dir = bin_dir.join("certs");
            if certs_dir.is_dir() {
                c.env("CVD_CERTS_DIR", &certs_dir);
            }
            if let Ok((db_dir, conf_path)) = ensure_windows_config(&data_dir, &bin_dir) {
                if update {
                    c.arg(format!("--config-file={}", conf_path.display()));
                } else {
                    c.arg("-d").arg(db_dir);
                }
            }
            c
        } else {
            Command::new(name)
        };
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.env("LC_ALL", "C");
        cmd
    }

    #[cfg(not(target_os = "windows"))]
    {
        let name = if update { "freshclam" } else { "clamscan" };
        let mut cmd = if let Some(dir) = local() {
            let mut c = Command::new(dir.join("usr/bin").join(name));
            c.env("LD_LIBRARY_PATH", dir.join("usr/lib"))
                .env("CVD_CERTS_DIR", dir.join("etc/clamav/certs"));
            if update {
                c.arg(format!(
                    "--config-file={}",
                    dir.join("freshclam.conf").display()
                ));
            } else {
                c.arg("-d").arg(dir.join("db"));
            }
            c
        } else {
            Command::new(name)
        };
        cmd.env("LC_ALL", "C");
        cmd
    }
}

pub fn status() -> DependencyStatus {
    let version = command(false)
        .arg("-V")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    DependencyStatus {
        name: "ClamAV".into(),
        found: version.is_some(),
        version,
    }
}

fn run_freshclam_locked() -> Result<(), String> {
    let output = command(true)
        .output()
        .map_err(|_| "Install ClamAV first in Settings → Dependencies.".to_owned())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = stderr
            .lines()
            .chain(stdout.lines())
            .rev()
            .find(|line| !line.trim().is_empty())
            .map(|line| line.trim().chars().take(200).collect::<String>());
        return Err(match detail {
            Some(msg) => format!("Definition update failed: {msg}"),
            None => "Update failed. Check your internet connection and try again.".to_owned(),
        });
    }
    Ok(())
}

pub fn update_definitions_sync() -> Result<DependencyStatus, String> {
    let _write_guard = UPDATE_LOCK
        .try_write()
        .map_err(|_| "ClamAV is busy scanning.")?;
    let _guard = ENGINE.try_lock().map_err(|_| "ClamAV is busy.")?;
    // Stop any running clamd so freshclam can update DB files cleanly and the
    // next scan loads the fresh signatures.
    shutdown();
    run_freshclam_locked()?;
    Ok(status())
}

#[tauri::command]
pub async fn update_clamav() -> Result<DependencyStatus, String> {
    tauri::async_runtime::spawn_blocking(update_definitions_sync)
        .await
        .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize, Debug)]
pub struct Report {
    verdict: &'static str,
    details: String,
}

fn classify(code: Option<i32>, output: &str, warnings: bool) -> &'static str {
    match code {
        Some(1)
            if output.contains("Heuristics.Encrypted") || output.contains("Heuristics.Limits.") =>
        {
            "incomplete"
        }
        Some(1) => "detected",
        Some(0)
            if !warnings
                && !output.contains("WARNING:")
                && !output.contains("ERROR:")
                && (output.lines().any(|line| line.trim() == "Scanned files: 1")
                    || (output.lines().any(|line| line.trim().ends_with(": OK"))
                        && output.lines().any(|line| line.trim() == "Infected files: 0"))) =>
        {
            "clear"
        }
        _ => "incomplete",
    }
}

fn scan(path: &Path) -> Result<Report, String> {
    let file = path
        .canonicalize()
        .map_err(|_| "File is no longer accessible.")?;
    #[cfg(target_os = "windows")]
    let file = strip_verbatim(file);

    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 512 * 1024 * 1024 {
        return Err("Choose a nonempty file up to 512 MiB. This file was not scanned.".into());
    }

    // Use the on-demand local clamd daemon + multithreaded clamdscan on both
    // Windows and Linux so the 3.6M signature DB loads once and subsequent/concurrent
    // scans finish in ~50ms. Falls back transparently to clamscan if unavailable.
    if let Some(target) = find_clamd_target() {
        if !has_definitions(&target.db_dir) {
            let _write_guard = UPDATE_LOCK
                .write()
                .map_err(|_| "ClamAV lock poisoned.")?;
            if !has_definitions(&target.db_dir) {
                shutdown();
                run_freshclam_locked()?;
            }
        }

        if definitions_are_stale(&target.db_dir) {
            return Ok(Report {
                verdict: "incomplete",
                details: "Virus definitions are older than 7 days. Click \"Update definitions\" in Settings → Dependencies.".into(),
            });
        }

        let _read_guard = UPDATE_LOCK
            .read()
            .map_err(|_| "ClamAV lock poisoned.")?;

        if let Ok((conf_path, _scan_guard)) = ensure_clamd_running(&target) {
            let mut cmd = Command::new(&target.clamdscan_exe);
            cmd.arg(format!("--config-file={}", conf_path.display()))
                .args(["--multiscan", "--stdout"])
                .arg(&file)
                .env("LC_ALL", "C");
            if let Some(ref wd) = target.working_dir {
                cmd.current_dir(wd);
            }
            if let Some(ref ld) = target.ld_library_path {
                cmd.env("LD_LIBRARY_PATH", ld);
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            let output = cmd.output().map_err(|_| "Could not start clamdscan.")?;
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let verdict = classify(output.status.code(), &stdout, !stderr.trim().is_empty());
            return Ok(Report {
                verdict,
                details: format!("{stdout}\n{stderr}")
                    .trim()
                    .chars()
                    .take(8000)
                    .collect(),
            });
        }
    }

    // Fallback: standalone clamscan
    let _guard = ENGINE.lock().map_err(|_| "ClamAV lock poisoned.")?;
    let output = command(false)
        .args([
            "--scan-archive=yes",
            "--archive-verbose",
            "--alert-encrypted=yes",
            "--alert-exceeds-max=yes",
            "--max-filesize=512M",
            "--max-scansize=1024M",
            "--max-recursion=16",
            "--max-scantime=120000",
            "--fail-if-cvd-older-than=7",
        ])
        .arg(file)
        .output()
        .map_err(|_| {
            "Could not start clamscan. Install ClamAV and update its definitions in Settings."
        })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let verdict = classify(output.status.code(), &stdout, !stderr.trim().is_empty());
    Ok(Report {
        verdict,
        details: format!("{stdout}\n{stderr}")
            .trim()
            .chars()
            .take(8000)
            .collect(),
    })
}

#[tauri::command]
pub async fn scan_file(path: String) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_false_clear() {
        for (code, text) in [
            (1, "Heuristics.Encrypted.Zip"),
            (1, "Heuristics.Limits.Exceeded.MaxFileSize"),
            (2, "Error"),
            (0, "Scanned files: 0"),
            (0, "Infected files: 0"),
        ] {
            assert_eq!(classify(Some(code), text, false), "incomplete");
        }
        assert_eq!(classify(Some(0), "Scanned files: 1", true), "incomplete");
        assert_eq!(
            classify(
                Some(0),
                "C:\\test\\clean.zip: OK\r\n\r\n----------- SCAN SUMMARY -----------\r\nInfected files: 0",
                false
            ),
            "clear"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn strips_windows_verbatim_prefix() {
        assert_eq!(
            strip_verbatim(PathBuf::from(r"\\?\C:\Users\Test\file.pdf")),
            PathBuf::from(r"C:\Users\Test\file.pdf")
        );
        assert_eq!(
            strip_verbatim(PathBuf::from(r"\\?\UNC\server\share\file.pdf")),
            PathBuf::from(r"\\server\share\file.pdf")
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "downloads official Windows ClamAV, updates definitions, and scans a clean file"]
    fn windows_clamav_install_and_scan() {
        if !status().found {
            crate::downloader::handle_download_dependency("clamav".to_string()).unwrap();
        }
        let st = status();
        println!("ClamAV status: {st:?}");
        assert!(st.found, "ClamAV should be detected after install");

        let sample = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let report = tauri::async_runtime::block_on(scan_file(
            sample.to_string_lossy().into_owned(),
        ))
        .unwrap();
        println!("Scan report: {report:?}");
        assert_eq!(report.verdict, "clear", "Expected clean verdict for Cargo.toml");

        // Second scan should reuse the warm clamd daemon and finish in < 1 second.
        let t0 = Instant::now();
        let report2 = tauri::async_runtime::block_on(scan_file(
            sample.to_string_lossy().into_owned(),
        ))
        .unwrap();
        let elapsed = t0.elapsed();
        println!("Warm clamd scan took {elapsed:?}: {report2:?}");
        assert_eq!(report2.verdict, "clear");
        assert!(elapsed.as_secs() < 5, "Warm clamd scan should be fast, took {elapsed:?}");

        shutdown();
    }

    #[test]
    #[ignore = "requires ClamAV and two local fixtures"]
    fn local_zip_scan() {
        for (key, expected) in [
            ("SHIFT_TEST_EICAR", "detected"),
            ("SHIFT_TEST_NORMAL", "clear"),
        ] {
            let report =
                tauri::async_runtime::block_on(scan_file(std::env::var(key).unwrap())).unwrap();
            println!("{report:?}");
            assert_eq!(report.verdict, expected);
        }
    }
}
