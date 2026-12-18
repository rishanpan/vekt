// Terminal sessions stay alive in the background. X hides the panel, the
// trash icon kills the selected process.
import "@xterm/xterm/css/xterm.css";

import { attachTerminalFim } from "./fim-terminal.js";

export function createTerminalBridge(ipc, fim, cwd) {
  const sessions = new Map();
  const themeColors = () => {
    const css = getComputedStyle(document.documentElement);
    return {
      background: css.getPropertyValue("--panel").trim() || "#18191d",
      foreground: css.getPropertyValue("--fg").trim() || "#c7c9d1",
      cursor: css.getPropertyValue("--accent").trim() || "#6e9fff",
      selectionBackground: "#507ab06b",
    };
  };
  let activeId = "",
    unlistenPromise = null,
    observer = null;
  const dimensions = (term) => ({
    cols: Math.min(400, Math.max(20, term.cols)),
    rows: Math.min(200, Math.max(8, term.rows)),
  });
  const profiles = new Set(["powershell", "cmd"]); // grows once the shell list is known
  const allowProfiles = (ids) => ids.forEach((id) => profiles.add(id));
  const active = () => sessions.get(activeId);
  const disconnectObserver = () => {
    observer?.disconnect();
    observer = null;
  };
  async function listenOnce() {
    if (!unlistenPromise)
      unlistenPromise = import("@tauri-apps/api/event").then(({ listen }) =>
        listen("vekt-terminal", (event) => {
          const payload = event.payload || {},
            s = sessions.get(payload.session_id);
          if (!s) return;
          if (payload.kind === "data") {
            const hex = String(payload.data || "");
            if (/^(?:[\da-f]{2})*$/i.test(hex))
              s.term.write(Uint8Array.from(hex.match(/.{2}/g) || [], (h) => parseInt(h, 16)));
          } else if (payload.kind === "exit" || payload.kind === "error") {
            if (payload.kind === "error")
              s.term.writeln("\r\n[Terminal: " + String(payload.data).slice(0, 240) + "]");
            else s.term.writeln("\r\n[Shell exited]");
            s.ghost?.dispose();
            s.ghost = null;
            s.running = false;
            s.exited = true;
          }
        }),
      );
    try {
      await unlistenPromise;
    } catch (e) {
      unlistenPromise = null;
      throw e;
    }
  }
  function attach(host) {
    disconnectObserver();
    const s = active();
    if (!s || !host) return;
    // Each PTY owns its own xterm root. Move the old one out instead of
    // disposing it, otherwise a new CMD tab shows the old PowerShell output.
    if (
      s.term.element &&
      (host.children.length !== 1 || host.firstElementChild !== s.term.element)
    ) {
      host.replaceChildren(s.term.element);
    }
    s.fit.fit();
    const resize = () => {
      if (!s.running) return;
      s.fit.fit();
      void ipc("terminal_resize", {
        sessionId: s.id,
        ...dimensions(s.term),
      }).catch(() => {});
    };
    observer = new ResizeObserver(resize);
    observer.observe(host);
    s.term.focus();
  }
  async function create(project, host, profile = "powershell") {
    if (!profiles.has(profile)) throw new Error("Unsupported terminal shell");
    if (sessions.size >= 8)
      throw new Error("Maximum eight terminal sessions. Terminate a session first.");
    await listenOnce();
    const [{ Terminal }, { FitAddon }] = await Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
    ]);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "Cascadia Code,Consolas,monospace",
      fontSize: 13,
      lineHeight: 1.22,
      scrollback: 8000,
      theme: {
        ...themeColors(),
        black: "#131019",
        red: "#ee9caf",
        green: "#a9d8bb",
        yellow: "#efd19b",
        blue: "#9ec2fb",
        magenta: "#d5a5ff",
        cyan: "#b6e5e6",
        white: "#d9dce3",
        brightBlack: "#81788f",
      },
      allowTransparency: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const id = "term-" + crypto.randomUUID();
    const s = { id, project, profile, term, fit, running: false };
    sessions.set(id, s);
    activeId = id;
    // Open creates its own xterm root; make sure old sessions aren't painted above it.
    host.replaceChildren();
    term.open(host);
    attach(host);
    const write = (input) => {
      if (!s.running) return;
      void ipc("terminal_write", { sessionId: id, data: input }).catch((error) =>
        s.term.writeln("\r\n[Input error: " + String(error) + "]"),
      );
    };
    if (fim) s.ghost = attachTerminalFim({
      term, client: fim, shell: profile, cwd, write,
      running: () => s.running && activeId === s.id,
    });
    term.onData((input) => {
      if (!s.running) return;
      s.ghost?.input(input);
      write(input);
    });
    try {
      await ipc("terminal_start", {
        projectId: project,
        sessionId: id,
        profile,
        ...dimensions(term),
      });
      s.running = !s.exited;
      s.term.writeln(
        "\x1b[90mVEKT · " + profile + " · your local workspace · user-controlled\x1b[0m",
      );
    } catch (error) {
      sessions.delete(id);
      s.ghost?.dispose();
      term.dispose();
      activeId = "";
      throw error;
    }
    return id;
  }
  async function ensure(project, host) {
    if (!host) return;
    let s = active();
    if (!s || s.project !== project) {
      s = [...sessions.values()].find((x) => x.project === project);
    }
    if (s) {
      activeId = s.id;
      attach(host);
      return;
    }
    await create(project, host, "powershell");
  }
  function reconnect(project, host) {
    const s = active();
    if (s?.project === project) attach(host);
    else if (host) {
      const match = [...sessions.values()].find((x) => x.project === project);
      if (match) {
        activeId = match.id;
        attach(host);
      }
    }
  }
  function hide() {
    active()?.ghost?.dismiss();
    disconnectObserver();
  } // leaves all shell processes alive
  async function terminate(id = activeId) {
    const s = sessions.get(id);
    if (!s) return;
    if (s.running) await ipc("terminal_stop", { sessionId: id });
    sessions.delete(id);
    s.ghost?.dispose();
    s.term.dispose();
    disconnectObserver();
    if (activeId === id) activeId = [...sessions.keys()].at(-1) || "";
  }
  async function restart(project, host) {
    const profile = active()?.profile || "powershell";
    await terminate();
    await create(project, host, profile);
  }
  function select(id, project, host) {
    const s = sessions.get(id);
    if (!s || s.project !== project) throw new Error("Unknown terminal session");
    activeId = id;
    attach(host);
  }
  async function stop() {
    for (const id of [...sessions.keys()]) await terminate(id);
  }
  const list = (project) =>
    [...sessions.values()]
      .filter((s) => s.project === project)
      .map((s) => ({ id: s.id, profile: s.profile, running: s.running }));
  return {
    ensure,
    reconnect,
    create,
    select,
    hide,
    terminate,
    restart,
    stop,
    list,
    allowProfiles,
    setTheme() {
      for (const s of sessions.values())
        s.term.options.theme = { ...s.term.options.theme, ...themeColors() };
    },
    get activeId() {
      return activeId;
    },
    get active() {
      return !!active()?.running;
    },
    get projectId() {
      return active()?.project || "";
    },
  };
}
