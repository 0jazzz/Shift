import { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Terminal, Download, Check, X, AlertTriangle, Loader2, HardDrive, ArrowRight, RotateCw } from 'lucide-react'

interface DownloadStatus {
    percent: number
    status: 'pending' | 'downloading' | 'extracting' | 'done' | 'error'
    message?: string
}

interface FirstRunModalProps {
    missingDeps: string[]
    onDismiss: () => void
}

const DEP_INFO: Record<string, { name: string; desc: string; size: string }> = {
    ffmpeg: { name: 'FFmpeg', desc: 'Video/Audio processing engine', size: '~85MB' },
    exiftool: { name: 'ExifTool', desc: 'Universal metadata reader/writer', size: '~6MB' },
    imagemagick: { name: 'ImageMagick', desc: 'Image manipulation toolkit', size: '~15MB' },
    pandoc: { name: 'Pandoc', desc: 'Document conversion engine', size: '~35MB' },
    xpdf: { name: 'Xpdf Tools', desc: 'PDF to text extraction', size: '~10MB' },
    pdf2docx: { name: 'pdf2docx', desc: 'Python PDF to DOCX converter', size: '~15MB' },
}

export default function FirstRunModal({ missingDeps, onDismiss }: FirstRunModalProps) {
    const [downloads, setDownloads] = useState<Record<string, DownloadStatus>>({})
    const [isDownloading, setIsDownloading] = useState(false)
    const [logs, setLogs] = useState<string[]>(['[INIT] Dependency check complete.'])
    const logRef = useRef<HTMLDivElement>(null)

    const addLog = (msg: string) => {
        setLogs(prev => {
            const lastLog = prev[prev.length - 1]
            if (
                lastLog &&
                lastLog.includes('Downloading') &&
                msg.includes('Downloading') &&
                lastLog.split(']')[0] === msg.split(']')[0]
            ) {
                return [...prev.slice(0, -1), msg]
            }
            return [...prev.slice(-60), msg]
        })
    }

    // Auto-scroll log to bottom
    useEffect(() => {
        if (logRef.current) {
            logRef.current.scrollTop = logRef.current.scrollHeight
        }
    }, [logs])

    useEffect(() => {
        const initial: Record<string, DownloadStatus> = {}
        missingDeps.forEach(dep => {
            initial[dep.toLowerCase()] = { percent: 0, status: 'pending' }
        })
        setDownloads(initial)
    }, [missingDeps])

    useEffect(() => {
        if (!window.electron?.receive) return

        const handler = (data: {
            type?: string
            dependency?: string
            depName?: string
            percent?: number
            status?: DownloadStatus['status']
            message?: string
        }) => {
            if (data.type !== 'downloadProgress') return
            const depKey = (data.dependency || data.depName || '').toLowerCase()
            if (!depKey) return
            const pct = typeof data.percent === 'number' ? data.percent : 0
            const inferredStatus: DownloadStatus['status'] =
                data.status || (pct >= 100 ? 'done' : pct >= 99 ? 'extracting' : 'downloading')

            setDownloads(prev => ({
                ...prev,
                [depKey]: {
                    percent: pct,
                    status: inferredStatus,
                    message: data.message,
                },
            }))

            const statusText =
                inferredStatus === 'downloading'
                    ? `Downloading... ${pct}%`
                    : inferredStatus === 'error'
                        ? `ERROR: ${data.message || 'Download failed'}`
                        : inferredStatus.toUpperCase()
            addLog(`[${depKey.toUpperCase()}] ${statusText}`)
        }

        window.electron.receive('fromMain', handler)
        return () => window.electron?.removeListener?.('fromMain', handler)
    }, [])

    const runDownloads = async (targets: string[]) => {
        if (!window.electron?.invoke || targets.length === 0) return
        setIsDownloading(true)
        addLog(`[SYS] Starting download for ${targets.length} ${targets.length === 1 ? 'dependency' : 'dependencies'}...`)

        setDownloads(prev => {
            const next = { ...prev }
            for (const dep of targets) {
                next[dep.toLowerCase()] = { percent: 0, status: 'downloading' }
            }
            return next
        })

        let failedCount = 0
        await Promise.all(
            targets.map(async dep => {
                const key = dep.toLowerCase()
                addLog(`[${key.toUpperCase()}] Initiating download...`)
                try {
                    const res = await window.electron.invoke<{ success?: boolean; error?: string }>(
                        'downloadDependency',
                        dep,
                    )
                    if (!res?.success) {
                        failedCount += 1
                        const errMsg = res?.error || 'Installation failed'
                        setDownloads(prev => ({
                            ...prev,
                            [key]: { percent: 0, status: 'error', message: errMsg },
                        }))
                        addLog(`[${key.toUpperCase()}] ERROR: ${errMsg}`)
                    } else {
                        setDownloads(prev => ({
                            ...prev,
                            [key]: { percent: 100, status: 'done' },
                        }))
                        addLog(`[${key.toUpperCase()}] Installed successfully.`)
                    }
                } catch (err) {
                    failedCount += 1
                    const errMsg = err instanceof Error ? err.message : String(err)
                    setDownloads(prev => ({
                        ...prev,
                        [key]: { percent: 0, status: 'error', message: errMsg },
                    }))
                    addLog(`[${key.toUpperCase()}] ERROR: ${errMsg}`)
                }
            }),
        )

        if (failedCount === 0) {
            addLog('[SYS] All dependencies installed. Ready to continue.')
        } else {
            addLog(`[SYS] Finished with ${failedCount} failed ${failedCount === 1 ? 'download' : 'downloads'}.`)
        }
        setIsDownloading(false)
    }

    const depKeys = missingDeps.map(d => d.toLowerCase())
    const failedDeps = missingDeps.filter(d => downloads[d.toLowerCase()]?.status === 'error')
    const allDone = !isDownloading && depKeys.length > 0 && depKeys.every(k => downloads[k]?.status === 'done')
    const hasErrors = failedDeps.length > 0

    if (missingDeps.length === 0) return null

    return (
        <AnimatePresence>
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed top-10 inset-x-0 bottom-0 bg-black/80 z-50 flex items-center justify-center p-4 font-mono"
            >
                <motion.div
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.95, opacity: 0 }}
                    className="bg-[#0c0c0c] rounded-lg max-w-2xl w-full overflow-hidden shadow-2xl"
                >
                    {/* Header */}
                    <div className="bg-[#141414] p-3 flex items-center gap-3">
                        <div className="flex items-center gap-2 text-xs text-neutral-400">
                            <Terminal className="w-3.5 h-3.5" />
                            <span>SHIFT://DEPENDENCY_MANAGER</span>
                        </div>
                        <button
                            onClick={onDismiss}
                            title={allDone ? 'Continue' : 'Close'}
                            className="ml-auto p-1 rounded transition-none hover:bg-white/5 text-neutral-500 hover:text-white"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>

                    {/* System Status */}
                    <div className="bg-[#101010] p-3 text-xs">
                        <div className="flex items-center gap-4 text-neutral-500">
                            {allDone ? (
                                <span className="text-emerald-400">✓ ALL_DEPS_READY</span>
                            ) : (
                                <span className="text-amber-500">⚠ MISSING_DEPS: {missingDeps.length}</span>
                            )}
                            <span>|</span>
                            <span className="flex items-center gap-1">
                                <HardDrive className="w-3 h-3" />
                                STATUS: {isDownloading ? 'DOWNLOADING' : allDone ? 'READY' : hasErrors ? 'PARTIAL_ERROR' : 'AWAITING_ACTION'}
                            </span>
                        </div>
                    </div>

                    {/* Dependency List */}
                    <div className="p-4 space-y-2 max-h-64 overflow-y-auto custom-scrollbar">
                        {missingDeps.map(dep => {
                            const key = dep.toLowerCase()
                            const info = DEP_INFO[key] || { name: dep, desc: 'Conversion tool', size: '?' }
                            const status = downloads[key] || { percent: 0, status: 'pending' }

                            return (
                                <div key={dep} className="bg-[#141414] rounded p-3 flex items-center gap-4">
                                    {/* Status Icon */}
                                    <div className="w-8 h-8 rounded bg-[#1c1c1c] flex items-center justify-center shrink-0">
                                        {status.status === 'done' && <Check className="w-4 h-4 text-emerald-400" />}
                                        {status.status === 'error' && <AlertTriangle className="w-4 h-4 text-red-400" />}
                                        {status.status === 'pending' && <Download className="w-4 h-4 text-neutral-600" />}
                                        {(status.status === 'downloading' || status.status === 'extracting') && (
                                            <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />
                                        )}
                                    </div>

                                    {/* Info */}
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="text-sm font-medium text-white">{info.name}</span>
                                            <span className="text-[10px] text-neutral-500 bg-[#1a1a1a] px-1.5 py-0.5 rounded">{info.size}</span>
                                        </div>
                                        <div className="text-xs text-neutral-500 mt-0.5 truncate">
                                            {status.status === 'error' && status.message ? (
                                                <span className="text-red-400">{status.message}</span>
                                            ) : (
                                                info.desc
                                            )}
                                        </div>

                                        {/* Progress Bar */}
                                        {(status.status === 'downloading' || status.status === 'extracting') && (
                                            <div className="mt-2 h-1 bg-[#1a1a1a] rounded-full overflow-hidden">
                                                <motion.div
                                                    className="h-full bg-blue-500"
                                                    initial={{ width: 0 }}
                                                    animate={{ width: `${status.percent}%` }}
                                                    transition={{ duration: 0.25 }}
                                                />
                                            </div>
                                        )}
                                    </div>

                                    {/* Status Text */}
                                    <div className="text-xs text-right shrink-0">
                                        {status.status === 'pending' && <span className="text-neutral-600">WAITING</span>}
                                        {status.status === 'downloading' && <span className="text-blue-400 tabular-nums">{status.percent}%</span>}
                                        {status.status === 'extracting' && <span className="text-amber-400">EXTRACTING</span>}
                                        {status.status === 'done' && <span className="text-emerald-400">INSTALLED</span>}
                                        {status.status === 'error' && <span className="text-red-400">FAILED</span>}
                                    </div>
                                </div>
                            )
                        })}
                    </div>

                    {/* Terminal Log */}
                    <div ref={logRef} className="bg-[#080808] p-3 h-32 overflow-y-auto custom-scrollbar">
                        <div className="text-[10px] text-neutral-600 space-y-0.5">
                            {logs.map((log, i) => (
                                <div key={i} className="font-mono">
                                    <span className="text-neutral-700">{new Date().toLocaleTimeString()}</span>{' '}
                                    <span className={log.includes('ERROR') ? 'text-red-400' : log.includes('SYS') ? 'text-blue-400' : 'text-neutral-500'}>
                                        {log}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="bg-[#121212] p-4 flex items-center justify-between gap-3">
                        <div className="text-xs text-neutral-500">
                            {allDone
                                ? 'All tools installed and ready.'
                                : 'Dependencies will be installed locally to .bin'}
                        </div>
                        <div className="flex items-center gap-2">
                            {hasErrors && !isDownloading && (
                                <button
                                    type="button"
                                    onClick={onDismiss}
                                    className="px-3.5 py-2 rounded text-xs font-medium bg-[#1c1c1c] hover:bg-[#262626] text-neutral-300 transition-none"
                                >
                                    CONTINUE ANYWAY
                                </button>
                            )}
                            {allDone ? (
                                <button
                                    type="button"
                                    onClick={onDismiss}
                                    className="px-4 py-2 rounded text-xs font-medium flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white transition-none"
                                >
                                    <span>CONTINUE</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => void runDownloads(hasErrors ? failedDeps : missingDeps)}
                                    disabled={isDownloading}
                                    className={`px-4 py-2 rounded text-xs font-medium flex items-center gap-2 transition-none ${
                                        isDownloading
                                            ? 'bg-blue-500/20 text-blue-400 cursor-wait'
                                            : 'bg-blue-600 text-white hover:bg-blue-500'
                                    }`}
                                >
                                    {isDownloading ? (
                                        <>
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                            <span>DOWNLOADING...</span>
                                        </>
                                    ) : hasErrors ? (
                                        <>
                                            <RotateCw className="w-3.5 h-3.5" />
                                            <span>RETRY FAILED</span>
                                        </>
                                    ) : (
                                        <>
                                            <Download className="w-3.5 h-3.5" />
                                            <span>INSTALL ALL</span>
                                        </>
                                    )}
                                </button>
                            )}
                        </div>
                    </div>
                </motion.div>
            </motion.div>
        </AnimatePresence>
    )
}
