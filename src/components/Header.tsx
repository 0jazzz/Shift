import { Activity, Clock3, Minus, Settings, Square, Terminal, X, Zap } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { useAppStore } from '../store/appStore'

export default function Header() {
    const toggleSettings = useAppStore(state => state.toggleSettings)
    const toggleLogs = useAppStore(state => state.toggleLogs)
    const toggleArchive = useAppStore(state => state.toggleArchive)
    const tasks = useAppStore(state => state.tasks)
    const logsCount = useAppStore(state => state.logs.length)
    const activeFloatingPanel = useAppStore(state => state.activeFloatingPanel)

    const activeCount = tasks.reduce((count, task) => count + (task.status === 'converting' ? 1 : 0), 0)
    const isBusy = activeCount > 0

    const handleMinimize = () => invoke('window_minimize')
    const handleMaximize = () => invoke('window_maximize')
    const handleClose = () => invoke('window_close')

    return (
        <header
            className="relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0a0b10]/90 px-3 text-xs backdrop-blur-xl"
            onPointerDown={(event) => {
                if (!(event.target as HTMLElement).closest('button')) {
                    invoke('window_start_dragging')
                }
            }}
        >
            <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className="flex shrink-0 items-center gap-2.5 pl-1">
                    <div className="grid h-7 w-7 place-items-center rounded-lg border border-violet-400/25 bg-gradient-to-br from-violet-500/25 to-cyan-400/10 shadow-[0_0_24px_rgba(124,92,255,0.12)]">
                        <Zap className="h-3.5 w-3.5 fill-violet-300 text-violet-300" />
                    </div>
                    <span className="text-[13px] font-semibold tracking-[0.16em] text-white">SHIFT</span>
                    <span className="rounded-md border border-white/[0.06] bg-white/[0.035] px-1.5 py-0.5 font-mono text-[9px] text-white/35">0.1</span>
                </div>

                <div className="mx-1 hidden h-4 w-px bg-white/[0.08] sm:block" />

                <div className="hidden min-w-0 items-center gap-1.5 sm:flex">
                    <div className={`status-pill ${isBusy ? 'status-pill--active' : ''}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${isBusy ? 'animate-pulse bg-emerald-400' : 'bg-white/25'}`} />
                        <span>{isBusy ? `${activeCount} active` : 'Ready'}</span>
                    </div>
                    {tasks.length > 0 && (
                        <div className="status-pill hidden lg:flex">
                            <Activity className="h-3 w-3" />
                            <span>{tasks.length} in queue</span>
                        </div>
                    )}
                </div>
            </div>

            <nav className="flex shrink-0 items-center gap-1" aria-label="Application tools">
                <button
                    id="tour-logs-button"
                    onClick={toggleLogs}
                    className={`titlebar-action ${activeFloatingPanel === 'logs' ? 'titlebar-action--active' : ''}`}
                    title="Activity logs"
                    aria-label="Open activity logs"
                >
                    <Terminal className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">Logs</span>
                    {logsCount > 0 && <span className="rounded bg-white/[0.07] px-1 text-[9px] text-white/45">{logsCount}</span>}
                </button>
                <button
                    id="tour-archive-button"
                    onClick={toggleArchive}
                    className={`titlebar-action ${activeFloatingPanel === 'archive' ? 'titlebar-action--active' : ''}`}
                    title="Conversion history"
                    aria-label="Open conversion history"
                >
                    <Clock3 className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">History</span>
                </button>
                <button onClick={toggleSettings} className="titlebar-action" title="Settings" aria-label="Open settings">
                    <Settings className="h-3.5 w-3.5" />
                </button>

                <div className="mx-1 h-4 w-px bg-white/[0.08]" />

                <button onClick={handleMinimize} className="window-action" title="Minimize" aria-label="Minimize window">
                    <Minus className="h-3.5 w-3.5" />
                </button>
                <button onClick={handleMaximize} className="window-action" title="Maximize" aria-label="Maximize window">
                    <Square className="h-3 w-3" />
                </button>
                <button onClick={handleClose} className="window-action window-action--close" title="Close" aria-label="Close window">
                    <X className="h-3.5 w-3.5" />
                </button>
            </nav>
        </header>
    )
}
