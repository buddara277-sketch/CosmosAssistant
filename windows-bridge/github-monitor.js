"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const INTERVAL_MS = 15 * 60 * 1000;
const DATA_DIR = path.join(process.env.USERPROFILE || process.env.HOME || process.cwd(), ".cosmos-pc-bridge");
const STATE_FILE = path.join(DATA_DIR, "github-monitor.json");
const LOG_DIR = path.join(DATA_DIR, "github-logs");
const MAX_EVENTS = 50;

let timer = null;
let checking = false;
let state = {
  initialized: false,
  enabled: true,
  lastCheckAt: null,
  lastError: "",
  repositories: [],
  runs: {},
  events: []
};

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    state = { ...state, ...saved, runs: saved.runs || {}, events: Array.isArray(saved.events) ? saved.events : [] };
  } catch {}
}

function saveState() {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const temp = STATE_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(temp, STATE_FILE);
}

function runGh(args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const limit = 12 * 1024 * 1024;
    child.stdout.on("data", chunk => { if (stdout.length < limit) stdout += chunk.toString("utf8"); });
    child.stderr.on("data", chunk => { if (stderr.length < 200000) stderr += chunk.toString("utf8"); });
    const watchdog = setTimeout(() => child.kill(), timeout);
    child.once("error", error => {
      clearTimeout(watchdog);
      reject(new Error("Не удалось запустить GitHub CLI (gh). Проверь установку и PATH: " + error.message));
    });
    child.once("close", code => {
      clearTimeout(watchdog);
      if (code !== 0) return reject(new Error((stderr || "gh завершился с кодом " + code).trim()));
      resolve(stdout.trim());
    });
  });
}

async function addEvent(run, repository) {
  const event = {
    id: String(run.id),
    repository,
    name: run.name || "GitHub Actions",
    branch: run.head_branch || "",
    conclusion: run.conclusion || "unknown",
    url: run.html_url || "",
    completedAt: run.updated_at || new Date().toISOString(),
    createdAt: run.created_at || "",
    artifacts: [],
    logPath: ""
  };
  try {
    if (run.conclusion === "success") {
      const output = await runGh([
        "api",
        "repos/" + repository + "/actions/runs/" + run.id + "/artifacts",
        "--jq",
        ".artifacts[] | {id,name,size_in_bytes,expired,created_at,expires_at} | @base64"
      ], 45000);
      event.artifacts = output.split(/\r?\n/).filter(Boolean).map(line => {
        try { return JSON.parse(Buffer.from(line, "base64").toString("utf8")); } catch { return null; }
      }).filter(Boolean);
    } else if (run.conclusion === "failure" || run.conclusion === "timed_out") {
      const logs = await runGh(["run", "view", String(run.id), "--repo", repository, "--log"], 90000);
      if (logs) {
        fs.mkdirSync(LOG_DIR, { recursive: true });
        const logFile = path.join(LOG_DIR, repository.replace(/[^a-zA-Z0-9._-]/g, "_") + "-" + run.id + ".log");
        fs.writeFileSync(logFile, logs.slice(0, 5 * 1024 * 1024), "utf8");
        event.logPath = logFile;
      }
    }
  } catch (error) {
    event.detailsError = error.message || "Не удалось получить артефакты или журналы.";
  }
  state.events.unshift(event);
  state.events = state.events.slice(0, MAX_EVENTS);
}

