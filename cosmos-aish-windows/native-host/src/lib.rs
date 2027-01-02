//! Native Windows execution primitives for the AISH host adapter.
//!
//! This crate is deliberately not an agent runtime. It provides a narrow,
//! approval-gated PowerShell execution primitive to be called by the AISH
//! Windows tool adapter after AISH policy has produced an explicit approval.
//! No HTTP listener, shell-string interpolation, or implicit auto-approval
//! is implemented here.

#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use thiserror::Error;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::time::timeout;

#[cfg(windows)]
use std::mem::{size_of, zeroed};
#[cfg(windows)]
use std::ptr::null;
#[cfg(windows)]
use windows_sys::Win32::Foundation::CloseHandle;
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

const DEFAULT_TIMEOUT_SECS: u64 = 30;
const MAX_TIMEOUT_SECS: u64 = 300;
const DEFAULT_MAX_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
pub struct PowerShellRequest {
    /// Script text is passed as one PowerShell -Command argument. Callers must
    /// never interpolate untrusted values into this string.
    pub script: String,
    pub working_directory: PathBuf,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    #[serde(default = "default_output_limit")]
    pub max_output_bytes: usize,
}

fn default_timeout() -> u64 {
    DEFAULT_TIMEOUT_SECS
}
fn default_output_limit() -> usize {
    DEFAULT_MAX_OUTPUT_BYTES
}

/// Constructed only after the host has received an explicit allow-once
/// decision from its approval UI. It is intentionally not deserializable.
#[derive(Debug)]
pub struct ApprovedCommand {
    _private: (),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    AllowOnce,
    Deny,
}

#[derive(Debug, Default)]
pub struct ApprovalAuthority;

