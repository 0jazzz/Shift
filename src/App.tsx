import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useShallow } from 'zustand/react/shallow'
import { Loader2, Play, Square, Trash2 } from 'lucide-react'
import Header from './components/Header'
import HeroDropZone from './components/HeroDropZone'
import SettingsDrawer from './components/SettingsDrawer'
import SplashScreen from './components/SplashScreen'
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

const outputCategory = (format: string): 'video' | 'audio' | 'image' | 'doc' => {
    if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv', 'flv'].includes(format)) return 'video'
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(format)) return 'audio'
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'ico', 'avif'].includes(format)) return 'image'
    return 'doc'
}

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
    const [showSplash, setShowSplash] = useState(false)
    const [splashReady, setSplashReady] = useState(true)
    const [splashKey, setSplashKey] = useState(0)
    const [onboardingKey, setOnboardingKey] = useState(0)

    const shouldStop = useRef(false)
    const conversionRunning = useRef(false)
    const activeTaskId = useRef<string | null>(null)
    const pausedRef = useRef(false)
    const pauseResolver = useRef<(() => void) | null>(null)
    const activeBatchIds = useRef<Set<string>>(new Set())
    const pendingProgress = useRef<Map<string, ProgressUpdate>>(new Map())
    const progressFrame = useRef<number | null>(null)

    const queueStats = useMemo(() => tasks.reduce(
        (stats, task) => {
            stats[task.status] += 1
            stats.totalBytes += task.originalSize || 0
            if ((task.status === 'ready' || task.status === 'error') && task.availableFormats?.includes(task.targetFormat)) {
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

        let common = pending[0].availableFormats ?? []
        for (let index = 1; index < pending.length; index += 1) {
            const formats = pending[index].availableFormats ?? []
            common = common.filter(format => formats.includes(format))
        }
        return common
    }, [tasks])

    useEffect(() => {
        const scale = useAppStore.getState().uiScale
        window.electron?.send?.('toMain', { type: 'setZoom', scale })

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

                const categories = ['video', 'audio', 'image', 'doc'] as const
                categories.forEach((category, index) => {
                    if (!useAppStore.getState().outputPaths[category].trim()) setOutputPath(category, status.paths[index])
                })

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
            const updates = Array.from(pendingProgress.current.values()).filter(update => update.id === activeTaskId.current)
            pendingProgress.current.clear()
            progressFrame.current = null
            updateTasks(updates)
        }
        const handler = (data: { type?: string; taskId?: string; percent?: number; status?: Task['status'] }) => {
            if (data.type !== 'conversionProgress' || !data.taskId || data.taskId !== activeTaskId.current) return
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
        }).filter(item => {
            if (existingPaths.has(item.path)) return false
            existingPaths.add(item.path)
            return true
        })

        if (incoming.length === 0) {
            addLog('No new files added — duplicate paths were skipped')
            return
        }

        const newTasks: Task[] = incoming.map(({ file, path }) => ({
            id: crypto.randomUUID(),
            file: { name: file.name, path, browserFile: file instanceof File ? file : undefined },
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

            if (formatsResult.status === 'fulfilled' && Array.isArray(formatsResult.value)) {
                updates.availableFormats = formatsResult.value
            } else {
                updates.availableFormats = []
                updates.error = 'Could not load conversion formats. Remove this file and add it again to retry.'
            }
            if (sizeResult.status === 'fulfilled' && typeof sizeResult.value === 'number') {
                updates.originalSize = sizeResult.value
            }
            return { id: task.id, updates }
        }))

        updateTasks(enriched)
    }, [addLog, addTasks, updateTasks])

    useEffect(() => {
        if (!('__TAURI_INTERNALS__' in window)) return
        let cancelled = false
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
            if (cancelled) unlisten()
        }
        void setupDropListener().catch(error => console.error('Failed to register file drop:', error))
        return () => { cancelled = true; unlisten?.() }
    }, [handleFileDrop])

    const handleFormatChange = useCallback((id: string, format: string) => {
        const task = useAppStore.getState().tasks.find(task => task.id === id)
        if (task?.availableFormats?.includes(format)) updateTask(id, { targetFormat: format })
    }, [updateTask])

    const handleBatchFormat = useCallback((format: string) => {
        setBatchFormat(format)
        const updates = useAppStore.getState().tasks
            .filter(task => (task.status === 'ready' || task.status === 'error') && task.availableFormats?.includes(format))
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
        addLog('Queue paused — the current file will finish')
    }

    const replayOnboarding = useCallback(() => {
        useAppStore.setState({ isSettingsOpen: false, hasCompletedOnboarding: true })
        window.setTimeout(() => {
            setOnboardingKey(key => key + 1)
            useAppStore.setState({ hasCompletedOnboarding: false })
        }, 100)
    }, [])

    const replaySplash = useCallback(() => {
        setSplashKey(key => key + 1)
        setSplashReady(false)
        setShowSplash(true)
        window.setTimeout(() => setSplashReady(true), 500)
    }, [])

    const handleQuitConfirm = async () => {
        const { autoSaveLogs, logs } = useAppStore.getState()
        if (autoSaveLogs && logs.length > 0) {
            await window.electron?.invoke('saveSilent', { type: 'logs', content: logs.join('\n') })
        }
        shouldStop.current = true
        setIsPaused(false)
        pausedRef.current = false
        setShowQuitConfirm(false)
        useAppStore.getState().tasks.filter(task => task.id !== activeTaskId.current).forEach(task => removeTask(task.id))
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
            task => (task.status === 'ready' || task.status === 'error') && !!task.availableFormats?.includes(task.targetFormat),
        )
        if (tasksToConvert.length === 0 || conversionRunning.current) return
        conversionRunning.current = true

        const sessionId = crypto.randomUUID()
        activeBatchIds.current = new Set(tasksToConvert.map(task => task.id))
        setIsConverting(true)
        setIsPaused(false)
        pausedRef.current = false
        shouldStop.current = false
        addLog(`Starting ${tasksToConvert.length}-file conversion`)

        const currentOutputPaths = useAppStore.getState().outputPaths

        for (let index = 0; index < tasksToConvert.length; index += 1) {
            const task = useAppStore.getState().tasks.find(item => item.id === tasksToConvert[index].id)
            if (!task) continue
            if (shouldStop.current) break
            if (pausedRef.current) {
                await new Promise<void>(resolve => { pauseResolver.current = resolve })
                if (shouldStop.current) break
            }

            activeTaskId.current = task.id
            updateTask(task.id, { status: 'converting', progress: 0, error: undefined })
            const format = task.targetFormat.toLowerCase()
            const type = outputCategory(format)
            let outputDir = currentOutputPaths[type]

            if (!outputDir.trim()) {
                const lastSlash = Math.max(task.file.path.lastIndexOf('/'), task.file.path.lastIndexOf('\\'))
                const sourceDir = lastSlash > 0 ? task.file.path.substring(0, lastSlash) : '.'
                const typeFolder = { video: 'Videos', audio: 'Audio', image: 'Images', doc: 'Documents' }[type]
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
                activeTaskId.current = null
                pendingProgress.current.delete(task.id)

                if (!result.success) {
                    updateTask(task.id, { status: 'error', progress: 0, error: result.error || 'Conversion failed' })
                    addLog(`ERROR: ${task.file.name} — ${result.error || 'Conversion failed'}`)
                    continue
                }

                updateTask(task.id, {
                    status: 'done',
                    progress: 100,
                    outputPath: result.outputPath,
                    convertedSize: result.outputSize,
                })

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
                activeTaskId.current = null
                pendingProgress.current.delete(task.id)
                const message = error instanceof Error ? error.message : String(error)
                updateTask(task.id, { status: 'error', progress: 0, error: message })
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
                    .then(result => addLog(result?.success ? `Logs saved: ${result.path}` : `Could not save logs: ${result?.error || 'Unknown error'}`))
                    .catch(error => console.error(error))
            }
            if (state.autoSaveArchive && state.archive.length > 0) {
                const content = state.archive.map(entry => `[${new Date(entry.timestamp).toLocaleString()}] ${entry.name} -> ${entry.format} (${entry.outputPath})`).join('\n')
                void window.electron.invoke('saveSilent', { type: 'archive', content })
                    .then(result => addLog(result?.success ? `Archive saved: ${result.path}` : `Could not save archive: ${result?.error || 'Unknown error'}`))
                    .catch(error => addLog(`Could not save archive: ${String(error)}`))
            }
        }

        conversionRunning.current = false
        setIsConverting(false)
        setIsPaused(false)
        setShowQuitConfirm(false)
        pauseResolver.current = null
    }

    const canConvert = queueStats.configured > 0 && (!isConverting || isPaused)

    return (
        <div className="h-full min-h-0 bg-black text-white flex flex-col select-none overflow-hidden font-sans">
            <Header />

            <div className={`app-workspace ${tasks.length ? 'has-queue' : ''}`}>
                <HeroDropZone onFileDrop={handleFileDrop} compact={tasks.length > 0} />

                {tasks.length > 0 && (
                    <section className="flex-1 min-h-0 flex flex-col rounded-xl border border-[#242424] bg-[#0a0a0a]/50 overflow-hidden" aria-label="Conversion queue">
                    <div className="queue-heading flex flex-wrap items-center justify-between gap-3 px-4 py-2 border-b border-[#242424] bg-[#111] shrink-0">
                        <div className="flex items-center gap-4">
                            <div className="flex items-center gap-2">
                                <span className="font-bold tracking-wider text-neutral-300 text-xs text-nowrap">CONVERSION_QUEUE</span>
                                <span className="text-neutral-500 text-xs text-nowrap">({tasks.length} {tasks.length === 1 ? 'file' : 'files'})</span>
                            </div>

                            <div className="h-4 w-px bg-neutral-800" />

                            <div className="relative group">
                                <button
                                    onClick={removeAllTasks}
                                    disabled={isConverting}
                                    className={`h-10 px-2 rounded flex items-center gap-2 text-xs font-medium transition-colors ${isConverting
                                        ? 'text-neutral-600 cursor-not-allowed'
                                        : 'text-neutral-500 hover:text-red-400'
                                        }`}
                                >
                                    <Trash2 className="w-4 h-4" />
                                    <span>CLEAR ALL</span>
                                </button>
                                {isConverting && (
                                    <div className="absolute top-full left-0 mt-2 px-2 py-1 bg-[#222] border border-[#333] text-neutral-300 text-[10px] rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-50">
                                        Functionality not available during conversion
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="flex items-center gap-3">
                            {batchOptions.length > 0 && (
                                <div className="flex items-center gap-2">
                                    <span className="text-xs text-neutral-400 font-medium whitespace-nowrap">Convert all to:</span>
                                    <SmartDropdown
                                        value={batchFormat}
                                        options={batchOptions}
                                        onChange={handleBatchFormat}
                                        align="right"
                                    />
                                </div>
                            )}

                            {queueStats.done > 0 && (
                                <>
                                    <div className="h-4 w-px bg-neutral-800" />
                                    <button
                                        onClick={clearCompleted}
                                        className="queue-icon-button"
                                        aria-label="Clear completed files"
                                        title="Clear Completed"
                                    >
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                        <TaskList tasks={tasks} onRemove={removeTask} onFormatChange={handleFormatChange} onEditMetadata={setEditingTask} />
                    </section>
                )}

                {tasks.length > 0 && (
                    <div className="conversion-footer flex items-center gap-2 h-12 shrink-0 relative z-10">
                        <motion.button
                            onClick={isPaused ? handleResume : handleConvertAll}
                            disabled={!canConvert || (isConverting && !isPaused)}
                            className={`h-full rounded-xl font-medium text-sm flex items-center justify-center gap-2 transition-colors relative overflow-hidden group
                                ${queueStats.configured > 0 || isConverting
                                    ? (tasks.length > 1 && isConverting ? 'bg-[#0a0a0a] text-white border border-white/10' : 'bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20')
                                    : 'bg-neutral-800 text-neutral-500 cursor-not-allowed'
                                }`}
                            style={{ flexGrow: 1 }}
                        >
                            {isConverting || isPaused ? (
                                <>
                                    {tasks.length > 1 && !isPaused && (
                                        <div
                                            className="absolute inset-y-0 left-0 bg-accent/90 transition-[width] duration-100 ease-linear"
                                            style={{ width: `${overallProgress}%` }}
                                        />
                                    )}
                                    <span className="relative z-10 flex items-center gap-2 drop-shadow-md">
                                        {!isPaused && <Loader2 className="w-4 h-4 animate-spin" />}
                                        {tasks.length > 1
                                            ? (isPaused ? 'Resume Conversion' : `Converting... ${overallProgress}%`)
                                            : (isPaused ? 'Resume' : 'Converting...')}
                                    </span>
                                </>
                            ) : (
                                <div className="relative z-10 flex items-center gap-2">
                                    <Play className="w-4 h-4 fill-current" />
                                    {tasks.length > 1 ? `Convert All (${queueStats.configured})` : 'Convert'}
                                </div>
                            )}
                        </motion.button>

                        <AnimatePresence>
                            {(isConverting || isPaused) && (
                                <motion.button
                                    initial={{ width: 0, opacity: 0, marginLeft: 0 }}
                                    animate={{ width: 'auto', opacity: 1, marginLeft: 8 }}
                                    exit={{ width: 0, opacity: 0, marginLeft: 0 }}
                                    transition={{ duration: 0.14 }}
                                    onClick={handlePauseOrQuit}
                                    className={`h-full border rounded-xl flex items-center justify-center whitespace-nowrap overflow-hidden transition-colors px-4
                                        ${isPaused
                                            ? 'bg-red-500 hover:bg-red-600 text-white border-red-600'
                                            : 'bg-red-500/10 hover:bg-red-500/20 border-red-500/50 text-red-500'
                                        }`}
                                >
                                    <Square className="w-4 h-4 fill-current" />
                                    <span className="ml-2 font-medium hidden sm:inline">{isPaused ? 'End batch' : 'Pause queue'}</span>
                                </motion.button>
                            )}
                        </AnimatePresence>
                    </div>
                )}

                <AnimatePresence>
                    {showQuitConfirm && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center font-sans"
                        >
                            <motion.div
                                initial={{ scale: 0.96, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.96, opacity: 0 }}
                                transition={{ duration: 0.14 }}
                                className="bg-[#111] border border-neutral-800 rounded-xl p-6 shadow-2xl max-w-sm w-full"
                            >
                                <h3 className="text-lg font-bold text-white mb-2">End this batch?</h3>
                                <p className="text-neutral-400 text-sm mb-6">
                                    The current file will finish safely. All other files will be removed from the queue; completed outputs stay on disk.
                                </p>
                                <div className="flex items-center gap-3">
                                    <button
                                        onClick={() => setShowQuitConfirm(false)}
                                        className="flex-1 px-4 py-2 rounded-lg bg-neutral-800 text-white hover:bg-neutral-700 font-medium text-sm transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        onClick={handleQuitConfirm}
                                        className="flex-1 px-4 py-2 rounded-lg bg-red-500 text-white hover:bg-red-600 font-medium text-sm transition-colors"
                                    >
                                        Quit
                                    </button>
                                </div>
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            <SettingsDrawer />

            {!showSplash && hasCompletedOnboarding && (
                <div className="fixed bottom-4 right-4 z-[9998] flex max-w-[calc(100vw-2rem)] flex-wrap justify-end gap-2">
                    <button
                        onClick={replayOnboarding}
                        className="px-3 py-1.5 text-xs font-mono bg-white/10 hover:bg-white/20 text-white/60 hover:text-white rounded border border-white/10 transition-colors"
                    >
                        ▶ Replay Onboarding
                    </button>
                    <button
                        onClick={replaySplash}
                        className="px-3 py-1.5 text-xs font-mono bg-white/10 hover:bg-white/20 text-white/60 hover:text-white rounded border border-white/10 transition-colors"
                    >
                        ▶ Replay Splash
                    </button>
                </div>
            )}

            <AnimatePresence>
                {showSplash && (
                    <SplashScreen
                        key={`splash-${splashKey}`}
                        appReady={splashReady}
                        onComplete={() => setShowSplash(false)}
                    />
                )}
            </AnimatePresence>

            <Suspense fallback={null}>
                <ArchivePanel />
                <LogsPanel />
                <AnimatePresence>
                    {editingTaskId && <MetadataModal />}
                </AnimatePresence>
                {showFirstRun && (
                    <FirstRunModal missingDeps={missingDeps} onDismiss={() => setShowFirstRun(false)} />
                )}

                {!hasCompletedOnboarding && !showFirstRun && (
                    <Onboarding key={onboardingKey} onComplete={() => useAppStore.getState().completeOnboarding()} />
                )}
            </Suspense>

            {initNotice && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="bg-[#111] border border-[#222] rounded-lg p-6 max-w-sm w-full mx-4 shadow-xl">
                        <h3 className={`text-base font-bold mb-2 ${initNotice.type === 'warning' ? 'text-yellow-400' : 'text-blue-400'}`}>
                            {initNotice.type === 'warning' ? 'Warning' : 'Output Folder Status'}
                        </h3>
                        <p className="text-xs text-neutral-400 mb-4 leading-relaxed">{initNotice.message}</p>
                        <button
                            onClick={() => setInitNotice(null)}
                            className="w-full py-2 bg-blue-600 hover:bg-blue-500 rounded text-xs text-white transition-colors"
                        >
                            Dismiss
                        </button>
                    </div>
                </div>
            )}
        </div>
    )
}

export default App