async function checkNow() {
  if (checking) return status();
  checking = true;
  try {
    const repoOutput = await runGh(["api", "user/repos?per_page=100", "--jq", ".[].full_name"]);
    const repositories = repoOutput.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const nextRuns = {};
    let newlyCompleted = 0;
    let activeRuns = 0;

    for (const repository of repositories) {
      try {
        const output = await runGh([
          "api",
          "repos/" + repository + "/actions/runs?per_page=10",
          "--jq",
          ".workflow_runs[] | {id,name,head_branch,status,conclusion,html_url,created_at,updated_at} | @base64"
        ], 45000);
        for (const line of output.split(/\r?\n/).filter(Boolean)) {
          let run;
          try { run = JSON.parse(Buffer.from(line, "base64").toString("utf8")); } catch { continue; }
          const id = String(run.id);
          const previous = state.runs[id];
          nextRuns[id] = {
            id,
            repository,
            name: run.name || "GitHub Actions",
            branch: run.head_branch || "",
            status: run.status || "unknown",
            conclusion: run.conclusion || "",
            url: run.html_url || "",
            createdAt: run.created_at || "",
            updatedAt: run.updated_at || ""
          };
          if (run.status === "completed") {
            const updated = Date.parse(run.updated_at || run.created_at || "");
            const completedInWindow = Number.isFinite(updated) && Date.now() - updated <= 15 * 60 * 1000;
            const hasDetails = state.events.some(event => String(event.id) === id);
            if (completedInWindow && !hasDetails) await addEvent(run, repository);
            if (state.initialized && (!previous || previous.status !== "completed")) newlyCompleted++;
          } else {
            activeRuns++;
          }
        }
      } catch (error) {
        // Keep the last known runs for a repository when a temporary API error occurs.
        for (const [id, previous] of Object.entries(state.runs)) {
          if (previous.repository === repository && !nextRuns[id]) nextRuns[id] = previous;
        }
      }
    }

    state.repositories = repositories;
    state.runs = nextRuns;
    state.lastCheckAt = new Date().toISOString();
    state.lastError = "";
    if (!state.initialized) {
      state.initialized = true;
      state.events.unshift({
        id: "baseline-" + Date.now(),
        repository: "Cosmos Assistant",
        name: "Первичная синхронизация завершена",
        branch: "",
        conclusion: "baseline",
        url: "https://github.com/",
        completedAt: state.lastCheckAt,
        createdAt: state.lastCheckAt,
        detail: "Найдено репозиториев: " + repositories.length + ". Старые сборки не отправлены в уведомления."
      });
      state.events = state.events.slice(0, MAX_EVENTS);
    }
    saveState();
    return { ...status(), newlyCompleted, activeRuns };
  } catch (error) {
    state.lastCheckAt = new Date().toISOString();
    state.lastError = error.message || "Ошибка проверки GitHub.";
    try { saveState(); } catch {}
    return status();
  } finally {
    checking = false;
  }
}

function status() {
  const runs = Object.values(state.runs);
  const recentActivity = runs.filter(run => {
    if (run.status !== "completed") return true;
    const updated = Date.parse(run.updatedAt || run.createdAt || "");
    return Number.isFinite(updated) && Date.now() - updated <= 15 * 60 * 1000;
  }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map(run => {
    const details = state.events.find(event => String(event.id) === String(run.id));
    return { ...run, artifacts: details?.artifacts || [], logPath: details?.logPath || "", detailsError: details?.detailsError || "" };
  });
  return {
    enabled: Boolean(state.enabled),
    initialized: Boolean(state.initialized),
    intervalMinutes: INTERVAL_MS / 60000,
    checking,
    lastCheckAt: state.lastCheckAt,
    lastError: state.lastError,
    repositoryCount: state.repositories.length,
    activeRuns: runs.filter(run => run.status !== "completed").length,
    recentActivity,
    recentEvents: state.events.slice(0, 12),
    repositories: state.repositories
  };
}

function schedule() {
  if (timer) clearInterval(timer);
  timer = null;
  if (state.enabled) timer = setInterval(() => { checkNow().catch(() => {}); }, INTERVAL_MS);
}

function start() {
  loadState();
  schedule();
  if (state.enabled) checkNow().catch(() => {});
}

function setEnabled(enabled) {
  state.enabled = Boolean(enabled);
  saveState();
  schedule();
  if (state.enabled) checkNow().catch(() => {});
  return status();
}

module.exports = { start, status, checkNow, setEnabled };