impl ApprovalAuthority {
    pub fn decide(&self, decision: ApprovalDecision) -> Result<ApprovedCommand, ExecutionError> {
        match decision {
            ApprovalDecision::AllowOnce => Ok(ApprovedCommand { _private: () }),
            ApprovalDecision::Deny => Err(ExecutionError::ApprovalDenied),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct PowerShellResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

#[derive(Debug, Error)]
pub enum ExecutionError {
    #[error("execution requires an explicit approval")]
    ApprovalDenied,
    #[error("script is empty")]
    EmptyScript,
    #[error("working directory does not exist or is not a directory")]
    InvalidWorkingDirectory,
    #[error("working directory is outside the configured workspace")]
    WorkspaceEscape,
    #[error("timeout must be between 1 and 300 seconds")]
    InvalidTimeout,
    #[error("output limit must be between 1 and 1048576 bytes")]
    InvalidOutputLimit,
    #[error("failed to start PowerShell: {0}")]
    Spawn(#[from] std::io::Error),
    #[error("failed to assign PowerShell process to a Windows Job Object: {0}")]
    JobAssignment(String),
}

/// Run PowerShell after a separate explicit approval decision.
/// Requested working directories must remain beneath workspace_root.
/// The child is killed when the future is cancelled.
pub async fn execute_powershell(
    request: PowerShellRequest,
    workspace_root: &Path,
    _approval: ApprovedCommand,
) -> Result<PowerShellResult, ExecutionError> {
    if request.script.trim().is_empty() {
        return Err(ExecutionError::EmptyScript);
    }
    if !(1..=MAX_TIMEOUT_SECS).contains(&request.timeout_seconds) {
        return Err(ExecutionError::InvalidTimeout);
    }
    if !(1..=MAX_OUTPUT_BYTES).contains(&request.max_output_bytes) {
        return Err(ExecutionError::InvalidOutputLimit);
    }

    let root = workspace_root
        .canonicalize()
        .map_err(|_| ExecutionError::InvalidWorkingDirectory)?;
    let cwd = request
        .working_directory
        .canonicalize()
        .map_err(|_| ExecutionError::InvalidWorkingDirectory)?;
    if !cwd.is_dir() {
        return Err(ExecutionError::InvalidWorkingDirectory);
    }
    if !cwd.starts_with(&root) {
        return Err(ExecutionError::WorkspaceEscape);
    }

    #[cfg(not(windows))]
    {
        let _ = (root, cwd);
        return Err(ExecutionError::Spawn(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "the Cosmos AISH host executor is Windows-only",
        )));
    }

    #[cfg(windows)]
    {
        let system_root = std::env::var_os("SystemRoot").ok_or_else(|| {
            ExecutionError::Spawn(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "SystemRoot is not defined",
            ))
        })?;
        let powershell = PathBuf::from(system_root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        let mut child = Command::new(powershell)
            .arg("-NoLogo")
            .arg("-NoProfile")
            .arg("-NonInteractive")
            .arg("-ExecutionPolicy")
            .arg("RemoteSigned")
            .arg("-Command")
            .arg(&request.script)
            .current_dir(&cwd)
            .env("COSMOS_AISH_WORKSPACE", &root)
            .kill_on_drop(true)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()?;

        // Attach the child to a Job Object so closing this handle also terminates
        // descendants that would otherwise outlive a cancelled/timed-out command.
        // Assignment happens immediately after spawn; this is process-tree
        // supervision, not a security sandbox or a pre-execution containment boundary.
        let job = match assign_process_to_kill_job(child.id().ok_or_else(|| {
            ExecutionError::JobAssignment("PowerShell did not expose a process id".to_string())
        })?) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(error);
            }
        };

        // Drain both pipes concurrently while retaining only the configured
        // byte budget. This avoids both pipe deadlocks and unbounded output
        // accumulation from verbose or hostile commands.
        let stdout_pipe = child.stdout.take().expect("stdout was piped");
        let stderr_pipe = child.stderr.take().expect("stderr was piped");
        let stdout_task = tokio::spawn(read_bounded(stdout_pipe, request.max_output_bytes));
        let stderr_task = tokio::spawn(read_bounded(stderr_pipe, request.max_output_bytes));

        let (status, timed_out) =
            match timeout(Duration::from_secs(request.timeout_seconds), child.wait()).await {
                Ok(wait_result) => (Some(wait_result?), false),
                Err(_) => {
                // kill_on_drop is a final safeguard; explicitly kill and reap
                // the direct child before collecting its output.
                let _ = child.kill().await;
                let _ = child.wait().await;
                    (None, true)
                }
            };

        // Closing the job kills any surviving descendants and releases inherited
        // pipe handles before we wait for the reader tasks.
        drop(job);
        let stdout = collect_reader(stdout_task).await;
        let stderr = collect_reader(stderr_task).await;
        Ok(PowerShellResult {
            exit_code: status.and_then(|value| value.code()),
            stdout: stdout.0,
            stderr: stderr.0,
            timed_out,
            stdout_truncated: stdout.1,
            stderr_truncated: stderr.1,
        })
    }
}

#[cfg(windows)]
struct WindowsKillJob(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Drop for WindowsKillJob {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_null() {
                // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: dropping the final job
                // handle terminates every process still assigned to this job.
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn assign_process_to_kill_job(pid: u32) -> Result<WindowsKillJob, ExecutionError> {
    use windows_sys::Win32::System::JobObjects::JOBOBJECT_EXTENDED_LIMIT_INFORMATION;
    use windows_sys::Win32::System::Threading::OpenProcess;

    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(ExecutionError::JobAssignment(
                std::io::Error::last_os_error().to_string(),
            ));
        }

        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if configured == 0 {
            let error = std::io::Error::last_os_error().to_string();
            let _ = CloseHandle(job);
            return Err(ExecutionError::JobAssignment(error));
        }

        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if process.is_null() {
            let error = std::io::Error::last_os_error().to_string();
            let _ = CloseHandle(job);
            return Err(ExecutionError::JobAssignment(error));
        }
        let assigned = AssignProcessToJobObject(job, process);
        let _ = CloseHandle(process);
        if assigned == 0 {
            let error = std::io::Error::last_os_error().to_string();
            let _ = CloseHandle(job);
            return Err(ExecutionError::JobAssignment(error));
        }
        Ok(WindowsKillJob(job))
    }
}

async fn read_bounded<R>(mut reader: R, limit: usize) -> (String, bool)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut kept = Vec::with_capacity(limit.min(64 * 1024));
    let mut buffer = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut buffer).await {
            Ok(0) => break,
            Ok(count) => {
                let remaining = limit.saturating_sub(kept.len());
                let take = remaining.min(count);
                kept.extend_from_slice(&buffer[..take]);
                if take < count {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (String::from_utf8_lossy(&kept).into_owned(), truncated)
}

async fn collect_reader(task: tokio::task::JoinHandle<(String, bool)>) -> (String, bool) {
    match timeout(Duration::from_secs(2), task).await {
        Ok(Ok(value)) => value,
        _ => (String::new(), true),
    }
}

fn bounded_text(bytes: &[u8], limit: usize) -> (String, bool) {
    let truncated = bytes.len() > limit;
    (
        String::from_utf8_lossy(&bytes[..bytes.len().min(limit)]).into_owned(),
        truncated,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_denial_is_rejected() {
        assert!(matches!(
            ApprovalAuthority::default().decide(ApprovalDecision::Deny),
            Err(ExecutionError::ApprovalDenied)
        ));
    }

    #[test]
    fn approval_requires_explicit_allow_once() {
        assert!(ApprovalAuthority::default()
            .decide(ApprovalDecision::AllowOnce)
            .is_ok());
    }

    #[test]
    fn output_is_bounded() {
        let (text, truncated) = bounded_text(b"abcdef", 3);
        assert_eq!(text, "abc");
        assert!(truncated);
    }

    #[test]
    fn request_defaults_are_bounded() {
        let request: PowerShellRequest =
            serde_json::from_str(r#"{"script":"Get-Date","working_directory":"."}"#)
                .expect("valid request");
        assert_eq!(request.timeout_seconds, DEFAULT_TIMEOUT_SECS);
        assert_eq!(request.max_output_bytes, DEFAULT_MAX_OUTPUT_BYTES);
    }
}
