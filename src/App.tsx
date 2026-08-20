import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useShallow } from 'zustand/react/shallow'
import {
    AlertTriangle,
    CheckCircle2,
    Files,
    Gauge,
    LoaderCircle,
    Pause,
    Play,
    ShieldCheck,
    Square,
    Trash2,
    X,
} from 'lucide-react'
import Header from './components/Header'
import HeroDropZone from './components/HeroDropZone'
import SettingsDrawer from './components/SettingsDrawer'
import SmartDropdown from './components/SmartDropdown'
import TaskList from './components/TaskList'
import { useAppStore, type Task } from './store/appStore'

const FirstRunModal = lazy(() => import('./components/FirstRunModal'))
const Onboarding = lazy(() => import('./components/Onboarding'))
const LogsPanel = lazy(() => import('./components/LogsPanel'))
const ArchivePanel = lazy(() => import('./components/ArchivePanel'))
const MetadataModal = lazy(() => import('./components/MetadataModal'))

type InitNotice = { type: 'info' | 'warning'; message: string }
type ProgressUpdate = { id: string; updates: Partial<Task> }

const fallbackFormats = ['MP4', 'MKV', 'MP3', 'JPG', 'PNG', 'PDF', 'DOCX']

function App() {
    const {
        tasks,
        addTasks,
        updateTask,
        updateTasks,
        removeTask,
        clearCompleted,
        addLog,
        addToArchive,
        removeAllTasks,
        hasCompletedOnboarding,
        editingTaskId,
        setEditingTask,
        setOutputPath,
    } = useAppStore(useShallow(state => ({
        tasks: state.tasks,
        addTasks: state.addTasks,
        updateTask: state.updateTask,
        updateTasks: state.updateTasks,
        removeTask: state.removeTask,
        clearCompleted: state.clearCompleted,
        addLog: state.addLog,
        addToArchive: state.addToArchive,
        removeAllTasks: state.removeAllTasks,
        hasCompletedOnboarding: state.hasCompletedOnboarding,
        editingTaskId: state.editingTaskId,
        setEditingTask: state.setEditingTask,
        setOutputPath: state.setOutputPath,
    })))

    const [missingDeps, setMissingDeps] = useState<string[]>([])
    const [showFirstRun, setShowFirstRun] = useState(false)
    const [isConverting, setIsConverting] = useState(false)
    const [isPaused, setIsPaused] = useState(false)
    const [showQuitConfirm, setShowQuitConfirm] = useState(false)
    const [initNotice, setInitNotice] = useState<InitNotice | null>(null)
    const [batchFormat, setBatchFormat] = useState('Select')

    const shouldStop = useRef(false)
    const pausedRef = useRef(false)
    const pauseResolver = useRef<(() => void) | null>(null)
    const activeBatchIds = useRef<Set<string>>(new Set())
    const pendingProgress = useRef<Map<string, ProgressUpdate>>(new Map())
    const progressFrame = useRef<number | null>(null)

    const queueStats = useMemo(() => tasks.reduce(
        (stats, task) => {
            stats[task.status] += 1
            stats.totalBytes += task.originalSize || 0
            if ((task.status === 'ready' || task.status === 'error') && task.targetFormat !== 'Select') {
                stats.configured += 1
            }
            return stats
        },
        { ready: 0, converting: 0, done: 0, error: 0, configured: 0, totalBytes: 0 },
    ), [tasks])

    const overallProgress = useMemo(() => {
        if (!isConverting && !isPaused) return 0
        const activeTasks = tasks.filter(task => activeBatchIds.current.has(task.id))
        if (activeTasks.length === 0) return 0
        const total = activeTasks.reduce((sum, task) => sum + (task.status === 'done' ? 100 : task.progress), 0)
        return Math.round(total / activeTasks.length)
    }, [tasks, isConverting, isPaused])

    const batchOptions = useMemo(() => {
        const pending = tasks.filter(task => task.status === 'ready' || task.status === 'error')
        if (pending.length < 2) return []

        let common = pending[0].availableFormats?.length ? pending[0].availableFormats : fallbackFormats
        for (let index = 1; index < pending.length; index += 1) {
            const formats = pending[index].availableFormats?.length ? pending[index].availableFormats! : fallbackFormats
            common = common.filter(format => formats.includes(format))
        }
        return common
    }, [tasks])

    useEffect(() => {
        const scale = useAppStore.getState().uiScale
        if (scale !== 1) window.electron?.send?.('toMain', { type: 'setZoom', scale })

        let cancelled = false
        const checkDependencies = async () => {
            try {
                const missing = await window.electron?.invoke<string[]>('getMissingDependencies')
                if (cancelled || !Array.isArray(missing)) return
                setMissingDeps(missing)
                setShowFirstRun(missing.length > 0)
            } catch (error) {
                console.error('Failed to check dependencies:', error)
            }
        }
        void checkDependencies()
        return () => { cancelled = true }
    }, [])

    useEffect(() => {
        let cancelled = false
        const initializeDirectories = async () => {
            try {
                const status = await window.electron?.invoke<{ first_run: boolean; recreated: boolean; paths: string[] }>('initializeOutputDirectories')
                if (cancelled || !status?.paths || status.paths.length < 4) return

                setOutputPath('video', status.paths[0])
                setOutputPath('audio', status.paths[1])
                setOutputPath('image', status.paths[2])
                setOutputPath('doc', status.paths[3])

                if (status.first_run) {
                    setInitNotice({ type: 'info', message: 'Your Converted Files folders are ready.' })
                } else if (status.recreated) {
                    setInitNotice({ type: 'warning', message: 'The missing Converted Files folders were recreated.' })
                }
            } catch (error) {
                console.error('Failed to initialize output directories:', error)
            }
        }
        void initializeDirectories()
        return () => { cancelled = true }
    }, [setOutputPath])

    useEffect(() => {
        if (!window.electron?.receive) return

        const flushProgress = () => {
            const updates = Array.from(pendingProgress.current.values())
            pendingProgress.current.clear()
            progressFrame.current = null
            updateTasks(updates)
        }
        const handler = (data: { type?: string; taskId?: string; percent?: number; status?: Task['status'] }) => {
            if (data.type !== 'conversionProgress' || !data.taskId) return
            pendingProgress.current.set(data.taskId, {
                id: data.taskId,
                updates: {
                    progress: typeof data.percent === 'number' ? data.percent : 0,
                    status: data.status || 'converting',
                },
            })
            if (progressFrame.current === null) progressFrame.current = requestAnimationFrame(flushProgress)
        }

        window.electron.receive('fromMain', handler)
        return () => {
            window.electron?.removeListener?.('fromMain', handler)
            if (progressFrame.current !== null) cancelAnimationFrame(progressFrame.current)
            pendingProgress.current.clear()
        }
    }, [updateTasks])

    const handleFileDrop = useCallback(async (files: FileList) => {
        const existingPaths = new Set(useAppStore.getState().tasks.map(task => task.file.path))
        const incoming = Array.from(files).map(file => {
            const path = window.electron?.getPathForFile?.(file) || (file as File & { path?: string }).path || file.name
            return { file, path }
        }).filter(item => !existingPaths.has(item.path))

        if (incoming.length === 0) {
            addLog('No new files added — duplicate paths were skipped')
            return
        }

        const newTasks: Task[] = incoming.map(({ file, path }) => ({
            id: crypto.randomUUID(),
            file: { name: file.name, path },
            status: 'ready',
            progress: 0,
            targetFormat: 'Select',
            originalSize: Number(file.size) || 0,
        }))

        addTasks(newTasks)
        addLog(`Added ${newTasks.length} file${newTasks.length === 1 ? '' : 's'} to the queue`)

        const enriched = await Promise.all(newTasks.map(async (task, index): Promise<ProgressUpdate> => {
            const extension = task.file.name.split('.').pop()?.toLowerCase() || ''
            const sourceFile = incoming[index].file
            const updates: Partial<Task> = {}

            const [formatsResult, sizeResult] = await Promise.allSettled([
                window.electron?.invoke<string[]>('getTargetFormats', extension),
                task.file.path !== task.file.name
                    ? window.electron?.invoke<number>('getFileSize', task.file.path)
                    : Promise.resolve(Number(sourceFile.size) || 0),
            ])

            if (formatsResult.status === 'fulfilled' && Array.isArray(formatsResult.value) && formatsResult.value.length > 0) {
                updates.availableFormats = formatsResult.value
            }
            if (sizeResult.status === 'fulfilled' && typeof sizeResult.value === 'number') {
                updates.originalSize = sizeResult.value
            }
            return { id: task.id, updates }
        }))

        updateTasks(enriched)
    }, [addLog, addTasks, updateTasks])

    useEffect(() => {
        let unlisten: (() => void) | null = null
        const setupDropListener = async () => {
            unlisten = await getCurrentWindow().onDragDropEvent(event => {
                if (event.payload.type !== 'drop') return
                const mockFiles = event.payload.paths.map(path => ({
                    name: path.split('/').pop()?.split('\\').pop() || path,
                    path,
                    size: 0,
                }))
                void handleFileDrop(mockFiles as unknown as FileList)
            })
        }
        void setupDropListener().catch(error => console.error('Failed to register file drop:', error))
        return () => unlisten?.()
    }, [handleFileDrop])

    const handleFormatChange = useCallback((id: string, format: string) => {
        updateTask(id, { targetFormat: format })
    }, [updateTask])

    const handleBatchFormat = useCallback((format: string) => {
        setBatchFormat(format)
        const updates = useAppStore.getState().tasks
            .filter(task => task.status === 'ready' || task.status === 'error')
            .map(task => ({ id: task.id, updates: { targetFormat: format } }))
        updateTasks(updates)
    }, [updateTasks])

    const handlePauseOrQuit = () => {
        if (isPaused) {
            setShowQuitConfirm(true)
            return
        }
        setIsPaused(true)
        pausedRef.current = true
        addLog('Conversion paused')
    }

    const handleQuitConfirm = async () => {
        const { autoSaveLogs, logs } = useAppStore.getState()
        if (autoSaveLogs && logs.length > 0) {
            await window.electron?.invoke('saveSilent', { type: 'logs', content: logs.join('\n') })
        }
        shouldStop.current = true
        setIsPaused(false)
        pausedRef.current = false
        setShowQuitConfirm(false)
        removeAllTasks()
        pauseResolver.current?.()
    }

    const handleResume = () => {
        setIsPaused(false)
        pausedRef.current = false
        addLog('Conversion resumed')
        pauseResolver.current?.()
        pauseResolver.current = null
    }

    const handleConvertAll = async () => {
        const tasksToConvert = useAppStore.getState().tasks.filter(
            task => (task.status === 'ready' || task.status === 'error') && task.targetFormat !== 'Select',
        )
        if (tasksToConvert.length === 0 || isConverting) return

        const sessionId = crypto.randomUUID()
        activeBatchIds.current = new Set(tasksToConvert.map(task => task.id))
        setIsConverting(true)
        setIsPaused(false)
        pausedRef.current = false
        shouldStop.current = false
        addLog(`Starting ${tasksToConvert.length}-file conversion`)

        const currentOutputPaths = useAppStore.getState().outputPaths

        for (let index = 0; index < tasksToConvert.length; index += 1) {
            const task = tasksToConvert[index]
            if (shouldStop.current) break
            if (pausedRef.current) {
                await new Promise<void>(resolve => { pauseResolver.current = resolve })
                if (shouldStop.current) break
            }

            updateTask(task.id, { status: 'converting', progress: 0 })
            const format = task.targetFormat.toLowerCase()
            let outputDir = ''

            if (['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(format)) outputDir = currentOutputPaths.video
            else if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(format)) outputDir = currentOutputPaths.audio
            else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(format)) outputDir = currentOutputPaths.image
            else if (['pdf', 'docx', 'txt', 'md'].includes(format)) outputDir = currentOutputPaths.doc

            if (!outputDir.trim()) {
                const lastSlash = Math.max(task.file.path.lastIndexOf('/'), task.file.path.lastIndexOf('\\'))
                const sourceDir = lastSlash > 0 ? task.file.path.substring(0, lastSlash) : '.'
                let typeFolder = 'Documents'
                if (['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(format)) typeFolder = 'Videos'
                else if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(format)) typeFolder = 'Audio'
                else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(format)) typeFolder = 'Images'
                const separator = task.file.path.includes('\\') ? '\\' : '/'
                outputDir = `${sourceDir}${separator}Converted Files${separator}${typeFolder}`
            }

            try {
                const result = await window.electron.invoke('startConversion', {
                    taskId: task.id,
                    inputPath: task.file.path,
                    targetFormat: task.targetFormat,
                    outputDir,
                    metadata: task.metadata,
                }) as { success: boolean; error?: string; outputPath?: string; outputSize?: number }

                if (!result.success) {
                    updateTask(task.id, { status: 'error', progress: 0 })
                    addLog(`ERROR: ${task.file.name} — ${result.error || 'Conversion failed'}`)
                    continue
                }

                updateTask(task.id, {
                    status: 'done',
                    progress: 100,
                    outputPath: result.outputPath,
                    convertedSize: result.outputSize,
                })

                let type: 'video' | 'audio' | 'image' | 'doc' = 'doc'
                if (['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(format)) type = 'video'
                else if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(format)) type = 'audio'
                else if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(format)) type = 'image'

                addToArchive({
                    id: crypto.randomUUID(),
                    name: task.file.name,
                    format: task.targetFormat,
                    timestamp: Date.now(),
                    outputPath: result.outputPath || '',
                    type,
                    sessionId,
                    batchIndex: index + 1,
                    batchTotal: tasksToConvert.length,
                })
                addLog(`SUCCESS: ${task.file.name}`)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                updateTask(task.id, { status: 'error', progress: 0 })
                addLog(`ERROR: ${task.file.name} — ${message}`)
            }
        }

        if (shouldStop.current) {
            addLog('Batch conversion stopped')
            const converting = useAppStore.getState().tasks
                .filter(task => task.status === 'converting')
                .map(task => ({ id: task.id, updates: { status: 'ready' as const, progress: 0 } }))
            updateTasks(converting)
        } else {
            addLog('Batch conversion complete')
            const state = useAppStore.getState()
            if (state.autoSaveLogs && state.logs.length > 0) {
                void window.electron.invoke('saveSilent', { type: 'logs', content: state.logs.join('\n') })
                    .then(() => addLog('Logs saved'))
                    .catch(error => console.error(error))
            }
        }

        setIsConverting(false)
        setIsPaused(false)
        setShowQuitConfirm(false)
        pauseResolver.current = null
    }

    const totalSize = useMemo(() => {
        const bytes = queueStats.totalBytes
        if (!bytes) return 'Calculating size'
        const units = ['B', 'KB', 'MB', 'GB', 'TB']
        const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
        return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
    }, [queueStats.totalBytes])

    const canConvert = queueStats.configured > 0 && (!isConverting || isPaused)

    return (
        <div className="app-shell relative flex h-screen select-none flex-col overflow-hidden text-white">
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
                <div className="absolute -left-[15%] -top-[45%] h-[70%] w-[60%] rounded-full bg-violet-700/[0.09] blur-[120px]" />
                <div className="absolute -bottom-[45%] -right-[15%] h-[70%] w-[55%] rounded-full bg-cyan-600/[0.055] blur-[130px]" />
            </div>

            <Header />

            <main className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 sm:px-5 sm:pb-5 lg:px-7 lg:pt-5">
                {tasks.length === 0 && (
                    <div className="mb-5 shrink-0">
                        <div className="mb-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-violet-300/70">
                            <span className="h-px w-5 bg-violet-400/50" />
                            Conversion workspace
                        </div>
                        <h2 className="text-xl font-semibold tracking-[-0.035em] text-white/90 sm:text-2xl">Fast in. Clean out.</h2>
                        <p className="mt-1 text-xs text-white/35 sm:text-sm">One focused place for every file you need to move forward.</p>
                    </div>
                )}

                <HeroDropZone compact={tasks.length > 0} onFileDrop={handleFileDrop} />

                {tasks.length > 0 && (
                    <section className="mt-3.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.075] bg-black/20 shadow-[0_24px_80px_rgba(0,0,0,0.2)] backdrop-blur-sm">
                        <div className="flex min-h-[58px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.065] px-3.5 py-2.5 sm:px-4">
                            <div className="flex min-w-0 items-center gap-3">
                                <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/[0.08] bg-white/[0.04]">
                                    <Files className="h-3.5 w-3.5 text-violet-300" />
                                </div>
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <h2 className="text-[13px] font-semibold text-white/85">Conversion queue</h2>
                                        <span className="rounded-md bg-white/[0.055] px-1.5 py-0.5 font-mono text-[9px] tabular-nums text-white/35">{tasks.length}</span>
                                    </div>
                                    <p className="mt-0.5 text-[10px] text-white/30">
                                        {totalSize}
                                        {queueStats.done > 0 && ` · ${queueStats.done} complete`}
                                        {queueStats.error > 0 && ` · ${queueStats.error} need attention`}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-center gap-1.5 sm:gap-2">
                                {batchOptions.length > 0 && !isConverting && (
                                    <div className="mr-1 flex items-center gap-2">
                                        <span className="hidden text-[10px] font-medium text-white/30 lg:inline">Set all to</span>
                                        <SmartDropdown compact value={batchFormat} options={batchOptions} onChange={handleBatchFormat} align="right" />
                                    </div>
                                )}
                                {queueStats.done > 0 && (
                                    <button type="button" onClick={clearCompleted} className="queue-action" title="Clear completed files">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        <span className="hidden lg:inline">Clear done</span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={removeAllTasks}
                                    disabled={isConverting}
                                    className="queue-action hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                                    title={isConverting ? 'Queue is locked during conversion' : 'Clear queue'}
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span className="hidden lg:inline">Clear</span>
                                </button>
                            </div>
                        </div>

                        <TaskList tasks={tasks} onRemove={removeTask} onFormatChange={handleFormatChange} onEditMetadata={setEditingTask} />
                    </section>
                )}

                {tasks.length > 0 ? (
                    <footer className="mt-3 flex h-12 shrink-0 items-stretch gap-2.5">
                        <div className="hidden items-center gap-4 rounded-xl border border-white/[0.07] bg-white/[0.025] px-4 text-[10px] text-white/35 md:flex">
                            <span className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-400/70" />Local processing</span>
                            <span className="h-3 w-px bg-white/[0.08]" />
                            <span className="flex items-center gap-1.5"><Gauge className="h-3.5 w-3.5 text-violet-300/70" />{queueStats.configured} ready</span>
                        </div>

                        <button
                            type="button"
                            onClick={isPaused ? handleResume : handleConvertAll}
                            disabled={!canConvert}
                            className={`primary-action relative flex min-w-0 flex-1 items-center justify-center gap-2 overflow-hidden rounded-xl px-5 text-sm font-semibold ${
                                isConverting && !isPaused ? 'primary-action--running' : ''
                            }`}
                        >
                            {isConverting && !isPaused && (
                                <span
                                    className="absolute inset-y-0 left-0 origin-left bg-white/[0.075] transition-transform duration-100 ease-linear"
                                    style={{ width: '100%', transform: `scaleX(${overallProgress / 100})` }}
                                />
                            )}
                            <span className="relative flex items-center gap-2">
                                {isConverting && !isPaused ? (
                                    <LoaderCircle className="h-4 w-4 animate-spin" />
                                ) : isPaused ? (
                                    <Play className="h-4 w-4 fill-current" />
                                ) : (
                                    <Play className="h-4 w-4 fill-current" />
                                )}
                                {isConverting && !isPaused
                                    ? `Converting · ${overallProgress}%`
                                    : isPaused
                                        ? 'Resume conversion'
                                        : queueStats.configured > 0
                                            ? `Convert ${queueStats.configured} ${queueStats.configured === 1 ? 'file' : 'files'}`
                                            : 'Choose an output format'}
                            </span>
                        </button>

                        <AnimatePresence initial={false}>
                            {(isConverting || isPaused) && (
                                <motion.button
                                    type="button"
                                    initial={{ opacity: 0, width: 0 }}
                                    animate={{ opacity: 1, width: isPaused ? 112 : 96 }}
                                    exit={{ opacity: 0, width: 0 }}
                                    transition={{ duration: 0.16 }}
                                    onClick={handlePauseOrQuit}
                                    className={`flex items-center justify-center gap-2 overflow-hidden rounded-xl border text-xs font-medium transition-colors ${
                                        isPaused
                                            ? 'border-rose-400/25 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15'
                                            : 'border-white/[0.08] bg-white/[0.035] text-white/55 hover:bg-white/[0.065] hover:text-white'
                                    }`}
                                >
                                    {isPaused ? <Square className="h-3.5 w-3.5 fill-current" /> : <Pause className="h-3.5 w-3.5 fill-current" />}
                                    <span>{isPaused ? 'Stop batch' : 'Pause'}</span>
                                </motion.button>
                            )}
                        </AnimatePresence>
                    </footer>
                ) : (
                    <footer className="mt-4 flex shrink-0 items-center justify-center gap-4 text-[10px] text-white/25 sm:gap-6 sm:text-[11px]">
                        <span className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-400/60" />Files stay on this device</span>
                        <span className="h-3 w-px bg-white/[0.07]" />
                        <span className="flex items-center gap-1.5"><Gauge className="h-3.5 w-3.5 text-violet-300/60" />Hardware accelerated</span>
                    </footer>
                )}
            </main>

            <SettingsDrawer />

            <Suspense fallback={null}>
                <LogsPanel />
                <ArchivePanel />

                <AnimatePresence>
                    {editingTaskId && <MetadataModal />}
                </AnimatePresence>

                {showFirstRun && (
                    <FirstRunModal missingDeps={missingDeps} onDismiss={() => setShowFirstRun(false)} />
                )}

                {!hasCompletedOnboarding && !showFirstRun && (
                    <Onboarding onComplete={() => useAppStore.getState().completeOnboarding()} />
                )}
            </Suspense>

            <AnimatePresence>
                {showQuitConfirm && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-[120] grid place-items-center bg-black/65 p-4 backdrop-blur-md"
                        onClick={() => setShowQuitConfirm(false)}
                    >
                        <motion.div
                            initial={{ opacity: 0, y: 8, scale: 0.985 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 5, scale: 0.99 }}
                            transition={{ duration: 0.16 }}
                            onClick={event => event.stopPropagation()}
                            className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#12131a] p-5 shadow-[0_30px_100px_rgba(0,0,0,0.65)]"
                        >
                            <div className="flex items-start gap-3">
                                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-rose-400/20 bg-rose-500/10">
                                    <AlertTriangle className="h-4 w-4 text-rose-300" />
                                </div>
                                <div>
                                    <h3 className="text-base font-semibold text-white/90">Stop this batch?</h3>
                                    <p className="mt-1.5 text-xs leading-5 text-white/40">The active conversion will stop and the current queue will be cleared.</p>
                                </div>
                                <button type="button" onClick={() => setShowQuitConfirm(false)} className="icon-button -mr-1 -mt-1" aria-label="Close">
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                            <div className="mt-5 flex gap-2">
                                <button type="button" onClick={() => setShowQuitConfirm(false)} className="secondary-button flex-1">Keep paused</button>
                                <button type="button" onClick={handleQuitConfirm} className="danger-button flex-1">Stop and clear</button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            <AnimatePresence>
                {initNotice && (
                    <motion.button
                        type="button"
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 8 }}
                        onClick={() => setInitNotice(null)}
                        className="fixed bottom-5 left-1/2 z-[110] flex -translate-x-1/2 items-center gap-2.5 rounded-xl border border-white/[0.1] bg-[#171820]/95 px-3.5 py-2.5 text-xs text-white/65 shadow-2xl backdrop-blur-xl"
                    >
                        {initNotice.type === 'warning'
                            ? <AlertTriangle className="h-4 w-4 text-amber-300" />
                            : <CheckCircle2 className="h-4 w-4 text-emerald-300" />}
                        {initNotice.message}
                        <X className="ml-1 h-3.5 w-3.5 text-white/30" />
                    </motion.button>
                )}
            </AnimatePresence>
        </div>
    )
}

export default App
