import { motion, AnimatePresence } from 'framer-motion'
import { Terminal, X, Trash2, Copy, Check, Download } from 'lucide-react'
import { useAppStore } from '../store/appStore'
import { useRef, useEffect, useState } from 'react'
import { useFloatingPanelDrag } from '../hooks/useFloatingPanelDrag'

export default function LogsPanel() {
    const isLogsOpen = useAppStore(state => state.isLogsOpen)
    const toggleLogs = useAppStore(state => state.toggleLogs)
    const logs = useAppStore(state => state.logs)
    const clearLogs = useAppStore(state => state.clearLogs)
    const activeFloatingPanel = useAppStore(state => state.activeFloatingPanel)
    const bringToFront = useAppStore(state => state.bringToFront)
    const logRef = useRef<HTMLDivElement>(null)
    const [copied, setCopied] = useState(false)
    const { panelRef, startDrag } = useFloatingPanelDrag()

    const zIndex = activeFloatingPanel === 'logs' ? 60 : 50

    const follow = useRef(true)
    useEffect(() => {
        if (logRef.current && follow.current) {
            logRef.current.scrollTop = logRef.current.scrollHeight
        }
    }, [logs,isLogsOpen])

    const handleCopy = () => {
        navigator.clipboard.writeText(logs.join('\n'))
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
    }

    return (
        <AnimatePresence>
            {isLogsOpen && (
                <div
                    key="logs-wrapper"
                    style={{ zIndex }}
                    className="fixed inset-0 flex items-end justify-end p-4 pointer-events-none"
                >
                    <div role="dialog" aria-label="Logs" data-front={activeFloatingPanel === 'logs'} onPointerDownCapture={()=>{if(activeFloatingPanel !== 'logs') bringToFront('logs')}} ref={panelRef} className="floating-panel-position w-[min(550px,calc(100vw-2rem))] h-[min(340px,calc(100vh-2rem))] pointer-events-auto">
                    <motion.div
                        key="logs-panel"
                        initial={{ opacity: 0, scale: 0.99 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.99 }}
                        transition={{ duration: 0.12 }}
                        className="floating-panel-surface w-full h-full bg-[#0a0a0a] border border-[#222] rounded-lg shadow-[0_8px_30px_rgba(0,0,0,0.8)] font-mono text-xs flex flex-col overflow-hidden"
                    >
                        <div className="panel-bar" onPointerDown={startDrag}>
                            <Terminal size={16} className="text-neutral-400"/>
                            <span>Activity logs</span>
                            <small>{logs.length} {logs.length === 1 ? 'entry' : 'entries'}</small>
                            <div onPointerDown={(e) => e.stopPropagation()}>
                                <button
                                    type="button"
                                    onClick={handleCopy}
                                    className="p-1 hover:bg-[#1a1a1a] rounded transition-none text-neutral-500 hover:text-white"
                                    title="Copy logs"
                                >
                                    {copied ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
                                </button>
                                <button
                                    type="button"
                                    title="Save logs" onClick={async () => {
                                        if (window.electron?.invoke) {
                                            const content = logs.join('\n')
                                            const result = await window.electron.invoke('saveSilent', { type: 'logs', content })
                                            useAppStore.getState().addLog(result?.success ? `Logs saved: ${result.path}` : `Could not save logs: ${result?.error || 'Unknown error'}`)
                                        }
                                    }}
                                    className="p-1 hover:bg-[#1a1a1a] rounded transition-none text-neutral-500 hover:text-white group relative"
                                >
                                    <Download size={15}/>
                                </button>
                                <button
                                    type="button"
                                    onClick={clearLogs}
                                    className="p-1 hover:bg-[#1a1a1a] rounded transition-none text-neutral-500 hover:text-white"
                                    title="Clear logs"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                    type="button"
                                    aria-label="Close logs" title="Close" onClick={toggleLogs}
                                    className="p-1 hover:bg-[#1a1a1a] rounded transition-none text-neutral-500 hover:text-white"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>

                        {/* Log Content */}
                        <div
                            ref={logRef}
                            onScroll={({currentTarget:n})=>{follow.current=n.scrollHeight-n.scrollTop-n.clientHeight<24}}
                            className="flex-1 overflow-y-auto select-text p-3 space-y-0.5 custom-scrollbar overscroll-contain"
                        >
                            {logs.length === 0 ? (
                                <div className="panel-empty"><Terminal size={22}/><strong>No activity yet</strong>Conversion details will appear here.</div>
                            ) : (
                                logs.map((log, i) => {
                                    const [,time,message] = /^\[([^\]]+)\] (.*)$/s.exec(log) || ['', '', log]
                                    const color = /ERROR|FAIL/.test(message) ? 'text-red-300' : /SUCCESS|DONE/.test(message) ? 'text-emerald-300' : 'text-neutral-300'
                                    return <div className={`log-row ${color}`} key={i}><time>{time}</time><span>{message}</span></div>
                                })
                            )}
                        </div>
                    </motion.div>
                    </div>
                </div>
            )}
        </AnimatePresence>
    )
}
