import { useRef, useState } from 'react'
import { Monitor, Minus, X, Square, Settings, Activity, Cpu, Terminal, Clock } from 'lucide-react'
import { useAppStore } from '../store/appStore'
import { invoke } from '@tauri-apps/api/core'

function TitlebarDocumentName({ text }: { text: string }) {
    const [hovered, setHovered] = useState(false)
    const [truncated, setTruncated] = useState(false)
    const textRef = useRef<HTMLSpanElement>(null)

    const onEnter = () => {
        if (textRef.current) {
            setTruncated(textRef.current.scrollWidth > textRef.current.clientWidth + 1)
        }
        setHovered(true)
    }

    const showExpanded = hovered && truncated

    return (
        <div
            className="relative max-w-[300px] h-7 flex items-center justify-center"
            onMouseEnter={onEnter}
            onMouseLeave={() => setHovered(false)}
        >
            <span
                ref={textRef}
                className={`block truncate font-sans text-xs font-medium text-neutral-300 transition-opacity duration-150 ${
                    showExpanded ? 'opacity-0' : 'opacity-100'
                }`}
            >
                {text}
            </span>
            <div
                className={`absolute left-1/2 -translate-x-1/2 top-0 h-full flex items-center z-50 whitespace-nowrap bg-[#0a0a0a] px-3 transition-opacity duration-150 ${
                    showExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
            >
                <span className="font-sans text-xs font-medium text-neutral-100">{text}</span>
            </div>
        </div>
    )
}

export default function Header({ activeDocument }: { activeDocument?: string | null }) {
    const toggleSettings = useAppStore(state => state.toggleSettings)
    const toggleLogs = useAppStore(state => state.toggleLogs)
    const toggleArchive = useAppStore(state => state.toggleArchive)
    const isLogsOpen = useAppStore(state => state.isLogsOpen)
    const isArchiveOpen = useAppStore(state => state.isArchiveOpen)
    const taskCount = useAppStore(state => state.tasks.length)
    const activeCount = useAppStore(state => state.tasks.reduce(
        (count, task) => count + (task.status === 'converting' ? 1 : 0),
        0,
    ))
    const logCount = useAppStore(state => state.logs.length)

    const handleMinimize = () => invoke('window_minimize')
    const handleMaximize = () => invoke('window_maximize')
    const handleClose = () => invoke('window_close')

    return (
        <div
            className="relative h-10 shrink-0 bg-[#0a0a0a] flex items-center px-4 justify-between font-mono text-xs select-none"
            onPointerDown={(e) => {
                // Start drag if we didn't click a button or interactive element
                if (!(e.target as HTMLElement).closest('button')) {
                    invoke('window_start_dragging')
                }
            }}
        >
            {/* Left: Logo & Status */}
            <div className="flex items-center gap-6 flex-1 min-w-0">
                <div className="flex items-center gap-2.5 flex-shrink-0">
                    <div className="w-6 h-6 rounded bg-[#161616] flex items-center justify-center">
                        <Monitor className="w-3 h-3 text-blue-400" />
                    </div>
                    <span className="font-medium text-neutral-300 tracking-wider">SHIFT</span>
                    <span className="text-[10px] text-neutral-600 bg-[#111] px-1.5 py-0.5 rounded">v1.0.0</span>
                </div>

                <div className="h-4 w-px bg-[#222] flex-shrink-0" />

                {/* System Status */}
                <div className="flex items-center gap-2 text-neutral-500 overflow-hidden">
                    <div className="flex items-center gap-1.5 px-2 py-1 border border-transparent flex-shrink-0">
                        <Activity className={`w-3 h-3 ${activeCount > 0 ? 'text-green-500 animate-pulse' : 'text-neutral-600'}`} />
                        <span className="truncate">{activeCount > 0 ? `ACTIVE:${activeCount}` : 'IDLE'}</span>
                    </div>
                    <div className="flex items-center gap-1.5 px-2 py-1 border border-transparent flex-shrink-0">
                        <Cpu className="w-3 h-3" />
                        <span className="truncate">QUEUE:{taskCount}</span>
                    </div>
                    <button
                        id="tour-logs-button"
                        onClick={toggleLogs}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs font-mono transition-none cursor-pointer flex-shrink-0 ${
                            isLogsOpen
                                ? 'bg-[#1e1e1e] text-white'
                                : 'text-neutral-400 hover:text-white hover:bg-[#161616]'
                        }`}
                    >
                        <Terminal className="w-3 h-3" />
                        <span className="truncate">LOGS{logCount > 0 ? `:${logCount}` : ''}</span>
                    </button>
                    <button
                        id="tour-archive-button"
                        onClick={toggleArchive}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs font-mono transition-none cursor-pointer flex-shrink-0 ${
                            isArchiveOpen
                                ? 'bg-[#1e1e1e] text-white'
                                : 'text-neutral-400 hover:text-white hover:bg-[#161616]'
                        }`}
                    >
                        <Clock className="w-3 h-3" />
                        <span className="truncate">ARCHIVE</span>
                    </button>
                </div>
            </div>

            {/* Center: Active Document Title (when inside PDF Studio) */}
            {activeDocument && (
                <div className="hidden md:flex absolute left-1/2 -translate-x-1/2 items-center">
                    <TitlebarDocumentName text={activeDocument} />
                </div>
            )}

            {/* Right: Controls */}
            <div className="flex items-center gap-3 flex-shrink-0 ml-6">
                <button
                    aria-label="Open settings"
                    title="Settings"
                    onClick={toggleSettings}
                    className="p-1.5 hover:bg-[#1a1a1a] rounded transition-none text-neutral-400 hover:text-white"
                >
                    <Settings className="w-3.5 h-3.5" />
                </button>

                <div className="h-4 w-px bg-[#222]" />

                <div className="flex items-center gap-2">
                    <button onClick={handleMinimize} className="p-1.5 hover:bg-[#1a1a1a] rounded transition-none text-neutral-400 hover:text-white">
                        <Minus className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleMaximize} className="p-1.5 hover:bg-[#1a1a1a] rounded transition-none text-neutral-400 hover:text-white">
                        <Square className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleClose} className="p-1.5 hover:bg-red-500/20 rounded transition-none text-neutral-400 hover:text-red-400 group">
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>
        </div>
    )
}
